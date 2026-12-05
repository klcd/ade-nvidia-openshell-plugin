// ============================================================================
// OpenShell Bridge — Orca Plugin Worker (src/worker.ts)
// ============================================================================
// SECURITY AUDIT SUMMARY FOR ORCA MAINTAINERS:
// - Execution tier: 'trusted-worker' (required for agent.launch.before hook and local openshell queries).
// - Host capabilities: [] (zero capabilities requested; no PTY, no shell, no network API).
// - Outbound network calls: ZERO (no fetch, no http/https client, no telemetry/tracking).
// - Subprocess boundary: Only invokes local 'openshell' binary with string[] argument arrays.
// - Launch hook: Validates agent allowlist, strips internal env variables, verifies wrapper binaries.
// See orca-plugin/REVIEW_GUIDE.md for complete audit steps.
// ============================================================================

import type { OrcaWorkerApi } from 'orca/worker'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type {
  ActiveSandboxInfo,
  CommandEvaluationResult,
  CommandExecutionOutput,
  CommandTestRunStatus,
} from './types.ts'
import {
  addL7Policy,
  type AddL7PolicyRequest,
  buildPolicyReport,
  buildPolicyReportAsync,
  detectRuntimeL7Block,
  discoverCurrentOrcaContext,
  evaluateCommandPolicy,
  executeTestCliCommand,
  getSandboxMode,
  listActiveSandboxes,
  pauseActiveSandbox,
  type PolicyInspectionReport,
  refreshOrcaContextCache,
  removeTemporaryL7Rule,
  resolveCurrentTabSandbox,
  resolveWorkspacePathById,
  resumeActiveSandbox,
  runSandboxDoctor,
  setDefaultSandboxEnabled,
  setSandboxIdleTimeoutSeconds,
  setSandboxMode,
  stopActiveSandbox,
} from './policy-inspector.ts'

const wrappers: Record<string, string> = {
  codex: 'codex-box',
  claude: 'claude-box',
  antigravity: 'agy-box',
  agy: 'agy-box',
}

const allowedExecutables: Record<string, string[]> = {
  codex: ['codex', 'codex-box'],
  claude: ['claude', 'claude-box'],
  antigravity: ['antigravity', 'agy', 'agy-box'],
  agy: ['antigravity', 'agy', 'agy-box'],
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`
}

/** Preserve Orca's arguments and prompt while replacing the first command token. */
export function bridgeCommand(agent: string, command: string, binDir: string): string | null {
  const wrapper = wrappers[agent]
  if (!wrapper) return null
  const executable = path.join(binDir, wrapper)
  if (!fs.existsSync(executable) || !fs.statSync(executable).isFile()) {
    throw new Error(`OpenShell bridge wrapper is missing: ${executable}`)
  }
  const match = /^(\s*)([\w./-]+)(?=\s|$)/.exec(command)
  const allowed = allowedExecutables[agent] || [agent]
  if (!match || !allowed.includes(path.basename(match[2]))) {
    throw new Error(`Unexpected ${agent} launch command; refusing an unverified rewrite`)
  }
  return `${match[1]}${shellQuote(executable)}${command.slice(match[0].length)}`
}

/** Format a concise text summary of allowed policies and coupled CLI commands for the command palette. */
export function formatCliPolicySummary(workspacePath?: string): string {
  const report = buildPolicyReport({ workspacePath })
  const lines: string[] = [
    `=== OpenShell Policy & CLI Command Report (${report.selectedWorkspace.name}) ===`,
    `Sandbox Mode: ${report.sandboxEnabled ? 'Enforced' : 'Deactivated (Host Mode)'}`,
    `Active Sandboxes: ${report.activeSandboxes.length > 0 ? report.activeSandboxes.map(s => `${s.name} (${s.phase})`).join(', ') : 'none'}`,
    '',
    '1. Agent Launch Policies & Coupled CLI Commands:',
  ]

  for (const agent of report.agents) {
    lines.push(`  • ${agent.displayName} (${agent.agent}) — Landlock: ${agent.landlockMode}, Profile: ${agent.providerProfile}`)
    for (const s of agent.surfaces) {
      lines.push(`      [${s.surface}] ${s.cliExample}`)
    }
    lines.push(`      Allowed Binaries: ${agent.allowedBinaries.join(', ')}`)
    lines.push(`      Allowed Egress:   ${agent.endpoints.map(e => `${e.host}:${e.port} (${e.access})`).join(', ')}`)
  }

  lines.push('', '2. Canonical CLI Command Permission Groups (DENY > ASK > ALLOW):')
  for (const group of report.permissionGroups) {
    const allows = group.rules.filter(r => r.action === 'allow').map(r => r.cliCommand)
    const denies = group.rules.filter(r => r.action === 'deny').map(r => r.cliCommand)
    lines.push(`  • [${group.scope}] ${group.name} (${group.sourceFile}) — ${group.description}`)
    if (allows.length > 0) lines.push(`      ALLOW (${allows.length}): ${allows.join(' | ')}`)
    if (denies.length > 0) lines.push(`      DENY  (${denies.length}): ${denies.join(' | ')}`)
  }

  lines.push('', '3. In-Sandbox Orchestration Delegation CLI Commands:')
  for (const cmd of report.delegation.allowedCliCommands) {
    lines.push(`  • ${cmd.command}`)
  }

  return lines.join('\n')
}

const STATUS_BAR_TOOLTIP_MAX = 256

function clampStatusBarTooltip(tooltip: string): string {
  if (tooltip.length <= STATUS_BAR_TOOLTIP_MAX) return tooltip
  return `${tooltip.slice(0, STATUS_BAR_TOOLTIP_MAX - 1)}…`
}

function formatEndpointCompact(endpoint: string | null): string | null {
  if (!endpoint) return null
  return endpoint.replace(/^https?:\/\//i, '')
}

/** Format the footer hover tooltip (<=256 chars) when OpenShell Sandbox mode is active. */
export function formatSandboxStatusTooltip(params: {
  report: PolicyInspectionReport
  currentSb: ActiveSandboxInfo | null
  isPaused: boolean
  egressCount: number
}): string {
  const { report, currentSb, isPaused, egressCount } = params
  const activeAgent = report.agents[0]
  const agentDisplay = activeAgent?.displayName || report.currentAgent
  const providerProfile = report.sandboxIdentity?.providerProfile || activeAgent?.providerProfile || report.currentAgent
  const containerUser = report.sandboxIdentity?.containerUser || 'ubuntu'
  const gitAuthor = report.sandboxIdentity?.gitAuthor || null

  const headerLine = currentSb
    ? `Sandbox ${currentSb.name} (${report.currentAgent}, ${isPaused ? 'Paused' : currentSb.phase}, ${egressCount} egress)`
    : `Sandbox enforced (${report.currentAgent}, idle, ${egressCount} egress)`

  const loc = report.sandboxLocation
  const compactEp = formatEndpointCompact(loc?.gatewayEndpoint || null)
  const gatewayDesc = loc
    ? compactEp
      ? loc.gatewayName === 'openshell'
        ? compactEp
        : `${loc.gatewayName} @ ${compactEp}`
      : loc.gatewayName
    : 'openshell'
  const runtimeLabel = loc?.runtimeLabel || 'Local Docker'
  const rawImage = loc?.container?.image
  const containerImage =
    rawImage && !/^[0-9a-f]{12,64}$/i.test(rawImage)
      ? rawImage
      : activeAgent?.containerImage || rawImage || ''
  const workdir = loc?.containerWorkdir || `/sandbox/${report.selectedWorkspace.name}`

  const buildLines = (author: string | null, includeImage: boolean, includeProfile: boolean) => {
    const agentPart = includeProfile ? `${agentDisplay} (${providerProfile})` : agentDisplay
    const identityParts = [containerUser, agentPart]
    if (author) identityParts.push(author)
    const identityLine = `As: ${identityParts.join(' · ')}`

    const locParts = [`${runtimeLabel} (${gatewayDesc})`]
    if (loc?.container?.id) locParts.push(`id ${loc.container.id}`)
    if (includeImage && containerImage) locParts.push(containerImage)
    locParts.push(workdir)
    const locationLine = `In: ${locParts.join(' · ')}`

    return [headerLine, identityLine, locationLine].join('\n')
  }

  const authorNoEmail = gitAuthor ? gitAuthor.replace(/\s*<[^>]+>$/, '').trim() || gitAuthor : null
  const candidates = [
    buildLines(gitAuthor, true, true),
    buildLines(gitAuthor, false, true),
    buildLines(authorNoEmail, false, true),
    buildLines(authorNoEmail, false, false),
  ]
  for (const candidate of candidates) {
    if (candidate.length <= STATUS_BAR_TOOLTIP_MAX) return candidate
  }
  return clampStatusBarTooltip(candidates[candidates.length - 1])
}

function peekPendingDelegationScope(
  workspaceId?: string,
  agent?: string
): { parentProjectRoot?: string } | null {
  if (!workspaceId || !agent) return null
  const delegationHome =
    process.env.OPENSHELL_BRIDGE_DELEGATION_HOME || path.join(os.homedir(), '.agents', 'orca-openshell-delegation')
  const pendingDir = path.join(delegationHome, 'pending-scopes')
  if (!fs.existsSync(pendingDir)) return null
  const expectedWs = workspaceId.startsWith('id:') ? workspaceId : `id:${workspaceId}`
  const now = Date.now()
  let files: string[]
  try {
    files = fs.readdirSync(pendingDir).filter(f => f.endsWith('.json')).sort()
  } catch {
    return null
  }
  for (const file of files) {
    const full = path.join(pendingDir, file)
    try {
      const data = JSON.parse(fs.readFileSync(full, 'utf8')) as {
        workspace?: string
        parentProjectRoot?: string
        agent?: string
        at?: number
      }
      if (typeof data.at !== 'number' || now - data.at > 60_000) continue
      if (data.workspace === expectedWs && data.agent === agent) {
        return { parentProjectRoot: data.parentProjectRoot }
      }
    } catch {}
  }
  return null
}

function claimPendingDelegationScope(terminalId: string, workspaceId: string, agent: string): void {
  const delegationHome = process.env.OPENSHELL_BRIDGE_DELEGATION_HOME || path.join(os.homedir(), '.agents', 'orca-openshell-delegation')
  const pendingDir = path.join(delegationHome, 'pending-scopes')
  if (!fs.existsSync(pendingDir)) return
  const expectedWs = workspaceId.startsWith('id:') ? workspaceId : `id:${workspaceId}`
  const now = Date.now()
  let files: string[]
  try {
    files = fs.readdirSync(pendingDir).filter(f => f.endsWith('.json')).sort()
  } catch {
    return
  }
  for (const file of files) {
    const full = path.join(pendingDir, file)
    const claiming = `${full}.${process.pid}.claiming`
    try {
      const data = JSON.parse(fs.readFileSync(full, 'utf8')) as {
        id?: string
        workspace?: string
        projectRoot?: string
        agent?: string
        fileScope?: { readPaths: string[] | null; writePaths: string[] | null } | null
        openshellPolicy?: Record<string, unknown> | null
        tempPolicyFilePath?: string | null
        tempPolicyCreatedDirs?: string[]
        pendingGrant?: Record<string, unknown>
        at?: number
      }
      if (typeof data.at !== 'number' || now - data.at > 60_000) {
        try { fs.unlinkSync(full) } catch {}
        continue
      }
      if (data.workspace === expectedWs && data.agent === agent) {
        try {
          fs.renameSync(full, claiming)
        } catch {
          continue
        }
        if (data.fileScope || data.openshellPolicy || data.tempPolicyFilePath) {
          const scopesDir = path.join(delegationHome, 'scopes')
          fs.mkdirSync(scopesDir, { recursive: true, mode: 0o700 })
          const key = crypto.createHash('sha256').update(terminalId).digest('hex')
          const dest = path.join(scopesDir, `${key}.json`)
          const tmp = `${dest}.${process.pid}`
          fs.writeFileSync(tmp, JSON.stringify({
            terminal: terminalId,
            workspace: data.workspace,
            projectRoot: data.projectRoot,
            fileScope: data.fileScope ?? null,
            ...(data.openshellPolicy ? { openshellPolicy: data.openshellPolicy } : {}),
            ...(data.tempPolicyFilePath ? { tempPolicyFilePath: data.tempPolicyFilePath } : {}),
            ...(data.tempPolicyCreatedDirs ? { tempPolicyCreatedDirs: data.tempPolicyCreatedDirs } : {}),
            at: now,
          }), { mode: 0o600 })
          fs.renameSync(tmp, dest)
        }
        if (data.pendingGrant) {
          const grantsDir = path.join(delegationHome, 'grants')
          fs.mkdirSync(grantsDir, { recursive: true, mode: 0o700 })
          const key = crypto.createHash('sha256').update(terminalId).digest('hex')
          const gDest = path.join(grantsDir, `${key}.json`)
          const gTmp = `${gDest}.${process.pid}`
          fs.writeFileSync(gTmp, JSON.stringify({ ...data.pendingGrant, terminal: terminalId }), { mode: 0o600 })
          fs.renameSync(gTmp, gDest)
        }
        if (data.id) {
          const claimedDir = path.join(delegationHome, 'claimed-scopes')
          fs.mkdirSync(claimedDir, { recursive: true, mode: 0o700 })
          const cDest = path.join(claimedDir, `${data.id}.json`)
          const cTmp = `${cDest}.${process.pid}`
          fs.writeFileSync(cTmp, JSON.stringify({ id: data.id, terminal: terminalId, workspace: expectedWs, at: now }), { mode: 0o600 })
          fs.renameSync(cTmp, cDest)
        }
        try { fs.unlinkSync(claiming) } catch {}
        return
      }
    } catch {}
  }
}

export default function activate(orca: OrcaWorkerApi): void {
  let lastAgent: string | undefined
  let isSwitchingMode = false
  let lastLoggedStatusKey = ''

  const setStatusBarSwitching = (nextEnabled: boolean) => {
    if (!orca.host?.call) return
    isSwitchingMode = true
    void orca.host.call('statusBar.update', {
      id: 'openshell-status',
      text: nextEnabled ? 'Starting...' : 'Stopping...',
      icon: 'refresh',
      tone: 'neutral',
      tooltip: nextEnabled
        ? 'Starting OpenShell sandbox and switching mode...'
        : 'Disabling sandbox and switching to host execution...',
      visible: true,
    }).catch((err: unknown) => {
      orca.log?.(`statusBar.update (switching) failed: ${String((err as Error)?.message || err)}`)
    })
  }

  const updateStatusBarFromReport = (report: PolicyInspectionReport, force = false) => {
    if (!orca.host?.call) return
    if (isSwitchingMode && !force) return
    try {
      const currentSb = report.activeSandboxes[0] || null
      const isPaused = Boolean(currentSb && /stopped/i.test(currentSb.phase || ''))
      const isRunning = Boolean(currentSb && !isPaused)
      const egressCount = report.agents[0]?.endpoints?.length || 0
      const enabled = report.sandboxEnabled !== false
      const imgReport = report.sandboxImages
      const missingImages = imgReport?.missingImages || []
      const hasImageAlarm =
        enabled && Boolean(imgReport && (!imgReport.dockerAvailable || !imgReport.allPresent))

      const text = !enabled ? 'Hostmode' : hasImageAlarm ? 'Sandbox ⚠️' : 'Sandbox'
      const tone = !enabled
        ? 'warning'
        : hasImageAlarm
          ? 'warning'
          : isRunning
            ? 'accent'
            : 'success'
      const icon = hasImageAlarm ? 'warning' : 'layers'

      let tooltip: string
      if (!enabled) {
        tooltip = `Hostmode (${report.selectedWorkspace.name}) — Running directly on the host. Click to work inside an OpenShell sandbox.`
      } else if (hasImageAlarm) {
        if (!imgReport?.dockerAvailable) {
          tooltip = `⚠️ Docker daemon unavailable: ${imgReport?.error || 'Docker not running'} — Sandbox mode cannot start containers. Click to switch to Hostmode.`
        } else {
          tooltip = `⚠️ Missing required sandbox image(s): ${missingImages.join(', ')} — Run ./install.sh in repository to build. Click to switch to Hostmode.`
        }
      } else {
        tooltip = formatSandboxStatusTooltip({
          report,
          currentSb,
          isPaused,
          egressCount,
        })
      }
      const statusKey = `${report.selectedWorkspace.path}|${text}|${currentSb?.name || ''}`
      if (statusKey !== lastLoggedStatusKey) {
        lastLoggedStatusKey = statusKey
        orca.log?.(`Status bar -> ${text} (${report.selectedWorkspace.path}${currentSb ? `, sandbox=${currentSb.name}` : ''})`)
      }
      void orca.host.call('statusBar.update', {
        id: 'openshell-status',
        text: text.slice(0, 64),
        icon,
        tone,
        tooltip: clampStatusBarTooltip(tooltip),
        visible: true,
      }).catch((err: unknown) => {
        orca.log?.(`statusBar.update failed (${text}): ${String((err as Error)?.message || err)}`)
      })
    } catch (err: unknown) {
      orca.log?.(`updateStatusBarFromReport error: ${String((err as Error)?.message || err)}`)
    }
  }

  const broadcastReportToPanels = (report: PolicyInspectionReport) => {
    try {
      orca.panels?.post?.('reportUpdated', JSON.parse(JSON.stringify(report)))
    } catch {}
  }

  const refreshStatusBar = () => {
    if (!orca.host?.call) return
    void buildPolicyReportAsync({ fallbackAgent: lastAgent })
      .then(updateStatusBarFromReport)
      .catch((err: unknown) => {
        orca.log?.(`refreshStatusBar failed: ${String((err as Error)?.message || err)}`)
      })
  }

  // --------------------------------------------------------------------------
  // agent.launch.before Hook
  // Fail-closed hook ("onError": "deny"):
  // 1. Checks if agent is in the supported allowlist (claude, codex, antigravity).
  // 2. Sanitizes environment variables to prevent bridge variable injection.
  // 3. Checks per-worktree sandbox mode: if disabled, lets launch proceed on host.
  // 4. Verifies wrapper binary exists before rewriting launch command.
  // --------------------------------------------------------------------------
  orca.hooks.on('agent.launch.before', (event, next) => {
    if (event.agent) lastAgent = event.agent
    // Ignore any agent outside our explicit wrapper allowlist
    if (!(event.agent in wrappers)) return next()

    // Sanitize incoming environment to prevent untrusted OPENSHELL_BRIDGE_* injection
    const safeEnv = Object.fromEntries(
      Object.entries(event.env).filter(
        ([key]) => !key.startsWith('OPENSHELL_BRIDGE_') && key !== 'OPENSHELL_SANDBOX_DISABLED'
      )
    )
    const launchWorkspacePath = resolveWorkspacePathById(event.workspaceId)
    const pendingDelegation = peekPendingDelegationScope(event.workspaceId, event.agent)
    const extraParentPaths =
      launchWorkspacePath &&
      pendingDelegation?.parentProjectRoot &&
      launchWorkspacePath !== pendingDelegation.parentProjectRoot
        ? { [launchWorkspacePath]: pendingDelegation.parentProjectRoot }
        : undefined
    const sandboxState = getSandboxMode({
      workspacePath: launchWorkspacePath,
      workspaceId: event.workspaceId,
      parentPaths: extraParentPaths,
    })
    if (!sandboxState.enabled && !pendingDelegation) {
      orca.log(`OpenShell sandboxing deactivated for worktree; launching ${event.agent} on host in ${event.workspaceId ?? launchWorkspacePath ?? 'unknown workspace'}`)
      setTimeout(refreshStatusBar, 500)
      return next({
        ...event,
        env: {
          ...safeEnv,
          OPENSHELL_SANDBOX_DISABLED: '1',
        },
      })
    }
    try {
      const binDir = process.env.ORCA_OPENSHELL_BRIDGE_BIN_DIR || path.join(os.homedir(), '.local', 'bin')
      const command = bridgeCommand(event.agent, event.command, binDir)
      if (!command) return { deny: 'No OpenShell bridge wrapper is configured for this agent' }
      const policyDir = process.env.ORCA_OPENSHELL_POLICY_DIR || path.join(os.homedir(), '.agents', 'orca-openshell-policies')
      let policyFile = path.join(policyDir, `${event.agent}.json`)
      if (!fs.existsSync(policyFile)) {
        if (event.agent === 'antigravity') policyFile = path.join(policyDir, 'agy.json')
        else if (event.agent === 'agy') policyFile = path.join(policyDir, 'antigravity.json')
      }
      if (!fs.existsSync(policyFile)) return { deny: `OpenShell policy is missing: ${policyFile}` }
      if (event.terminalId && event.workspaceId) {
        claimPendingDelegationScope(event.terminalId, event.workspaceId, event.agent)
      }
      orca.log(`OpenShell bridge selected for ${event.agent} in ${event.workspaceId ?? 'unknown workspace'}`)
      setTimeout(refreshStatusBar, 1500)
      return next({ ...event, command, env: {
        ...safeEnv,
        OPENSHELL_BRIDGE_REQUIRED: '1',
        OPENSHELL_BRIDGE_POLICY_FILE: policyFile,
        ...(event.terminalId && event.workspaceId ? {
          OPENSHELL_BRIDGE_TERMINAL_ID: event.terminalId,
          OPENSHELL_BRIDGE_WORKSPACE_ID: event.workspaceId,
        } : {}),
      } })
    } catch (error) {
      return { deny: String(error) }
    }
  })

  const toStrictJson = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T

  orca.panels?.handle('getPolicyReport', async (input) => {
    const req = (input && typeof input === 'object' ? input : {}) as { workspacePath?: string; agent?: string }
    const report = await buildPolicyReportAsync({
      workspacePath: req.workspacePath,
      agent: req.agent,
      fallbackAgent: lastAgent,
    })
    updateStatusBarFromReport(report)
    return toStrictJson(report)
  })

  orca.panels?.handle('setSandboxMode', async (input) => {
    const req = (input && typeof input === 'object' ? input : {}) as {
      enabled?: boolean
      workspacePath?: string
      workspaceId?: string
      parentPaths?: Record<string, string>
      agent?: string
    }
    const targetWorkspacePath =
      req.workspacePath ||
      resolveWorkspacePathById(req.workspaceId) ||
      discoverCurrentOrcaContext({ agent: req.agent, fallbackAgent: lastAgent }).workspace.path

    setStatusBarSwitching(Boolean(req.enabled))
    setSandboxMode(Boolean(req.enabled), {
      workspacePath: targetWorkspacePath,
      workspaceId: req.workspaceId,
      parentPaths: req.parentPaths,
    })
    const report = await buildPolicyReportAsync({
      workspacePath: req.workspacePath || targetWorkspacePath,
      agent: req.agent,
      fallbackAgent: lastAgent,
    })
    isSwitchingMode = false
    updateStatusBarFromReport(report, true)
    broadcastReportToPanels(report)
    return toStrictJson(report)
  })

  orca.panels?.handle('setDefaultSandboxMode', async (input) => {
    const req = (input && typeof input === 'object' ? input : {}) as {
      enabled?: boolean
      workspacePath?: string
      agent?: string
    }
    setDefaultSandboxEnabled(Boolean(req.enabled))
    const report = await buildPolicyReportAsync({
      workspacePath: req.workspacePath,
      agent: req.agent,
      fallbackAgent: lastAgent,
    })
    updateStatusBarFromReport(report)
    broadcastReportToPanels(report)
    return toStrictJson(report)
  })

  orca.panels?.handle('setSandboxIdleTimeout', async (input) => {
    const req = (input && typeof input === 'object' ? input : {}) as {
      seconds?: number
      sandboxName?: string
      paneKey?: string
      agentSessionId?: string
      terminalId?: string
      workspacePath?: string
      agent?: string
    }
    const ctx = discoverCurrentOrcaContext({
      workspacePath: req.workspacePath,
      agent: req.agent,
      fallbackAgent: lastAgent,
    })
    const currentTabSb =
      req.sandboxName ||
      resolveCurrentTabSandbox({
        allSandboxes: listActiveSandboxes(),
        selectedWorkspace: ctx.workspace,
        currentAgent: ctx.currentAgent,
        activeAgentSessions: ctx.activeAgentSessions,
      })[0]?.name
    const activePaneKey = req.paneKey || ctx.activeAgentSessions[0]?.paneKey || undefined

    setSandboxIdleTimeoutSeconds(Number(req.seconds ?? 300), {
      sandboxName: currentTabSb,
      paneKey: activePaneKey,
      agentSessionId: req.agentSessionId,
      terminalId: req.terminalId,
      workspacePath: req.workspacePath || ctx.workspace.path,
      agent: req.agent || ctx.currentAgent,
    })
    const report = await buildPolicyReportAsync({
      workspacePath: req.workspacePath,
      agent: req.agent,
      fallbackAgent: lastAgent,
    })
    updateStatusBarFromReport(report)
    return toStrictJson(report)
  })

  orca.panels?.handle('pauseSandbox', async (input) => {
    const req = (input && typeof input === 'object' ? input : {}) as {
      sandboxName?: string
      workspacePath?: string
      agent?: string
    }
    const res = await pauseActiveSandbox(String(req.sandboxName || ''))
    const report = await buildPolicyReportAsync({
      workspacePath: req.workspacePath,
      agent: req.agent,
      fallbackAgent: lastAgent,
    })
    updateStatusBarFromReport(report)
    return toStrictJson({ ...res, report })
  })

  orca.panels?.handle('resumeSandbox', async (input) => {
    const req = (input && typeof input === 'object' ? input : {}) as {
      sandboxName?: string
      workspacePath?: string
      agent?: string
    }
    const res = await resumeActiveSandbox(String(req.sandboxName || ''))
    const report = await buildPolicyReportAsync({
      workspacePath: req.workspacePath,
      agent: req.agent,
      fallbackAgent: lastAgent,
    })
    updateStatusBarFromReport(report)
    return toStrictJson({ ...res, report })
  })

  orca.panels?.handle('stopSandbox', async (input) => {
    const req = (input && typeof input === 'object' ? input : {}) as {
      sandboxName?: string
      workspacePath?: string
      agent?: string
    }
    const res = await stopActiveSandbox(String(req.sandboxName || ''))
    const report = await buildPolicyReportAsync({
      workspacePath: req.workspacePath,
      agent: req.agent,
      fallbackAgent: lastAgent,
    })
    updateStatusBarFromReport(report)
    return toStrictJson({ ...res, report })
  })

  const MAX_RUN_OUTPUT_BYTES = 256 * 1024
  const activeCommandRuns = new Map<
    string,
    {
      runId: string
      status: 'running' | 'done' | 'cancelled'
      startedAtMs: number
      finishedAtMs?: number
      stdout: string
      stderr: string
      evalResult: CommandEvaluationResult
      error?: string
      controller: AbortController
    }
  >()

  const appendCappedText = (current: string, addition: string): string => {
    const combined = current + addition
    if (combined.length <= MAX_RUN_OUTPUT_BYTES) return combined
    return combined.slice(combined.length - MAX_RUN_OUTPUT_BYTES)
  }

  const pruneFinishedCommandRuns = () => {
    const cutoff = Date.now() - 10 * 60 * 1000
    for (const [id, entry] of activeCommandRuns) {
      if (entry.status !== 'running' && (entry.finishedAtMs ?? entry.startedAtMs) < cutoff) {
        activeCommandRuns.delete(id)
      }
    }
    while (activeCommandRuns.size > 20) {
      const oldest = activeCommandRuns.keys().next().value
      if (!oldest) break
      activeCommandRuns.delete(oldest)
    }
  }

  const buildDeniedHostExecution = (workspacePath: string): CommandExecutionOutput => ({
    executed: false,
    target: 'host',
    sandboxName: null,
    cwd: workspacePath,
    exitCode: null,
    stdout: '',
    stderr: '',
    durationMs: 0,
    skippedReason: 'Blocked by DENY policy in Host Mode.',
  })

  const applyExecutionToEvalResult = (
    evalResult: CommandEvaluationResult,
    command: string,
    execution: CommandExecutionOutput
  ) => {
    evalResult.execution = execution
    const runtimeL7 = detectRuntimeL7Block(command, execution.stdout, execution.stderr)
    if (runtimeL7 && !evalResult.l7Suggestion) {
      evalResult.l7Suggestion = runtimeL7
      evalResult.verdict = 'deny'
      evalResult.summary = `Network egress to ${runtimeL7.host}:${runtimeL7.port} was blocked at runtime by the OpenShell L7 proxy.`
    }
    refreshStatusBar()
  }

  orca.panels?.handle('evaluateCommand', async (input, context) => {
    const req = (input && typeof input === 'object' ? input : {}) as {
      command?: string
      workspacePath?: string
      agent?: string
      execute?: boolean
      forceExecute?: boolean
      timeoutMs?: number
    }
    const command = String(req.command || '')
    const report = await buildPolicyReportAsync({
      workspacePath: req.workspacePath,
      agent: req.agent,
      fallbackAgent: lastAgent,
    })
    const evalResult = evaluateCommandPolicy(command, report)
    if (req.execute && command.trim()) {
      if (evalResult.verdict === 'deny' && report.sandboxEnabled === false && !req.forceExecute) {
        evalResult.execution = buildDeniedHostExecution(report.selectedWorkspace.path)
      } else {
        const execution = await executeTestCliCommand(command, report, {
          timeoutMs: typeof req.timeoutMs === 'number' && req.timeoutMs > 0 ? req.timeoutMs : undefined,
          signal: context?.signal,
        })
        applyExecutionToEvalResult(evalResult, command, execution)
      }
    }
    return toStrictJson(evalResult)
  })

  orca.panels?.handle('startCommandTest', async (input) => {
    const req = (input && typeof input === 'object' ? input : {}) as {
      command?: string
      workspacePath?: string
      agent?: string
      forceExecute?: boolean
      timeoutMs?: number
    }
    const command = String(req.command || '')
    const report = await buildPolicyReportAsync({
      workspacePath: req.workspacePath,
      agent: req.agent,
      fallbackAgent: lastAgent,
    })
    const evalResult = evaluateCommandPolicy(command, report)
    const startedAtMs = Date.now()

    if (!command.trim()) {
      const doneStatus: CommandTestRunStatus = {
        runId: '',
        status: 'done',
        startedAtMs,
        elapsedMs: 0,
        stdout: '',
        stderr: '',
        evalResult,
      }
      return toStrictJson(doneStatus)
    }

    if (evalResult.verdict === 'deny' && report.sandboxEnabled === false && !req.forceExecute) {
      evalResult.execution = buildDeniedHostExecution(report.selectedWorkspace.path)
      const doneStatus: CommandTestRunStatus = {
        runId: '',
        status: 'done',
        startedAtMs,
        elapsedMs: 0,
        stdout: '',
        stderr: '',
        evalResult,
      }
      return toStrictJson(doneStatus)
    }

    pruneFinishedCommandRuns()
    const runId = crypto.randomUUID()
    const controller = new AbortController()
    const run = {
      runId,
      status: 'running' as 'running' | 'done' | 'cancelled',
      startedAtMs,
      finishedAtMs: undefined as number | undefined,
      stdout: '',
      stderr: '',
      evalResult,
      error: undefined as string | undefined,
      controller,
    }
    activeCommandRuns.set(runId, run)

    const timeoutMs =
      typeof req.timeoutMs === 'number' && req.timeoutMs > 0 ? req.timeoutMs : 300000

    void executeTestCliCommand(command, report, {
      timeoutMs,
      signal: controller.signal,
      onOutput: chunk => {
        if (chunk.stream === 'stdout') {
          run.stdout = appendCappedText(run.stdout, chunk.text)
        } else {
          run.stderr = appendCappedText(run.stderr, chunk.text)
        }
      },
    })
      .then(execution => {
        run.finishedAtMs = Date.now()
        run.status = controller.signal.aborted ? 'cancelled' : 'done'
        applyExecutionToEvalResult(run.evalResult, command, execution)
      })
      .catch(err => {
        run.finishedAtMs = Date.now()
        run.status = controller.signal.aborted ? 'cancelled' : 'done'
        const message = String(err?.message || err || 'Command failed')
        run.error = message
        run.stderr = appendCappedText(run.stderr, message)
        run.evalResult.execution = {
          executed: true,
          target: report.sandboxEnabled === false ? 'host' : 'sandbox',
          sandboxName: null,
          cwd: report.selectedWorkspace.path,
          exitCode: 1,
          stdout: run.stdout,
          stderr: run.stderr,
          durationMs: Date.now() - startedAtMs,
        }
      })

    const initialStatus: CommandTestRunStatus = {
      runId,
      status: run.status,
      startedAtMs: run.startedAtMs,
      elapsedMs: Date.now() - run.startedAtMs,
      stdout: run.stdout,
      stderr: run.stderr,
      evalResult: run.evalResult,
    }
    return toStrictJson(initialStatus)
  })

  orca.panels?.handle('getCommandTestStatus', (input) => {
    const req = (input && typeof input === 'object' ? input : {}) as { runId?: string }
    const run = activeCommandRuns.get(String(req.runId || ''))
    if (!run) {
      return toStrictJson({ error: 'Unknown or expired command run.' })
    }
    const status: CommandTestRunStatus = {
      runId: run.runId,
      status: run.status,
      startedAtMs: run.startedAtMs,
      elapsedMs: (run.finishedAtMs ?? Date.now()) - run.startedAtMs,
      stdout: run.stdout,
      stderr: run.stderr,
      evalResult: run.evalResult,
      ...(run.error ? { error: run.error } : {}),
    }
    return toStrictJson(status)
  })

  orca.panels?.handle('cancelCommandTest', (input) => {
    const req = (input && typeof input === 'object' ? input : {}) as { runId?: string }
    const run = activeCommandRuns.get(String(req.runId || ''))
    if (!run) {
      return toStrictJson({ ok: false })
    }
    run.controller.abort()
    if (run.status === 'running') {
      run.status = 'cancelled'
      run.finishedAtMs = Date.now()
      if (!run.evalResult.execution) {
        run.evalResult.execution = {
          executed: true,
          target: 'sandbox',
          sandboxName: null,
          cwd: '',
          exitCode: 130,
          stdout: run.stdout,
          stderr: run.stderr ? `${run.stderr}\nCommand cancelled.` : 'Command cancelled.',
          durationMs: run.finishedAtMs - run.startedAtMs,
        }
      }
    }
    return toStrictJson({ ok: true })
  })

  orca.panels?.handle('addL7Policy', (input) => {
    const req = (input && typeof input === 'object' ? input : {}) as unknown as Partial<AddL7PolicyRequest>
    const res = addL7Policy({
      scope: req.scope || 'workspace',
      host: req.host || '',
      ...req,
      agent: req.agent,
    })
    refreshStatusBar()
    return toStrictJson(res)
  })

  orca.panels?.handle('removeTemporaryL7Rule', async (input) => {
    const req = (input && typeof input === 'object' ? input : {}) as {
      sandboxName?: string
      workspacePath?: string
      host?: string
      port?: number
      agent?: string
    }
    const res = removeTemporaryL7Rule({
      sandboxName: req.sandboxName,
      workspacePath: req.workspacePath,
      host: String(req.host || ''),
      port: req.port,
    })
    const report = await buildPolicyReportAsync({
      workspacePath: req.workspacePath,
      agent: req.agent,
      fallbackAgent: lastAgent,
    })
    updateStatusBarFromReport(report)
    return toStrictJson({ ...res, report })
  })

  orca.panels?.handle('runDoctor', async (input) => {
    const req = (input && typeof input === 'object' ? input : {}) as {
      workspacePath?: string
      agent?: string
    }
    const doctor = await runSandboxDoctor()
    const report = await buildPolicyReportAsync({
      workspacePath: req.workspacePath,
      agent: req.agent,
      fallbackAgent: lastAgent,
    })
    updateStatusBarFromReport(report)
    return toStrictJson({ doctor, report })
  })

  orca.commands?.register('openshell.inspectPolicies', async (input) => {
    const req = (input && typeof input === 'object' ? input : {}) as {
      workspacePath?: string
      workspaceId?: string
      agent?: string
      enabled?: boolean
      inspectOnly?: boolean
    }
    if (!req.workspacePath) {
      await refreshOrcaContextCache(undefined, true)
    }
    const ctx = discoverCurrentOrcaContext({
      workspacePath: req.workspacePath,
      agent: req.agent,
      fallbackAgent: lastAgent,
    })
    const targetWorkspacePath =
      req.workspacePath || resolveWorkspacePathById(req.workspaceId) || ctx.workspace.path
    const targetWorkspaceId = req.workspaceId || ctx.workspace.id

    if (req.inspectOnly) {
      const report = await buildPolicyReportAsync({
        workspacePath: targetWorkspacePath,
        agent: req.agent,
        fallbackAgent: lastAgent,
      })
      updateStatusBarFromReport(report)
      return formatCliPolicySummary(targetWorkspacePath)
    }

    const currentMode = getSandboxMode({
      workspacePath: targetWorkspacePath,
      workspaceId: targetWorkspaceId,
    })
    const nextEnabled = typeof req.enabled === 'boolean' ? req.enabled : !currentMode.enabled

    setStatusBarSwitching(nextEnabled)
    try {
      orca.panels?.post?.('sandboxSwitching', { nextEnabled })
    } catch {}

    const startTime = Date.now()
    setSandboxMode(nextEnabled, {
      workspacePath: targetWorkspacePath,
      workspaceId: targetWorkspaceId,
    })

    if (process.env.NODE_ENV !== 'test') {
      const elapsed = Date.now() - startTime
      if (elapsed < 350) {
        await new Promise(r => setTimeout(r, 350 - elapsed))
      }
    }

    const report = await buildPolicyReportAsync({
      workspacePath: targetWorkspacePath,
      agent: req.agent,
      fallbackAgent: lastAgent,
    })
    isSwitchingMode = false
    updateStatusBarFromReport(report, true)
    broadcastReportToPanels(report)

    const modeLabel = report.sandboxEnabled ? 'On (Enforced)' : 'Off (Host Mode)'
    orca.log?.(`Toggled OpenShell sandbox mode for ${report.selectedWorkspace.name} (${targetWorkspacePath}) -> ${modeLabel}`)
    return `OpenShell Sandbox for ${report.selectedWorkspace.name}: ${modeLabel}`
  })

  ;(orca as any).events?.on?.('workspace.changed', () => {
    void refreshOrcaContextCache(undefined, true).then(() => {
      refreshStatusBar()
    })
  })

  refreshStatusBar()
  const timer = setInterval(refreshStatusBar, 4000)
  timer.unref?.()
}
