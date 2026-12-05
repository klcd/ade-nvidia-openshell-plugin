export type PluginOptionsConfig = {
  default_sandbox_mode?: boolean
  auto_route_bash?: boolean
  show_status_band?: boolean
  sandbox_image?: string
}

export type EndpointRule = {
  action: 'allow' | 'deny'
  method: string
  path: string
}

export type NetworkEndpoint = {
  policyName: string
  source: string
  sourcePath?: string
  isTemporary?: boolean
  sandboxName?: string
  host: string
  port: number
  protocol: string
  access: string
  enforcement: string
  binaries: string[]
  l7Rules: EndpointRule[]
}

export type ActiveSandbox = {
  name: string
  phase: string
  agent: string
  projectName?: string
  workspacePath?: string
}

export type DoctorCheck = {
  id: string
  label: string
  status: 'pass' | 'fail' | 'warn'
  detail: string
}

export type ImageStatus = {
  name: string
  role: string
  present: boolean
  size?: string
}

export type InspectionReport = {
  insideContainer: boolean
  containerSandboxName: string | null
  workspacePath: string
  projectName: string
  sandboxEnabled: boolean
  defaultSandboxEnabled: boolean
  sandboxInheritedFrom: string | null
  idleTimeoutSeconds: number
  activeSandboxes: ActiveSandbox[]
  allSandboxesCount: number
  images?: {
    dockerAvailable: boolean
    allPresent: boolean
    missingImages: string[]
    images: ImageStatus[]
    error?: string
  } | null
  doctor?: {
    ok: boolean
    insideContainer: boolean
    checks: DoctorCheck[]
    wrappers?: Array<{ name: string; present: boolean; path: string }>
    policies?: Array<{ name: string; present: boolean; path: string }>
  } | null
  landlock: string
  includeWorkdir: boolean
  readOnly: string[]
  readWrite: string[]
  endpoints: NetworkEndpoint[]
}

export type EvalResult = {
  command: string
  verdict: 'allow' | 'ask' | 'deny'
  summary: string
  sandboxChecks: Array<{ layer: string; status: string; detail: string }>
}

export type ModTab = 'egress' | 'filesystem' | 'setup' | 'settings'

export type BridgeState = {
  activeTab: ModTab
  report: InspectionReport | null
  lastCwd: string
  busyMessage: string | null
  statusNotice: string | null
  testCommand: string
  testEval: EvalResult | null
  testRunOutput: {
    exitCode: number
    stdout: string
    stderr: string
    durationMs?: number
    sandboxName?: string
  } | null
  newHost: string
  newMethodPath: string
}

export function createInitialState(): BridgeState {
  return {
    activeTab: 'egress',
    report: null,
    lastCwd: '',
    busyMessage: null,
    statusNotice: null,
    testCommand: 'curl -sS https://api.github.com/zen',
    testEval: null,
    testRunOutput: null,
    newHost: '',
    newMethodPath: 'GET /**',
  }
}

export async function runCtl($: any, subcommand: string, payload: Record<string, unknown>, timeoutMs = 15000): Promise<any> {
  const scriptPath = `${$.plugin.root}/scripts/openshell-ctl.mjs`
  const hookEnv = await $.process.hookEnv()
  const res = await $.process.run(
    ['node', scriptPath, subcommand, JSON.stringify(payload)],
    {
      cwd: (typeof payload.cwd === 'string' && payload.cwd) ? payload.cwd : undefined,
      env: hookEnv,
      timeoutMs,
    }
  )
  if (res.exitCode !== 0 && !res.stdout?.trim()) {
    throw new Error(res.stderr?.trim() || `openshell-ctl ${subcommand} failed (${res.exitCode})`)
  }
  const text = (res.stdout || '').trim()
  if (!text) return {}
  return JSON.parse(text)
}

export async function resolveWorkingDir($: any, state: BridgeState): Promise<string> {
  if (state.lastCwd) return state.lastCwd
  try {
    const cwd = await $.session.cwd()
    if (cwd) {
      state.lastCwd = cwd
      return cwd
    }
  } catch {}
  return '.'
}

export async function refreshReport(
  $: any,
  state: BridgeState,
  options: PluginOptionsConfig,
  includeDoctor = true
): Promise<InspectionReport | null> {
  const cwd = await resolveWorkingDir($, state)
  try {
    const report = (await runCtl(
      $,
      'inspect',
      {
        cwd,
        defaultSandboxMode: Boolean(options?.default_sandbox_mode),
        includeDoctor,
      },
      12000
    )) as InspectionReport
    state.report = report
    state.busyMessage = null
    $.ui.invalidate('ui.render')
    return report
  } catch (err: any) {
    state.busyMessage = null
    state.statusNotice = `Refresh failed: ${err?.message || String(err)}`
    $.ui.invalidate('ui.render')
    return state.report
  }
}

export function formatDoctorSummaryText(report: InspectionReport): string {
  if (report.insideContainer) {
    return [
      `OpenShell Bridge: Inside Container (${report.containerSandboxName || 'sandbox'})`,
      `Workspace: ${report.workspacePath} | Landlock: ${report.landlock}`,
      `Endpoints allowed: ${report.endpoints.length}`,
    ].join('\n')
  }
  const checks = report.doctor?.checks || []
  const lines = [
    `OpenShell Bridge (${report.projectName}) — Mode: ${report.sandboxEnabled ? 'SANDBOX' : 'HOSTMODE'}`,
    ...checks.map(c => `[${c.status.toUpperCase()}] ${c.label}: ${c.detail}`),
  ]
  if (report.activeSandboxes.length > 0) {
    lines.push(
      `Sandboxes: ${report.activeSandboxes.map(s => `${s.name} (${s.phase})`).join(', ')}`
    )
  }
  return lines.join('\n')
}
