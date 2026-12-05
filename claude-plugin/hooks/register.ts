import {
  createInitialState,
  formatDoctorSummaryText,
  refreshReport,
  resolveWorkingDir,
  runCtl,
  type ModTab,
  type PluginOptionsConfig,
} from './backend'
import {
  buildAbovePromptTree,
  buildPaneTree,
} from './ui'

const PANE_ID = 'openshell'

export function register(on: any, options: PluginOptionsConfig = {}) {
  const state = createInitialState()

  on('session.start', async ($: any, e: any, next: any) => {
    if (e.cwd) state.lastCwd = e.cwd
    await $.command.register({
      name: 'openshell',
      description: 'Open NVIDIA OpenShell Bridge pane or inspect status',
      argumentHint: '[status|on|off|doctor|egress|fs|setup|settings|test <cmd>]',
      immediate: true,
    })
    await $.command.register({
      name: 'openshell-toggle',
      description: 'Toggle OpenShell Sandbox Mode vs Host Mode for this workspace',
      immediate: true,
    })
    await $.command.register({
      name: 'openshell-doctor',
      description: 'Run NVIDIA OpenShell environment & Docker image readiness checks',
      immediate: true,
    })
    void refreshReport($, state, options, true)
    return next(e)
  })

  on('command.run', { command: 'openshell' }, async ($: any, e: any) => {
    const rawArgs = String(e.args || '').trim()
    const [subRaw, ...rest] = rawArgs.split(/\s+/).filter(Boolean)
    const sub = (subRaw || '').toLowerCase()
    const cwd = await resolveWorkingDir($, state)

    if (!sub || ['egress', 'fs', 'filesystem', 'setup', 'settings'].includes(sub)) {
      if (sub === 'egress') state.activeTab = 'egress'
      else if (sub === 'fs' || sub === 'filesystem') state.activeTab = 'filesystem'
      else if (sub === 'setup') state.activeTab = 'setup'
      else if (sub === 'settings') state.activeTab = 'settings'

      const opened = await $.ui.open({
        id: PANE_ID,
        title: 'OpenShell',
        focus: true,
        closeOnEscape: true,
        columns: 72,
      })
      const report = await refreshReport($, state, options, true)
      if (!opened.isPlaced && report) {
        return { text: formatDoctorSummaryText(report), isTextDisplayOnly: true }
      }
      return {}
    }

    if (sub === 'on' || sub === 'off') {
      const enabled = sub === 'on'
      await runCtl($, 'set-mode', { cwd, enabled })
      const report = await refreshReport($, state, options, false)
      return {
        text: `OpenShell ${enabled ? 'Sandbox Mode enabled' : 'Host Mode active'} for ${report?.projectName || cwd}`,
        isTextDisplayOnly: true,
      }
    }

    if (sub === 'status' || sub === 'doctor') {
      const report = await refreshReport($, state, options, true)
      return {
        text: report ? formatDoctorSummaryText(report) : 'Unable to inspect OpenShell status.',
        isTextDisplayOnly: true,
      }
    }

    if (sub === 'test') {
      const testCmd = rest.join(' ').trim()
      if (!testCmd) {
        return { text: 'Usage: /openshell test <command>', isTextDisplayOnly: true }
      }
      const res = await runCtl(
        $,
        'test-run',
        {
          cwd,
          command: testCmd,
          defaultSandboxMode: Boolean(options?.default_sandbox_mode),
          sandboxImage: options?.sandbox_image || 'openshell-claude:latest',
        },
        60000
      )
      const verdict = res.evalResult?.verdict ? `[${String(res.evalResult.verdict).toUpperCase()}] ` : ''
      const outText = (res.stdout || res.stderr || '(no output)').trim()
      return {
        text: `${verdict}exit=${res.exitCode ?? 1} (${res.sandboxName || 'sandbox'}):\n${outText}`,
        isTextDisplayOnly: true,
      }
    }

    return {
      text: 'Unknown subcommand. Try /openshell [status|on|off|doctor|egress|fs|setup|settings|test <cmd>]',
      isTextDisplayOnly: true,
    }
  })

  on('command.run', { command: 'openshell-toggle' }, async ($: any) => {
    const cwd = await resolveWorkingDir($, state)
    const current = await runCtl($, 'mode-check', {
      cwd,
      defaultSandboxMode: Boolean(options?.default_sandbox_mode),
    })
    if (current.insideContainer) {
      return {
        text: `Running inside active OpenShell container (${current.sandboxName || '/sandbox'}); host toggle is unavailable inside container.`,
        isTextDisplayOnly: true,
      }
    }
    const nextEnabled = !current.sandboxEnabled
    await runCtl($, 'set-mode', { cwd, enabled: nextEnabled })
    await refreshReport($, state, options, false)
    return {
      text: `OpenShell: switched ${current.workspacePath} to ${nextEnabled ? 'Sandbox Mode (ON)' : 'Host Mode (OFF)'}.`,
      isTextDisplayOnly: true,
    }
  })

  on('command.run', { command: 'openshell-doctor' }, async ($: any) => {
    const report = await refreshReport($, state, options, true)
    if (!report) {
      return { text: 'OpenShell doctor check failed.', isTextDisplayOnly: true, exitCode: 1 }
    }
    const healthy = report.insideContainer || Boolean(report.doctor?.ok)
    return {
      text: formatDoctorSummaryText(report),
      isTextDisplayOnly: true,
      ...(healthy ? {} : { exitCode: 1 }),
    }
  })

  on('tool.run', { tool: 'Bash' }, async ($: any, e: any, next: any) => {
    if (options?.auto_route_bash === false) {
      return next(e)
    }

    const cwd = e.cwd || (await resolveWorkingDir($, state))
    state.lastCwd = cwd
    const modeCheck = await runCtl($, 'mode-check', {
      cwd,
      defaultSandboxMode: Boolean(options?.default_sandbox_mode),
    })

    if (modeCheck.insideContainer || !modeCheck.sandboxEnabled) {
      return next(e)
    }

    const runInSandbox = async () =>
      runCtl(
        $,
        'bash-exec',
        {
          command: e.command,
          cwd,
          timeoutMs: e.timeout || 120000,
          sandboxImage: options?.sandbox_image || 'openshell-claude:latest',
        },
        Math.min(600000, (e.timeout || 120000) + 30000)
      )

    let execRes = await runInSandbox()
    let retries = 0

    while (execRes.blockedEgress && retries < 2) {
      const blocked = execRes.blockedEgress
      const target = `${blocked.method} https://${blocked.host}:${blocked.port}${blocked.path}`
      let choice = 'Keep Blocked'
      try {
        choice = await $.ui.ask(
          `OpenShell L7 egress blocked in sandbox ${execRes.sandboxName}: ${target}. Allow this request?`,
          {
            header: 'OpenShell L7',
            options: [
              'Allow Temporarily (Session)',
              'Allow (Project)',
              'Allow (Global)',
              'Keep Blocked',
            ],
          }
        )
      } catch {
        choice = 'Keep Blocked'
      }

      const scope =
        choice === 'Allow Temporarily (Session)'
          ? 'session'
          : choice === 'Allow (Project)'
            ? 'workspace'
            : choice === 'Allow (Global)'
              ? 'global'
              : null

      if (!scope) {
        return {
          deny: `[OpenShell Egress Denied by User] Target: ${target} (sandbox: ${execRes.sandboxName})`,
        }
      }

      await runCtl($, 'add-l7', {
        cwd,
        scope,
        host: blocked.host,
        port: blocked.port,
        action: 'allow',
        method: blocked.method,
        path: blocked.path,
        binary: blocked.binary || '*',
        sandboxName: execRes.sandboxName,
        workspacePath: execRes.workspacePath,
        triggerCommand: e.command,
      })
      void refreshReport($, state, options, false)
      execRes = await runInSandbox()
      retries++
    }

    if (execRes.exitCode !== 0) {
      const errOut = [execRes.stderr, execRes.stdout].filter(Boolean).join('\n').trim()
      return {
        deny: errOut || `Command exited with status ${execRes.exitCode} in OpenShell sandbox ${execRes.sandboxName}.`,
      }
    }

    return {
      result: {
        stdout: String(execRes.stdout || ''),
        stderr: String(execRes.stderr || ''),
        interrupted: false,
        isImage: false,
      },
    }
  }).catch(($: any, e: any, next: any) => {
    void $
    return next.called
      ? next(e)
      : {
          deny: `OpenShell sandbox execution guard failed (${next.error?.message || 'unexpected error'}); Bash call blocked to prevent host leak.`,
        }
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($: any, e: any, next: any) => {
    if (options?.show_status_band === false || e.props?.hasSurvey) {
      return next(e)
    }
    const { Box, Text, Button } = $.ui.resolve(e)
    return buildAbovePromptTree({ Box, Text, Button }, e.props, state, () => {
      void (async () => {
        await $.ui.open({
          id: PANE_ID,
          title: 'OpenShell',
          focus: true,
          closeOnEscape: true,
          columns: 72,
        })
        void refreshReport($, state, options, true)
      })()
    })
  })

  on('ui.render', { component: 'Pane' }, async ($: any, e: any, next: any) => {
    if (e.requestId !== PANE_ID) {
      return next(e)
    }
    const { Box, Text, Button, Input, Select } = $.ui.resolve(e)
    return buildPaneTree({ Box, Text, Button, Input, Select }, e.props, state, {
      onOpenPane: () => {
        void $.ui.open({
          id: PANE_ID,
          title: 'OpenShell',
          focus: true,
          closeOnEscape: true,
          columns: 72,
        })
      },
      onClosePane: () => {
        void $.ui.close({ id: PANE_ID })
      },
      onSelectTab: (tab: ModTab) => {
        state.activeTab = tab
        $.ui.invalidate('ui.render')
      },
      onToggleMode: () => {
        void (async () => {
          if (state.report?.insideContainer) return
          const cwd = await resolveWorkingDir($, state)
          const nextEnabled = !(state.report?.sandboxEnabled ?? Boolean(options?.default_sandbox_mode))
          state.busyMessage = `Switching to ${nextEnabled ? 'Sandbox' : 'Host'} mode…`
          $.ui.invalidate('ui.render')
          await runCtl($, 'set-mode', { cwd, enabled: nextEnabled })
          await refreshReport($, state, options, false)
          $.ui.toast(`OpenShell: ${nextEnabled ? 'Sandbox Mode ON' : 'Host Mode'}`, {
            place: 'bar',
            key: 'openshell-mode',
          })
        })()
      },
      onToggleDefaultMode: () => {
        void (async () => {
          const nextDefault = !(state.report?.defaultSandboxEnabled ?? false)
          await runCtl($, 'set-default-mode', { enabled: nextDefault })
          await refreshReport($, state, options, false)
        })()
      },
      onSetIdleTimeout: (seconds: number) => {
        void (async () => {
          const cwd = await resolveWorkingDir($, state)
          await runCtl($, 'set-idle', { cwd, seconds })
          await refreshReport($, state, options, false)
        })()
      },
      onRefresh: () => {
        void (async () => {
          state.busyMessage = 'Refreshing OpenShell status…'
          state.statusNotice = null
          $.ui.invalidate('ui.render')
          await refreshReport($, state, options, true)
        })()
      },
      onSandboxAction: (action: 'pause' | 'resume' | 'delete', sandboxName: string) => {
        void (async () => {
          state.busyMessage = `${action}: ${sandboxName}…`
          $.ui.invalidate('ui.render')
          const res = await runCtl($, 'sandbox-action', { action, sandboxName }, 30000)
          state.statusNotice = res.message || null
          await refreshReport($, state, options, false)
        })()
      },
      onAddL7Rule: (scope: 'session' | 'workspace') => {
        void (async () => {
          const host = state.newHost.trim()
          if (!host) {
            state.statusNotice = 'Enter a hostname (e.g. api.github.com) first.'
            $.ui.invalidate('ui.render')
            return
          }
          const parts = state.newMethodPath.trim().split(/\s+/)
          const method = (parts[0] || 'GET').toUpperCase()
          const urlPath = parts[1] || '/**'
          const cwd = await resolveWorkingDir($, state)
          state.busyMessage = `Adding ${scope} rule for ${host}…`
          $.ui.invalidate('ui.render')
          const res = await runCtl($, 'add-l7', {
            cwd,
            scope,
            host,
            port: 443,
            action: 'allow',
            method,
            path: urlPath,
          })
          state.statusNotice = res.message || (res.ok ? 'Rule added.' : 'Failed to add rule.')
          if (res.ok) state.newHost = ''
          await refreshReport($, state, options, false)
        })()
      },
      onRemoveTempRule: (host: string, port: number, sandboxName?: string) => {
        void (async () => {
          const cwd = await resolveWorkingDir($, state)
          await runCtl($, 'remove-l7', { cwd, host, port, sandboxName })
          await refreshReport($, state, options, false)
        })()
      },
      onEvaluateTestCmd: (cmd: string) => {
        void (async () => {
          const cwd = await resolveWorkingDir($, state)
          state.testEval = await runCtl($, 'evaluate', {
            cwd,
            command: cmd,
            defaultSandboxMode: Boolean(options?.default_sandbox_mode),
          })
          $.ui.invalidate('ui.render')
        })()
      },
      onRunTestCmd: (cmd: string) => {
        void (async () => {
          const cwd = await resolveWorkingDir($, state)
          state.busyMessage = 'Running test command…'
          $.ui.invalidate('ui.render')
          const res = await runCtl(
            $,
            'test-run',
            {
              cwd,
              command: cmd,
              defaultSandboxMode: Boolean(options?.default_sandbox_mode),
              sandboxImage: options?.sandbox_image || 'openshell-claude:latest',
            },
            60000
          )
          state.testEval = res.evalResult || null
          state.testRunOutput = {
            exitCode: Number(res.exitCode ?? 1),
            stdout: String(res.stdout || ''),
            stderr: String(res.stderr || ''),
            durationMs: typeof res.durationMs === 'number' ? res.durationMs : undefined,
            sandboxName: typeof res.sandboxName === 'string' ? res.sandboxName : undefined,
          }
          state.busyMessage = null
          $.ui.invalidate('ui.render')
        })()
      },
      onUpdateField: (field: 'newHost' | 'newMethodPath' | 'testCommand', value: string) => {
        state[field] = value
        $.ui.invalidate('ui.render')
      },
    })
  })
}
