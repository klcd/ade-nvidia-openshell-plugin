// Generated from plugin-core/ by scripts/build-plugins.ts — do not edit directly
import fs from 'node:fs'
import path from 'node:path'
import { AGENT_CONFIG, normalizeAgentConfig } from './agent-config.mjs'
import { createPolicy } from './policy.mjs'
import { createSandbox } from './sandbox.mjs'
import { createState } from './state.mjs'

const DASHBOARD_URI = 'ui://openshell/dashboard.html'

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

export function createMcpTools(rawConfig = AGENT_CONFIG) {
  const config = normalizeAgentConfig(rawConfig)
  const mcp = config.mcp
  const tools = []

  if (mcp.statusToolName === 'openshell_dashboard') {
    tools.push({
      name: 'openshell_dashboard',
      description: mcp.statusToolDescription,
      inputSchema: {
        type: 'object',
        properties: {
          cwd: { type: 'string', description: 'Optional workspace path (defaults to current working directory).' },
        },
        additionalProperties: false,
      },
      _meta: {
        ui: { resourceUri: DASHBOARD_URI },
        'com.google.antigravity/ui': {
          entrypoints: [
            { type: 'aux_pane', title: 'OpenShell' },
            { type: 'global', title: 'OpenShell' },
          ],
        },
      },
    })
  } else {
    tools.push({
      name: mcp.statusToolName || 'openshell_status',
      description: mcp.statusToolDescription,
      inputSchema: {
        type: 'object',
        properties: {
          cwd: { type: 'string', description: 'Optional workspace path (defaults to current working directory).' },
          includeDoctor: { type: 'boolean', description: 'Include Docker/gateway/wrapper doctor checks (default true).' },
        },
        additionalProperties: false,
      },
    })
  }

  if (mcp.includeInspectTool) {
    tools.push({
      name: 'openshell_inspect',
      description: 'Inspect OpenShell sandbox mode, active sandboxes, Landlock paths, L7 egress rules, and Docker images for a workspace.',
      inputSchema: {
        type: 'object',
        properties: {
          cwd: { type: 'string' },
          includeDoctor: { type: 'boolean' },
        },
        additionalProperties: false,
      },
    })
  }

  tools.push(
    {
      name: 'openshell_doctor',
      description: mcp.doctorDescription,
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
      description: 'Toggle or update per-worktree Sandbox Mode vs Host Mode, global default sandbox mode, or Auto-Pause idle timeout in ~/.config/orca-openshell/sandbox-mode.json.',
      inputSchema: {
        type: 'object',
        properties: {
          cwd: { type: 'string' },
          enabled: { type: 'boolean', description: mcp.toggleEnabledDescription },
          defaultEnabled: { type: 'boolean', description: mcp.toggleDefaultDescription },
          idleTimeoutSeconds: { type: 'number', description: mcp.toggleIdleDescription },
        },
        additionalProperties: false,
      },
    },
    {
      name: 'openshell_add_l7_rule',
      description: mcp.addL7Description,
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
      description: 'Remove a temporary session L7 egress rule for a host/port in the workspace.',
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
      description: 'Manage a workspace OpenShell sandbox (pause, resume, or delete).',
      inputSchema: {
        type: 'object',
        properties: {
          cwd: { type: 'string' },
          action: { type: 'string', enum: ['pause', 'resume', 'delete'] },
          sandboxName: { type: 'string' },
        },
        required: ['action', 'sandboxName'],
        additionalProperties: false,
      },
    },
    {
      name: 'openshell_test_command',
      description: 'Evaluate a shell command against CLI permissions, Landlock, and L7 policies, and optionally run it inside the OpenShell sandbox.',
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
    }
  )

  return tools
}

/** Create parameterized MCP JSON-RPC server handlers and stdio runner. */
export function createMcpServer(rawConfig = AGENT_CONFIG, options = {}) {
  const config = normalizeAgentConfig(rawConfig)
  const state = createState(config)
  const policy = createPolicy(config)
  const sandbox = createSandbox(config)
  const tools = createMcpTools(config)
  const pluginRoot = options.pluginRoot || process.env.PLUGIN_ROOT || process.cwd()
  const dashboardHtmlPath = path.join(pluginRoot, 'ui', 'dashboard.html')

  async function handleToolCall(name, args = {}) {
    const cwd = args.cwd || process.cwd()
    const homeDir = state.getHomeDir()

    switch (name) {
      case 'openshell_dashboard':
      case 'openshell_inspect':
      case 'openshell_status': {
        const includeDoctor = name === 'openshell_dashboard' ? true : args.includeDoctor !== false
        const report = await sandbox.inspectFullEnvironment({ cwd, includeDoctor })
        return {
          content: [{ type: 'text', text: formatSummaryText(report) }],
          structuredContent: report,
        }
      }
      case 'openshell_doctor': {
        const doctor = await sandbox.runDoctorChecks({ homeDir, cwd })
        const text = doctor.checks
          .map(c => `[${String(c.status).toUpperCase()}] ${c.label}: ${c.detail}`)
          .join('\n')
        return {
          content: [{ type: 'text', text: text || 'Doctor checks completed.' }],
          structuredContent: doctor,
        }
      }
      case 'openshell_toggle_mode': {
        const workspacePath = state.resolveGitWorkspaceInfo(cwd).projectRoot
        const messages = []
        if (typeof args.defaultEnabled === 'boolean') {
          const val = state.setDefaultSandboxEnabled(args.defaultEnabled, homeDir)
          messages.push(`Global default: ${val ? 'ON' : 'OFF'}`)
        }
        if (typeof args.idleTimeoutSeconds === 'number') {
          const sec = state.setSandboxIdleTimeoutSeconds(args.idleTimeoutSeconds, { workspacePath, homeDir })
          messages.push(`Auto-Pause: ${sec}s`)
        }
        if (typeof args.enabled === 'boolean' || (args.defaultEnabled === undefined && args.idleTimeoutSeconds === undefined)) {
          const current = state.getSandboxMode({ workspacePath, homeDir })
          const nextVal = typeof args.enabled === 'boolean' ? args.enabled : !current.enabled
          state.setSandboxMode(nextVal, { workspacePath, homeDir })
          messages.push(`Workspace (${path.basename(workspacePath)}): ${nextVal ? 'SANDBOX' : 'HOSTMODE'}`)
        }
        const report = await sandbox.inspectFullEnvironment({ cwd, includeDoctor: false })
        return {
          content: [{ type: 'text', text: messages.join(' | ') || 'Updated OpenShell settings.' }],
          structuredContent: report,
        }
      }
      case 'openshell_add_l7_rule': {
        const env = sandbox.getAugmentedEnv(homeDir)
        const openshellBin = sandbox.resolveBinary('openshell', homeDir)
        const before = await sandbox.inspectFullEnvironment({ cwd, includeDoctor: false })
        const res = policy.addL7Policy(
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
        const after = await sandbox.inspectFullEnvironment({ cwd, includeDoctor: false })
        return {
          content: [{ type: 'text', text: res.message }],
          structuredContent: { result: res, report: after },
          ...(res.ok ? {} : { isError: true }),
        }
      }
      case 'openshell_remove_temp_l7_rule': {
        const workspacePath = state.resolveGitWorkspaceInfo(cwd).projectRoot
        const ok = state.removeSessionEgressRule(
          { workspacePath, host: args.host, port: args.port, sandboxName: args.sandboxName },
          homeDir
        )
        const after = await sandbox.inspectFullEnvironment({ cwd, includeDoctor: false })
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
        const res = await sandbox.performSandboxAction({
          action: args.action,
          sandboxName: args.sandboxName,
          homeDir,
        })
        const after = await sandbox.inspectFullEnvironment({ cwd, includeDoctor: false })
        return {
          content: [{ type: 'text', text: res.message }],
          structuredContent: { result: res, report: after },
          ...(res.ok ? {} : { isError: true }),
        }
      }
      case 'openshell_test_command': {
        const report = await sandbox.inspectFullEnvironment({ cwd, includeDoctor: false })
        const evalResult = policy.evaluateCommandPolicy(args.command || '', report)
        let execResult = null
        if (args.execute && evalResult.verdict !== 'deny') {
          const mode = report.sandboxEnabled || report.insideContainer ? 'sandbox' : 'host'
          execResult = await sandbox.runTestCommand({ command: args.command || '', cwd, mode })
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
            capabilities: config.mcp.hasDashboardResource
              ? { tools: {}, resources: {} }
              : { tools: {} },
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
          result = { tools }
          break
        case 'tools/call':
          result = await handleToolCall(params?.name, params?.arguments || {})
          break
        case 'resources/list':
          if (!config.mcp.hasDashboardResource) {
            throw Object.assign(new Error(`Method not found: ${method}`), { code: -32601 })
          }
          result = {
            resources: [
              {
                uri: DASHBOARD_URI,
                name: 'OpenShell Bridge Dashboard',
                description: 'Interactive L7 egress, Landlock filesystem, readiness, and command tester view.',
                mimeType: 'text/html;profile=mcp-app',
                _meta: { ui: { prefersBorder: false } },
              },
            ],
          }
          break
        case 'resources/read': {
          if (!config.mcp.hasDashboardResource) {
            throw Object.assign(new Error(`Method not found: ${method}`), { code: -32601 })
          }
          if (params?.uri !== DASHBOARD_URI) {
            throw Object.assign(new Error(`Resource not found: ${params?.uri}`), { code: -32002 })
          }
          const html = fs.readFileSync(dashboardHtmlPath, 'utf8')
          result = {
            contents: [
              {
                uri: DASHBOARD_URI,
                mimeType: 'text/html;profile=mcp-app',
                text: html,
              },
            ],
          }
          break
        }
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

  function start() {
    let buffer = ''
    let rpcChain = Promise.resolve()

    function sendLine(obj) {
      if (!obj) return
      process.stdout.write(`${JSON.stringify(obj)}\n`)
    }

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
  }

  return { tools, handleToolCall, dispatchRpc, start }
}
