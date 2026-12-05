import type {
  BridgeState,
  InspectionReport,
  ModTab,
} from './backend'

export type PaneCallbacks = {
  onOpenPane: () => void
  onClosePane: () => void
  onSelectTab: (tab: ModTab) => void
  onToggleMode: () => void
  onToggleDefaultMode: () => void
  onSetIdleTimeout: (seconds: number) => void
  onRefresh: () => void
  onSandboxAction: (action: 'pause' | 'resume' | 'delete', sandboxName: string) => void
  onAddL7Rule: (scope: 'session' | 'workspace') => void
  onRemoveTempRule: (host: string, port: number, sandboxName?: string) => void
  onEvaluateTestCmd: (cmd: string) => void
  onRunTestCmd: (cmd: string) => void
  onUpdateField: (field: 'newHost' | 'newMethodPath' | 'testCommand', value: string) => void
}

function truncateText(text: string, maxLen: number): string {
  if (maxLen <= 3 || text.length <= maxLen) return text
  return `${text.slice(0, maxLen - 1)}…`
}

function formatModeChip(report: InspectionReport | null): { label: string; color: string } {
  if (!report) return { label: 'LOADING', color: 'gray' }
  if (report.insideContainer) return { label: 'CONTAINER', color: 'cyan' }
  if (report.sandboxEnabled) return { label: 'SANDBOX', color: 'green' }
  return { label: 'HOSTMODE', color: 'yellow' }
}

export function buildAbovePromptTree(
  ui: { Box: any; Text: any; Button: any },
  props: { bodyColumns?: number } | undefined,
  state: BridgeState,
  onOpenPane: () => void
): unknown {
  const { Box, Text, Button } = ui
  const report = state.report
  const chip = formatModeChip(report)
  const cols = Number(props?.bodyColumns || 80)

  let summary = 'checking runtime…'
  if (report) {
    if (report.insideContainer) {
      summary = `inside ${report.containerSandboxName || '/sandbox'} (${report.endpoints.length} endpoints)`
    } else if (report.images && !report.images.allPresent) {
      summary = `${report.projectName} · images missing (${report.images.missingImages.length})`
    } else if (report.activeSandboxes.length > 0 && report.activeSandboxes[0]) {
      const sb = report.activeSandboxes[0]
      summary = `${report.projectName} · ${sb.name} (${sb.phase})`
    } else {
      summary = `${report.projectName} · ${report.endpoints.length} L7 rule(s)`
    }
  }

  return Box({
    flexDirection: 'row',
    gap: 1,
    children: [
      Text({ color: chip.color, weight: 'bold', children: [`OpenShell:${chip.label}`] }),
      Text({ dimColor: true, children: [truncateText(summary, Math.max(20, cols - 28))] }),
      Button({
        key: 'openshell-band-open',
        label: 'Open',
        plain: true,
        dimColor: true,
        onPress: onOpenPane,
      }),
    ],
  })
}

export function buildPaneTree(
  ui: { Box: any; Text: any; Button: any; Input: any; Select: any },
  props: { bodyColumns?: number } | undefined,
  state: BridgeState,
  cb: PaneCallbacks
): unknown {
  const { Box, Text, Button, Input, Select } = ui
  const cols = Math.max(40, Number(props?.bodyColumns || 72))
  const report = state.report
  const chip = formatModeChip(report)

  const tabs: Array<{ id: ModTab; label: string; hotkey: string }> = [
    { id: 'egress', label: 'Egress', hotkey: '1' },
    { id: 'filesystem', label: 'FS', hotkey: '2' },
    { id: 'setup', label: 'Setup', hotkey: '3' },
    { id: 'settings', label: 'Settings', hotkey: '4' },
  ]

  const tabBar = Box({
    flexDirection: 'row',
    gap: 1,
    children: tabs.map(t =>
      Button({
        key: `tab-${t.id}`,
        hotkey: t.hotkey,
        plain: true,
        label: state.activeTab === t.id ? `[${t.hotkey}:${t.label}]` : `${t.hotkey}:${t.label}`,
        onPress: () => cb.onSelectTab(t.id),
      })
    ),
  })

  const header = Box({
    flexDirection: 'column',
    gap: 0,
    children: [
      Box({
        flexDirection: 'row',
        gap: 1,
        children: [
          Text({ weight: 'bold', children: ['NVIDIA OpenShell Bridge'] }),
          Text({ color: chip.color, weight: 'bold', children: [`[${chip.label}]`] }),
          ...(report
            ? [Text({ dimColor: true, children: [truncateText(report.projectName, Math.max(12, cols - 34))] })]
            : []),
        ],
      }),
      tabBar,
    ],
  })

  const body = buildTabBody({ Box, Text, Button, Input, Select }, state, cb, cols)

  const footer = Box({
    flexDirection: 'row',
    gap: 1,
    children: [
      ...(report && !report.insideContainer
        ? [
            Button({
              key: 'act-toggle',
              hotkey: 't',
              label: report.sandboxEnabled ? 't:Hostmode' : 't:Sandbox',
              onPress: cb.onToggleMode,
            }),
          ]
        : []),
      Button({
        key: 'act-refresh',
        hotkey: 'r',
        label: 'r:Refresh',
        onPress: cb.onRefresh,
      }),
      Button({
        key: 'act-close',
        hotkey: 'x',
        label: 'x:Close',
        onPress: cb.onClosePane,
      }),
    ],
  })

  const statusLine = state.busyMessage
    ? [Text({ color: 'cyan', children: [`… ${state.busyMessage}`] })]
    : state.statusNotice
      ? [Text({ color: 'yellow', children: [truncateText(state.statusNotice, cols - 2)] })]
      : []

  return Box({
    flexDirection: 'column',
    gap: 1,
    borderStyle: 'round',
    borderColor: chip.color,
    paddingX: 1,
    children: [header, ...statusLine, body, footer],
  })
}

function buildTabBody(
  ui: { Box: any; Text: any; Button: any; Input: any; Select: any },
  state: BridgeState,
  cb: PaneCallbacks,
  cols: number
): unknown {
  const { Box, Text, Button, Input, Select } = ui
  const report = state.report
  if (!report) {
    return Box({
      flexDirection: 'column',
      children: [Text({ dimColor: true, children: ['Inspecting OpenShell environment…'] })],
    })
  }

  if (state.activeTab === 'egress') {
    const endpoints = report.endpoints || []
    const visibleEndpoints = endpoints.slice(0, 10)
    const rows =
      visibleEndpoints.length === 0
        ? [Text({ dimColor: true, children: ['No L7 network endpoints configured yet (all external egress denied by default).'] })]
        : visibleEndpoints.map((ep, idx) => {
            const ruleSummary = ep.l7Rules?.length
              ? ep.l7Rules.map(r => `${r.action.toUpperCase()} ${r.method} ${r.path}`).join(', ')
              : ep.access
            const line = `${ep.host}:${ep.port} · ${ruleSummary} · (${ep.source})`
            return Box({
              flexDirection: 'row',
              gap: 1,
              children: [
                Text({
                  color: ep.isTemporary ? 'yellow' : 'green',
                  children: [truncateText(line, ep.isTemporary ? cols - 14 : cols - 4)],
                }),
                ...(ep.isTemporary
                  ? [
                      Button({
                        key: `rm-temp-${idx}-${ep.host}-${ep.port}`,
                        label: 'Remove',
                        plain: true,
                        onPress: () => cb.onRemoveTempRule(ep.host, ep.port, ep.sandboxName),
                      }),
                    ]
                  : []),
              ],
            })
          })

    return Box({
      flexDirection: 'column',
      gap: 1,
      children: [
        Text({
          weight: 'bold',
          children: [`Allowed Egress (${endpoints.length} endpoint${endpoints.length === 1 ? '' : 's'})`],
        }),
        ...rows,
        ...(endpoints.length > 10
          ? [Text({ dimColor: true, children: [`+${endpoints.length - 10} more endpoints`] })]
          : []),
        ...(!report.insideContainer
          ? [
              Input({
                key: 'l7-host',
                label: 'Host:',
                placeholder: 'api.github.com',
                value: state.newHost,
                submitLabel: 'use',
                onInput: (val: string) => cb.onUpdateField('newHost', val),
                onSubmit: (val: string) => {
                  cb.onUpdateField('newHost', val)
                  cb.onAddL7Rule('session')
                },
              }),
              Input({
                key: 'l7-rule',
                label: 'Rule:',
                placeholder: 'GET /**',
                value: state.newMethodPath,
                submitLabel: 'use',
                onInput: (val: string) => cb.onUpdateField('newMethodPath', val),
                onSubmit: (val: string) => {
                  cb.onUpdateField('newMethodPath', val)
                  cb.onAddL7Rule('session')
                },
              }),
              Box({
                flexDirection: 'row',
                gap: 1,
                children: [
                  Button({
                    key: 'l7-add-session',
                    label: 'Allow Session',
                    onPress: () => cb.onAddL7Rule('session'),
                  }),
                  Button({
                    key: 'l7-add-project',
                    label: 'Allow Project',
                    onPress: () => cb.onAddL7Rule('workspace'),
                  }),
                ],
              }),
            ]
          : []),
      ],
    })
  }

  if (state.activeTab === 'filesystem') {
    const sandboxes = report.activeSandboxes || []
    const sbRows =
      sandboxes.length === 0
        ? [Text({ dimColor: true, children: ['No active OpenShell sandboxes for this repository yet.'] })]
        : sandboxes.map(sb => {
            const isPaused = sb.phase.toLowerCase() === 'paused'
            return Box({
              flexDirection: 'row',
              gap: 1,
              children: [
                Text({
                  color: sb.phase.toLowerCase() === 'ready' ? 'green' : 'yellow',
                  children: [`${sb.name} (${sb.phase})`],
                }),
                ...(!report.insideContainer
                  ? [
                      Button({
                        key: `sb-toggle-${sb.name}`,
                        label: isPaused ? 'Resume' : 'Pause',
                        plain: true,
                        onPress: () => cb.onSandboxAction(isPaused ? 'resume' : 'pause', sb.name),
                      }),
                      Button({
                        key: `sb-del-${sb.name}`,
                        label: 'Delete',
                        plain: true,
                        onPress: () => cb.onSandboxAction('delete', sb.name),
                      }),
                    ]
                  : []),
              ],
            })
          })

    return Box({
      flexDirection: 'column',
      gap: 1,
      children: [
        Text({
          weight: 'bold',
          children: [`Landlock: ${report.landlock} (include_workdir=${String(report.includeWorkdir)})`],
        }),
        Text({ children: [`RW: /sandbox/${report.projectName}, ${report.readWrite.join(', ') || '/tmp'}`] }),
        Text({ dimColor: true, children: [`RO: ${report.readOnly.slice(0, 6).join(', ')}`] }),
        Text({ weight: 'bold', children: ['Active Sandboxes'] }),
        ...sbRows,
      ],
    })
  }

  if (state.activeTab === 'setup') {
    const checks = report.doctor?.checks || []
    const imgs = report.images?.images || []
    return Box({
      flexDirection: 'column',
      gap: 1,
      children: [
        Text({
          color: report.doctor?.ok ? 'green' : report.insideContainer ? 'cyan' : 'yellow',
          weight: 'bold',
          children: [
            report.insideContainer
              ? 'Inside OpenShell Sandbox Container'
              : report.doctor?.ok
                ? 'Environment Readiness: ALL READY'
                : 'Environment Readiness: ACTION NEEDED',
          ],
        }),
        ...(checks.length === 0
          ? [Text({ dimColor: true, children: ['Press Refresh to run full doctor checks.'] })]
          : checks.map(c =>
              Text({
                color: c.status === 'pass' ? 'green' : c.status === 'fail' ? 'red' : 'yellow',
                children: [truncateText(`[${c.status.toUpperCase()}] ${c.label}: ${c.detail}`, cols - 4)],
              })
            )),
        ...(imgs.length > 0
          ? [
              Text({ weight: 'bold', children: ['Docker Sandbox Images'] }),
              ...imgs.map(im =>
                Text({
                  color: im.present ? 'green' : 'red',
                  children: [`${im.present ? '✓' : '✗'} ${im.name}${im.size ? ` (${im.size})` : ''}`],
                })
              ),
            ]
          : []),
      ],
    })
  }

  const evalRes = state.testEval
  const runOut = state.testRunOutput
  return Box({
    flexDirection: 'column',
    gap: 1,
    children: [
      ...(!report.insideContainer
        ? [
            Box({
              flexDirection: 'row',
              gap: 1,
              children: [
                Text({ children: [`Worktree Mode: ${report.sandboxEnabled ? 'SANDBOX' : 'HOSTMODE'}`] }),
                Button({
                  key: 'cfg-toggle-wt',
                  label: report.sandboxEnabled ? 'Disable for Repo' : 'Enable for Repo',
                  onPress: cb.onToggleMode,
                }),
              ],
            }),
            Box({
              flexDirection: 'row',
              gap: 1,
              children: [
                Text({ children: [`Global Default: ${report.defaultSandboxEnabled ? 'ON' : 'OFF'}`] }),
                Button({
                  key: 'cfg-toggle-def',
                  label: report.defaultSandboxEnabled ? 'Set Default OFF' : 'Set Default ON',
                  plain: true,
                  onPress: cb.onToggleDefaultMode,
                }),
              ],
            }),
            Select({
              key: 'cfg-idle',
              label: 'Auto-Pause:',
              value: String(report.idleTimeoutSeconds ?? 300),
              options: [
                { value: '0', label: 'Off (Always On)' },
                { value: '60', label: '1 minute' },
                { value: '180', label: '3 minutes' },
                { value: '300', label: '5 minutes' },
                { value: '600', label: '10 minutes' },
                { value: '900', label: '15 minutes' },
              ],
              onSelect: (val: string) => cb.onSetIdleTimeout(Number(val)),
            }),
          ]
        : []),
      Text({ weight: 'bold', children: ['Test in Sandbox'] }),
      Input({
        key: 'test-cmd',
        label: 'Cmd:',
        placeholder: 'curl -sS https://api.github.com/zen',
        value: state.testCommand,
        submitLabel: 'run',
        onInput: (val: string) => cb.onUpdateField('testCommand', val),
        onSubmit: (val: string) => {
          cb.onUpdateField('testCommand', val)
          cb.onRunTestCmd(val)
        },
      }),
      Box({
        flexDirection: 'row',
        gap: 1,
        children: [
          Button({
            key: 'test-eval-btn',
            label: 'Evaluate Policy',
            onPress: () => cb.onEvaluateTestCmd(state.testCommand),
          }),
          Button({
            key: 'test-run-btn',
            label: 'Run in Sandbox',
            onPress: () => cb.onRunTestCmd(state.testCommand),
          }),
        ],
      }),
      ...(evalRes
        ? [
            Text({
              color: evalRes.verdict === 'allow' ? 'green' : evalRes.verdict === 'deny' ? 'red' : 'yellow',
              children: [truncateText(`[${evalRes.verdict.toUpperCase()}] ${evalRes.summary}`, cols - 4)],
            }),
          ]
        : []),
      ...(runOut
        ? [
            Text({
              color: runOut.exitCode === 0 ? 'green' : 'red',
              children: [
                truncateText(
                  `exit=${runOut.exitCode} (${runOut.sandboxName || 'sandbox'}, ${runOut.durationMs ?? 0}ms): ${
                    (runOut.stdout || runOut.stderr || '(no output)').replace(/\s+/g, ' ').trim()
                  }`,
                  cols - 4
                ),
              ],
            }),
          ]
        : []),
    ],
  })
}
