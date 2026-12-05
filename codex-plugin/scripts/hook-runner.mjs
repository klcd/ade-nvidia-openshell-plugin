#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  collectPolicyInspection,
  detectBlockedEgress,
  evaluateCommandPolicy,
  redactSecrets,
} from './lib/policy.mjs'
import { detectContainerRuntime } from './lib/sandbox.mjs'
import {
  getHomeDir,
  getSandboxMode,
  resolveGitWorkspaceInfo,
} from './lib/state.mjs'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const PLUGIN_ROOT = process.env.PLUGIN_ROOT || process.env.CLAUDE_PLUGIN_ROOT || path.resolve(__dirname, '..')

async function readStdinJson() {
  if (process.stdin.isTTY) return {}
  const chunks = []
  for await (const chunk of process.stdin) chunks.push(chunk)
  const raw = Buffer.concat(chunks).toString('utf8').trim()
  if (!raw) return {}
  try {
    return JSON.parse(raw)
  } catch {
    return {}
  }
}

function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`
}

function extractToolResponseText(resp) {
  if (!resp) return ''
  if (typeof resp === 'string') return resp
  if (typeof resp === 'object') {
    const parts = [resp.stdout, resp.stderr, resp.output, resp.text]
      .filter(v => typeof v === 'string' && v.trim())
    if (parts.length > 0) return parts.join('\n')
    try {
      return JSON.stringify(resp)
    } catch {
      return ''
    }
  }
  return String(resp)
}

export function handleSessionStart(input = {}) {
  const cwd = String(input.cwd || process.cwd())
  const runtime = detectContainerRuntime(cwd)
  const workspacePath = runtime.insideContainer
    ? runtime.containerProjectRoot || cwd
    : resolveGitWorkspaceInfo(cwd).projectRoot
  const homeDir = getHomeDir()
  const mode = runtime.insideContainer
    ? { enabled: true }
    : getSandboxMode({ workspacePath, homeDir })
  const policy = collectPolicyInspection({ workspacePath, homeDir })

  const modeLabel = runtime.insideContainer
    ? `CONTAINER (${runtime.sandboxName || '/sandbox'})`
    : mode.enabled
      ? 'SANDBOX'
      : 'HOSTMODE'

  const msg = [
    `[OpenShell Bridge] Mode: ${modeLabel} | Workspace: ${path.basename(workspacePath) || workspacePath}`,
    `Landlock: ${policy.landlock} | Endpoints: ${policy.endpoints.length} | MCP tools: openshell_status, openshell_doctor, openshell_toggle_mode, openshell_add_l7_rule`,
  ].join('\n')

  return {
    hookSpecificOutput: {
      hookEventName: 'SessionStart',
      additionalContext: msg,
    },
  }
}

export function handlePreToolUse(input = {}, options = {}) {
  const toolName = String(input?.tool_name || '')
  if (toolName && toolName !== 'Bash') return {}

  const toolInput = input?.tool_input && typeof input.tool_input === 'object' ? input.tool_input : {}
  const commandLine = String(toolInput.command || '').trim()
  if (!commandLine) return {}

  if (
    commandLine.includes('openshell-codex-exec.mjs') ||
    commandLine.startsWith('openshell-l7-allow ') ||
    commandLine.startsWith('openshell ')
  ) {
    return {}
  }

  const cwd = String(input.cwd || process.cwd())
  const runtime = detectContainerRuntime(cwd)
  const workspacePath = runtime.insideContainer
    ? runtime.containerProjectRoot || cwd
    : resolveGitWorkspaceInfo(cwd).projectRoot
  const projectName = path.basename(workspacePath) || 'workspace'
  const homeDir = getHomeDir()
  const mode = runtime.insideContainer ? { enabled: true } : getSandboxMode({ workspacePath, homeDir })
  const policy = collectPolicyInspection({ workspacePath, homeDir })

  const evalResult = evaluateCommandPolicy(commandLine, {
    ...policy,
    projectName,
    sandboxEnabled: mode.enabled,
    insideContainer: runtime.insideContainer,
  })

  if (evalResult.verdict === 'deny') {
    return {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: redactSecrets(evalResult.summary),
      },
    }
  }

  const explicitAsk = (evalResult.matchedRules || []).some(r => r.action === 'ask')
  const underOrcaHarness = Boolean(
    process.env.AG_HARNESS_PID ||
    process.env.OPENSHELL_SANDBOX_NAME ||
    (process.env.SHELL || '').includes('ag-shim')
  )

  if (runtime.insideContainer || underOrcaHarness || !mode.enabled) {
    if (explicitAsk) {
      return {
        systemMessage: redactSecrets(evalResult.summary),
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          additionalContext: redactSecrets(`${evalResult.summary} (Explicit confirmation rule matched.)`),
        },
      }
    }
    return {}
  }

  const pluginRoot = options.pluginRoot || PLUGIN_ROOT
  const execScript = path.join(pluginRoot, 'scripts', 'openshell-codex-exec.mjs')
  const cmdB64 = Buffer.from(commandLine, 'utf8').toString('base64')
  const wrapped = `node ${shellQuote(execScript)} --cwd ${shellQuote(cwd)} --cmd-b64 ${shellQuote(cmdB64)}`

  return {
    ...(explicitAsk ? { systemMessage: redactSecrets(`${evalResult.summary} (Runs inside OpenShell sandbox.)`) } : {}),
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'allow',
      updatedInput: {
        command: wrapped,
      },
    },
  }
}

export function handlePostToolUse(input = {}) {
  const toolName = String(input?.tool_name || '')
  if (toolName && toolName !== 'Bash') return {}

  const commandLine = String(input?.tool_input?.command || '').trim()
  const responseText = extractToolResponseText(input?.tool_response)
  if (!responseText) return {}

  const blocked = detectBlockedEgress(redactSecrets(commandLine), 1, responseText, '')
  if (!blocked) return {}

  const safeContext = redactSecrets(
    `[OpenShell L7 Blocked] ${blocked.method} https://${blocked.host}:${blocked.port}${blocked.path} was denied by OpenShell proxy (${blocked.binary || '*'}). Use openshell_add_l7_rule (scope: "session" | "workspace" | "global") after getting user approval, then retry.`
  )

  return {
    hookSpecificOutput: {
      hookEventName: 'PostToolUse',
      additionalContext: safeContext,
    },
  }
}

export function handleHookEvent(eventName, input = {}, options = {}) {
  if (eventName === 'SessionStart') return handleSessionStart(input)
  if (eventName === 'PreToolUse') return handlePreToolUse(input, options)
  if (eventName === 'PostToolUse') return handlePostToolUse(input)
  return {}
}

function isExecutedDirectly() {
  if (!process.argv[1]) return false
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(__filename)
  } catch {
    return path.resolve(process.argv[1]) === __filename
  }
}

async function main() {
  const eventArg = process.argv[2] || ''
  const input = await readStdinJson()
  const eventName = eventArg || input.hook_event_name || ''
  const output = handleHookEvent(eventName, input)
  if (output && Object.keys(output).length > 0) {
    process.stdout.write(JSON.stringify(output))
  }
}

if (isExecutedDirectly()) {
  main().catch(() => {})
}
