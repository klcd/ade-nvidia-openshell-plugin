#!/usr/bin/env node
import path from 'node:path'
import {
  addL7Policy,
  evaluateCommandPolicy,
} from './lib/policy.mjs'
import {
  getAugmentedEnv,
  inspectFullEnvironment,
  performSandboxAction,
  resolveBinary,
  runDoctorChecks,
  runTestCommand,
} from './lib/sandbox.mjs'
import {
  getHomeDir,
  getSandboxMode,
  removeSessionEgressRule,
  resolveGitWorkspaceInfo,
  setDefaultSandboxEnabled,
  setSandboxIdleTimeoutSeconds,
  setSandboxMode,
} from './lib/state.mjs'

function formatSummaryText(report) {
  if (report.insideContainer) {
    return [
      `OpenShell Bridge (${report.projectName}) — Mode: CONTAINER (${report.containerSandboxName || '/sandbox'})`,
      `Workspace: ${report.workspacePath} | Landlock: ${report.landlock}`,
      `Endpoints: ${report.endpoints?.length ?? 0} allowed`,
    ].join('\n')
  }
  const checks = report.doctor?.checks || []
  const lines = [
    `OpenShell Bridge (${report.projectName}) — Mode: ${report.sandboxEnabled ? 'SANDBOX' : 'HOSTMODE'}`,
    `Workspace: ${report.workspacePath} | Landlock: ${report.landlock} | Endpoints: ${report.endpoints?.length ?? 0}`,
    ...checks.map(c => `[${String(c.status).toUpperCase()}] ${c.label}: ${c.detail}`),
  ]
  if (report.activeSandboxes?.length) {
    lines.push(`Active sandboxes: ${report.activeSandboxes.map(s => `${s.name} (${s.phase})`).join(', ')}`)
  }
  return lines.join('\n')
}

const TOOLS = [
  {
    name: 'openshell_status',
    description:
      'Inspect OpenShell sandbox mode (Sandbox Mode vs Host Mode), active Codex sandboxes, Landlock filesystem rules, L7 egress rules, and Docker/gateway readiness.',
    inputSchema: {
      type: 'object',
      properties: {
        cwd: { type: 'string', description: 'Optional workspace path (defaults to current working directory).' },
        includeDoctor: { type: 'boolean', description: 'Include Docker/gateway/wrapper doctor checks (default true).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'openshell_doctor',
    description:
      'Check OpenShell CLI, gateway connectivity, required Docker sandbox images (openshell-base, openshell-antigravity, openshell-claude, openshell-codex), codex-box wrapper, and baseline policies.',
    inputSchema: {
      type: 'object',
      properties: {
        cwd: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'openshell_toggle_mode',
    description:
      'Toggle or update per-worktree Sandbox Mode vs Host Mode, global default sandbox mode, or Auto-Pause idle timeout in ~/.config/orca-openshell/sandbox-mode.json.',
    inputSchema: {
      type: 'object',
      properties: {
        cwd: { type: 'string' },
        enabled: { type: 'boolean', description: 'Enable (true) or disable (false) Sandbox Mode for this workspace.' },
        defaultEnabled: { type: 'boolean', description: 'Optional global default Sandbox Mode across workspaces.' },
        idleTimeoutSeconds: { type: 'number', description: 'Optional Auto-Pause idle timeout in seconds (60-3600).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'openshell_add_l7_rule',
    description:
      'Add an L7 HTTP egress allow/deny rule for Codex (session temporary, workspace .agents/policies/l7-custom.json, or global ~/.agents/orca-openshell-policies/codex.json) and hot-apply to ready sandboxes.',
    inputSchema: {
      type: 'object',
      properties: {
        cwd: { type: 'string' },
        scope: { type: 'string', enum: ['session', 'workspace', 'global'] },
        host: { type: 'string' },
        port: { type: 'number' },
        action: { type: 'string', enum: ['allow', 'deny'] },
        method: { type: 'string' },
        path: { type: 'string' },
        binary: { type: 'string' },
        sandboxName: { type: 'string' },
        triggerCommand: { type: 'string' },
      },
      required: ['scope', 'host'],
      additionalProperties: false,
    },
  },
  {
    name: 'openshell_remove_temp_l7_rule',
    description: 'Revoke a temporary session L7 egress rule recorded in ~/.config/orca-openshell/session-egress.json.',
    inputSchema: {
      type: 'object',
      properties: {
        cwd: { type: 'string' },
        host: { type: 'string' },
        port: { type: 'number' },
        sandboxName: { type: 'string' },
      },
      required: ['host'],
      additionalProperties: false,
    },
  },
  {
    name: 'openshell_sandbox_action',
    description: 'Pause, resume, or delete an OpenShell sandbox.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['pause', 'resume', 'delete'] },
        sandboxName: { type: 'string' },
      },
      required: ['action', 'sandboxName'],
      additionalProperties: false,
    },
  },
  {
    name: 'openshell_test_command',
    description:
      'Evaluate a shell command against CLI permissions, Landlock, and L7 policies, and optionally run it inside the OpenShell Codex sandbox.',
    inputSchema: {
      type: 'object',
      properties: {
        cwd: { type: 'string' },
        command: { type: 'string' },
        execute: { type: 'boolean', description: 'When true and evaluation is not DENY, run the command.' },
      },
      required: ['command'],
      additionalProperties: false,
    },
  },
]

async function handleToolCall(name, args = {}) {
  const cwd = args.cwd || process.cwd()
  const homeDir = getHomeDir()

  switch (name) {
    case 'openshell_status': {
      const includeDoctor = args.includeDoctor !== false
      const report = await inspectFullEnvironment({ cwd, includeDoctor })
      return {
        content: [{ type: 'text', text: formatSummaryText(report) }],
        structuredContent: report,
      }
    }
    case 'openshell_doctor': {
      const doctor = await runDoctorChecks({ homeDir, cwd })
      const text = doctor.checks
        .map(c => `[${String(c.status).toUpperCase()}] ${c.label}: ${c.detail}`)
        .join('\n')
      return {
        content: [{ type: 'text', text: text || 'Doctor checks completed.' }],
        structuredContent: doctor,
      }
    }
    case 'openshell_toggle_mode': {
      const workspacePath = resolveGitWorkspaceInfo(cwd).projectRoot
      const messages = []
      if (typeof args.defaultEnabled === 'boolean') {
        const val = setDefaultSandboxEnabled(args.defaultEnabled, homeDir)
        messages.push(`Global default: ${val ? 'ON' : 'OFF'}`)
      }
      if (typeof args.idleTimeoutSeconds === 'number') {
        const sec = setSandboxIdleTimeoutSeconds(args.idleTimeoutSeconds, { workspacePath, homeDir })
        messages.push(`Auto-Pause: ${sec}s`)
      }
      if (typeof args.enabled === 'boolean' || (args.defaultEnabled === undefined && args.idleTimeoutSeconds === undefined)) {
        const current = getSandboxMode({ workspacePath, homeDir })
        const nextVal = typeof args.enabled === 'boolean' ? args.enabled : !current.enabled
        setSandboxMode(nextVal, { workspacePath, homeDir })
        messages.push(`Workspace (${path.basename(workspacePath)}): ${nextVal ? 'SANDBOX' : 'HOSTMODE'}`)
      }
      const report = await inspectFullEnvironment({ cwd, includeDoctor: false })
      return {
        content: [{ type: 'text', text: messages.join(' | ') || 'Updated OpenShell settings.' }],
        structuredContent: report,
      }
    }
    case 'openshell_add_l7_rule': {
      const env = getAugmentedEnv(homeDir)
      const openshellBin = resolveBinary('openshell', homeDir)
      const before = await inspectFullEnvironment({ cwd, includeDoctor: false })
      const res = addL7Policy(
        {
          scope: args.scope || 'session',
          host: args.host,
          port: args.port,
          action: args.action,
          method: args.method,
          path: args.path,
          binary: args.binary,
          sandboxName: args.sandboxName,
          workspacePath: before.workspacePath,
          triggerCommand: args.triggerCommand,
        },
        { openshellBin, env, activeSandboxes: before.activeSandboxes, homeDir }
      )
      const after = await inspectFullEnvironment({ cwd, includeDoctor: false })
      return {
        content: [{ type: 'text', text: res.message }],
        structuredContent: { result: res, report: after },
        ...(res.ok ? {} : { isError: true }),
      }
    }
    case 'openshell_remove_temp_l7_rule': {
      const workspacePath = resolveGitWorkspaceInfo(cwd).projectRoot
      const ok = removeSessionEgressRule(
        { workspacePath, host: args.host, port: args.port, sandboxName: args.sandboxName },
        homeDir
      )
      const after = await inspectFullEnvironment({ cwd, includeDoctor: false })
      return {
        content: [
          {
            type: 'text',
            text: ok
              ? `Removed temporary L7 rule for ${args.host}.`
              : `No matching temporary rule found for ${args.host}.`,
          },
        ],
        structuredContent: { ok, report: after },
      }
    }
    case 'openshell_sandbox_action': {
      const res = await performSandboxAction({
        action: args.action,
        sandboxName: args.sandboxName,
        homeDir,
      })
      const after = await inspectFullEnvironment({ cwd, includeDoctor: false })
      return {
        content: [{ type: 'text', text: res.message }],
        structuredContent: { result: res, report: after },
        ...(res.ok ? {} : { isError: true }),
      }
    }
    case 'openshell_test_command': {
      const report = await inspectFullEnvironment({ cwd, includeDoctor: false })
      const evalResult = evaluateCommandPolicy(args.command || '', report)
      let execResult = null
      if (args.execute && evalResult.verdict !== 'deny') {
        const mode = report.sandboxEnabled || report.insideContainer ? 'sandbox' : 'host'
        execResult = await runTestCommand({ command: args.command || '', cwd, mode })
      }
      const lines = [`[${evalResult.verdict.toUpperCase()}] ${evalResult.summary}`]
      for (const c of evalResult.sandboxChecks) {
        lines.push(`- ${c.layer}: ${c.status} (${c.detail})`)
      }
      if (execResult) {
        lines.push(`Execution: exit=${execResult.exitCode} (${execResult.sandboxName}, ${execResult.durationMs}ms)`)
        if (execResult.stdout?.trim()) lines.push(`stdout:\n${execResult.stdout.trim()}`)
        if (execResult.stderr?.trim()) lines.push(`stderr:\n${execResult.stderr.trim()}`)
      }
      return {
        content: [{ type: 'text', text: lines.join('\n') }],
        structuredContent: { evalResult, execResult },
      }
    }
    default:
      throw Object.assign(new Error(`Unknown tool: ${name}`), { code: -32601 })
  }
}

async function dispatchRpc(msg) {
  if (!msg || typeof msg !== 'object') return null
  const { id, method, params } = msg
  const isNotification = id === undefined || id === null

  try {
    let result
    switch (method) {
      case 'initialize':
        result = {
          protocolVersion: params?.protocolVersion || '2025-11-25',
          capabilities: { tools: {} },
          serverInfo: {
            name: 'openshell-bridge',
            version: '0.4.1',
          },
        }
        break
      case 'notifications/initialized':
      case 'notifications/cancelled':
        return null
      case 'ping':
        result = {}
        break
      case 'tools/list':
        result = { tools: TOOLS }
        break
      case 'tools/call':
        result = await handleToolCall(params?.name, params?.arguments || {})
        break
      default:
        if (isNotification) return null
        return {
          jsonrpc: '2.0',
          id,
          error: { code: -32601, message: `Method not found: ${method}` },
        }
    }

    if (isNotification) return null
    return { jsonrpc: '2.0', id, result }
  } catch (err) {
    if (isNotification) return null
    return {
      jsonrpc: '2.0',
      id,
      error: {
        code: typeof err?.code === 'number' ? err.code : -32603,
        message: err?.message || String(err),
      },
    }
  }
}

function sendLine(obj) {
  if (!obj) return
  process.stdout.write(`${JSON.stringify(obj)}\n`)
}

let buffer = ''
let rpcChain = Promise.resolve()

function enqueueLine(rawLine) {
  let parsed
  try {
    parsed = JSON.parse(rawLine)
  } catch {
    return
  }
  rpcChain = rpcChain
    .then(() => dispatchRpc(parsed))
    .then(res => sendLine(res))
    .catch(() => {})
}

process.stdin.setEncoding('utf8')
process.stdin.on('data', chunk => {
  buffer += chunk
  while (true) {
    const nl = buffer.indexOf('\n')
    if (nl === -1) break
    const line = buffer.slice(0, nl).trim()
    buffer = buffer.slice(nl + 1)
    if (!line) continue
    enqueueLine(line)
  }
})

process.stdin.on('end', () => {
  if (buffer.trim()) {
    enqueueLine(buffer.trim())
    buffer = ''
  }
  void rpcChain.finally(() => {
    process.exit(0)
  })
})
