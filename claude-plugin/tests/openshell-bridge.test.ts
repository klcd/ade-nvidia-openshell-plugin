import { expect, test } from 'claude-code/testing'

const MOCK_REPORT = {
  insideContainer: false,
  containerSandboxName: null,
  workspacePath: '/work/demo-repo',
  projectName: 'demo-repo',
  sandboxEnabled: true,
  defaultSandboxEnabled: false,
  sandboxInheritedFrom: null,
  idleTimeoutSeconds: 300,
  activeSandboxes: [
    { name: 'claude-demo-repo-123456', phase: 'Ready', agent: 'claude' },
  ],
  allSandboxesCount: 1,
  images: {
    dockerAvailable: true,
    allPresent: true,
    missingImages: [],
    images: [
      { name: 'openshell-base:latest', role: 'Base', present: true, size: '2.0GB' },
      { name: 'openshell-claude:latest', role: 'Claude', present: true, size: '2.3GB' },
    ],
  },
  doctor: {
    ok: true,
    insideContainer: false,
    checks: [
      { id: 'openshell-cli', label: 'OpenShell CLI', status: 'pass', detail: 'openshell 0.1.9' },
      { id: 'openshell-gateway', label: 'OpenShell Gateway', status: 'pass', detail: 'healthy' },
    ],
  },
  landlock: 'hard_requirement',
  includeWorkdir: true,
  readOnly: ['/bin', '/usr', '/etc'],
  readWrite: ['/tmp', '/dev/null'],
  endpoints: [
    {
      policyName: 'claude_global',
      source: 'claude.json',
      host: 'api.anthropic.com',
      port: 443,
      protocol: 'rest',
      access: 'read-write',
      enforcement: 'enforce',
      binaries: ['/usr/local/bin/claude'],
      l7Rules: [{ action: 'allow', method: 'POST', path: '/v1/**' }],
    },
    {
      policyName: 'session_temp',
      source: 'Session (Temporary)',
      isTemporary: true,
      sandboxName: 'claude-demo-repo-123456',
      host: 'httpbin.org',
      port: 443,
      protocol: 'rest',
      access: 'l7-rules',
      enforcement: 'enforce',
      binaries: ['/usr/bin/curl'],
      l7Rules: [{ action: 'allow', method: 'GET', path: '/get' }],
    },
  ],
}

function registerStandardStubs(
  on: any,
  opts: {
    sandboxEnabled?: boolean
    insideContainer?: boolean
    onCtl?: (subcmd: string, payload: Record<string, unknown>) => unknown
    onAsk?: (question: string) => string
    onHostBash?: (command: string) => unknown
  } = {}
) {
  let sandboxEnabled = opts.sandboxEnabled ?? true
  const insideContainer = opts.insideContainer ?? false
  const registeredCommands: string[] = []
  const openedPanes: string[] = []
  const toasts: string[] = []
  const hostCommands: string[] = []

  on('command.register', (_$: any, e: any) => {
    registeredCommands.push(e.name)
    return { value: undefined }
  })
  on('process.hookEnv', () => ({ value: { CLAUDE_PROJECT_DIR: '/work/demo-repo' } }))
  on('session.cwd', () => ({ value: insideContainer ? '/sandbox/demo-repo' : '/work/demo-repo' }))
  on('session.start', (_$: any, e: any) => ({ cwd: e.cwd }))
  on('ui.open', (_$: any, e: any) => {
    openedPanes.push(e.id)
    return { value: { isPlaced: true } }
  })
  on('ui.close', () => ({ value: undefined }))
  on('ui.toast', (_$: any, e: any) => {
    if (e.text) toasts.push(e.text)
    return { value: undefined }
  })

  on('process.run', (_$: any, e: any) => {
    const argv: string[] = e.argv || []
    const subcmd = argv[2] || ''
    const payload = argv[3] ? JSON.parse(argv[3]) : {}

    if (opts.onCtl) {
      const custom = opts.onCtl(subcmd, payload)
      if (custom !== undefined) {
        return { value: { exitCode: 0, stdout: JSON.stringify(custom), stderr: '' } }
      }
    }

    if (subcmd === 'mode-check') {
      return {
        value: {
          exitCode: 0,
          stdout: JSON.stringify({
            insideContainer,
            sandboxName: insideContainer ? 'claude-demo-repo-123456' : null,
            workspacePath: '/work/demo-repo',
            sandboxEnabled: insideContainer ? true : sandboxEnabled,
          }),
          stderr: '',
        },
      }
    }
    if (subcmd === 'set-mode') {
      sandboxEnabled = Boolean(payload.enabled)
      return {
        value: {
          exitCode: 0,
          stdout: JSON.stringify({ enabled: sandboxEnabled, workspacePath: '/work/demo-repo' }),
          stderr: '',
        },
      }
    }
    if (subcmd === 'inspect') {
      return {
        value: {
          exitCode: 0,
          stdout: JSON.stringify({
            ...MOCK_REPORT,
            insideContainer,
            sandboxEnabled: insideContainer ? true : sandboxEnabled,
          }),
          stderr: '',
        },
      }
    }
    return { value: { exitCode: 0, stdout: JSON.stringify({ ok: true }), stderr: '' } }
  })

  on('tool.call', (_$: any, e: any) => {
    if (e.tool === 'AskUserQuestion') {
      const q = e.questions?.[0]?.question || ''
      const answer = opts.onAsk ? opts.onAsk(q) : 'Keep Blocked'
      return { result: { answers: { [q]: answer } } }
    }
    if (e.tool === 'Bash') {
      hostCommands.push(e.command)
      if (opts.onHostBash) return opts.onHostBash(e.command)
      return { result: { stdout: `host:${e.command}`, stderr: '', interrupted: false, isImage: false } }
    }
    return { result: 'ok' }
  })

  return { registeredCommands, openedPanes, toasts, hostCommands, getSandboxEnabled: () => sandboxEnabled }
}

const CMD_META = {
  origin: { kind: 'composer' as const },
  presentation: { isFullscreen: false, columns: 100 },
}

const PANE_PROPS = {
  plugin: 'openshell-bridge',
  component: 'Pane',
  requestId: 'openshell',
  viewport: { columns: 100, rows: 30 },
  props: {
    title: 'OpenShell',
    isFocused: true,
    bodyColumns: 70,
    placement: 'inline',
    scroll: { offset: 0, bodyRows: 16 },
    view: {},
  },
} as const

const BAND_PROPS = {
  plugin: 'openshell-bridge',
  component: 'AbovePrompt',
  requestId: 'band',
  viewport: { columns: 100, rows: 30 },
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 2,
    bodyColumns: 80,
    scroll: { offset: 0, bodyRows: 2 },
    view: {},
  },
} as const

test('session.start registers /openshell, /openshell-toggle, and /openshell-doctor commands', async ($, on) => {
  const ctx = registerStandardStubs(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work/demo-repo' })

  expect(ctx.registeredCommands).toEqual(['openshell', 'openshell-toggle', 'openshell-doctor'])
})

test('/openshell-toggle switches workspace between Sandbox and Host Mode and /openshell-doctor reports checks', async ($, on) => {
  const ctx = registerStandardStubs(on, { sandboxEnabled: true })
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work/demo-repo' })

  const toggledOff = await $.command.run({ command: 'openshell-toggle', args: '', ...CMD_META })
  expect(ctx.getSandboxEnabled()).toBe(false)
  expect(toggledOff.text).toContain('Host Mode (OFF)')

  const toggledOn = await $.command.run({ command: 'openshell-toggle', args: '', ...CMD_META })
  expect(ctx.getSandboxEnabled()).toBe(true)
  expect(toggledOn.text).toContain('Sandbox Mode (ON)')

  const doctorRes = await $.command.run({ command: 'openshell-doctor', args: '', ...CMD_META })
  expect(doctorRes.text).toContain('OpenShell CLI: openshell 0.1.9')
  expect(doctorRes.text).toContain('[PASS] OpenShell Gateway')
  expect(doctorRes.exitCode).toBeUndefined()
})

test('Bash passes through on host when Sandbox Mode is OFF or already inside /sandbox container', async ($, on) => {
  const hostCtx = registerStandardStubs(on, { sandboxEnabled: false })
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work/demo-repo' })
  const r1 = await $.tool.call({ tool: 'Bash', command: 'echo hello-host' })
  expect(hostCtx.hostCommands).toEqual(['echo hello-host'])
  expect((r1 as any).result?.stdout).toBe('host:echo hello-host')
})

test('Bash passes through natively inside /sandbox container without re-wrapping', async ($, on) => {
  const containerCtx = registerStandardStubs(on, { sandboxEnabled: true, insideContainer: true })
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/sandbox/demo-repo' })
  const r1 = await $.tool.call({ tool: 'Bash', command: 'pwd' })
  expect(containerCtx.hostCommands).toEqual(['pwd'])
  expect((r1 as any).result?.stdout).toBe('host:pwd')
})

test('Bash in Sandbox Mode routes through openshell-ctl bash-exec, asks user via $.ui.ask on L7 block, persists rule, and retries', async ($, on) => {
  let execCount = 0
  const addedRules: Array<Record<string, unknown>> = []
  const askedQuestions: string[] = []

  const ctx = registerStandardStubs(on, {
    sandboxEnabled: true,
    onAsk: q => {
      askedQuestions.push(q)
      return 'Allow Temporarily (Session)'
    },
    onCtl: (subcmd, payload) => {
      if (subcmd === 'bash-exec') {
        execCount++
        if (execCount === 1) {
          return {
            sandboxName: 'claude-demo-repo-123456',
            workspacePath: '/work/demo-repo',
            exitCode: 56,
            stdout: '',
            stderr: 'HTTP/1.1 403 Forbidden\nX-OpenShell-Policy: deny',
            blockedEgress: {
              host: 'api.github.com',
              port: 443,
              method: 'GET',
              path: '/zen',
              binary: '/usr/bin/curl',
            },
          }
        }
        return {
          sandboxName: 'claude-demo-repo-123456',
          workspacePath: '/work/demo-repo',
          exitCode: 0,
          stdout: 'Keep it logically awesome.',
          stderr: '',
          blockedEgress: null,
        }
      }
      if (subcmd === 'add-l7') {
        addedRules.push(payload)
        return { ok: true, scope: payload.scope }
      }
      return undefined
    },
  })

  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work/demo-repo' })
  const out = await $.tool.call({ tool: 'Bash', command: 'curl -sS https://api.github.com/zen' })

  expect(ctx.hostCommands).toEqual([])
  expect(execCount).toBe(2)
  expect(askedQuestions.length).toBe(1)
  expect(askedQuestions[0]).toContain('https://api.github.com:443/zen')
  expect(addedRules.length).toBe(1)
  expect(addedRules[0]?.scope).toBe('session')
  expect(addedRules[0]?.host).toBe('api.github.com')
  expect((out as any).result?.stdout).toBe('Keep it logically awesome.')
})

test('Bash in Sandbox Mode denies cleanly when user selects Keep Blocked', async ($, on) => {
  registerStandardStubs(on, {
    sandboxEnabled: true,
    onAsk: () => 'Keep Blocked',
    onCtl: subcmd => {
      if (subcmd === 'bash-exec') {
        return {
          sandboxName: 'claude-demo-repo-123456',
          workspacePath: '/work/demo-repo',
          exitCode: 56,
          stdout: '',
          stderr: '403 Forbidden',
          blockedEgress: {
            host: 'example.com',
            port: 443,
            method: 'GET',
            path: '/',
            binary: '*',
          },
        }
      }
      return undefined
    },
  })

  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work/demo-repo' })
  const out = await $.tool.call({ tool: 'Bash', command: 'curl -sS https://example.com/' })
  expect((out as any).isError).toBe(true)
  expect((out as any).text).toContain('[OpenShell Egress Denied by User]')
})

test('AbovePrompt band renders status on terminal and desktop, and opens Pane on press', async ($, on) => {
  const ctx = registerStandardStubs(on, { sandboxEnabled: true })
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work/demo-repo' })

  for (const surface of ['terminal', 'desktop'] as const) {
    const band = await $.ui.mount({ ...BAND_PROPS, surface })
    expect(await band.find({ type: 'Text', text: /OpenShell:SANDBOX/ })).toBeDefined()
    expect(await band.find({ type: 'Text', text: /demo-repo/ })).toBeDefined()
    await band.press({ key: 'openshell-band-open' })
  }

  expect(ctx.openedPanes).toEqual(['openshell', 'openshell'])
})

test('4-tab Pane mounts, switches across Egress / FS / Setup / Settings, and runs Test in Sandbox', async ($, on) => {
  registerStandardStubs(on, {
    sandboxEnabled: true,
    onCtl: subcmd => {
      if (subcmd === 'test-run') {
        return {
          exitCode: 0,
          stdout: 'ok-sandbox',
          stderr: '',
          durationMs: 42,
          sandboxName: 'claude-demo-repo-123456',
          evalResult: {
            command: 'echo hi',
            verdict: 'allow',
            summary: 'Allowed inside sandbox',
            sandboxChecks: [],
          },
        }
      }
      return undefined
    },
  })

  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work/demo-repo' })
  await $.command.run({ command: 'openshell', args: '', ...CMD_META })

  const pane = await $.ui.mount({ ...PANE_PROPS, surface: 'terminal' })
  expect((await pane.find({ type: 'Text', text: /api\.anthropic\.com:443/ }))?.text).toContain('api.anthropic.com:443')
  expect((await pane.find({ type: 'Text', text: /httpbin\.org:443/ }))?.text).toContain('httpbin.org:443')

  await pane.press({ key: 'tab-filesystem' })
  expect((await pane.find({ type: 'Text', text: /Landlock: hard_requirement/ }))?.text).toContain('Landlock')
  expect((await pane.find({ type: 'Text', text: /claude-demo-repo-123456/ }))?.text).toContain('Ready')

  await pane.press({ key: 'tab-setup' })
  expect((await pane.find({ type: 'Text', text: /Environment Readiness: ALL READY/ }))?.text).toContain('ALL READY')
  expect((await pane.find({ type: 'Text', text: /openshell-claude:latest/ }))?.text).toContain('openshell-claude:latest')

  await pane.press({ key: 'tab-settings' })
  expect((await pane.find({ type: 'Text', text: /Test in Sandbox/ }))?.text).toContain('Test in Sandbox')
  await pane.input({ key: 'test-cmd', text: 'echo hi', kind: 'submit' })
  expect((await pane.find({ type: 'Text', text: /ALLOW/ }))?.text).toContain('Allowed inside sandbox')
  expect((await pane.find({ type: 'Text', text: /ok-sandbox/ }))?.text).toContain('ok-sandbox')
})
