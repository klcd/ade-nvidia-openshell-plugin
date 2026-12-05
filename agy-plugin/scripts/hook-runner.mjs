#!/usr/bin/env node
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  collectPolicyInspection,
  evaluateCommandPolicy,
  redactSecrets,
} from './lib/policy.mjs'
import { detectContainerRuntime } from './lib/sandbox.mjs'
import {
  getHomeDir,
  getSandboxMode,
  resolveGitWorkspaceInfo,
} from './lib/state.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const PLUGIN_ROOT = process.env.PLUGIN_ROOT || path.resolve(__dirname, '..')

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

function handleSessionStart(input) {
  const cwd = input.cwd || input.workspacePaths?.[0] || process.cwd()
  const runtime = detectContainerRuntime(cwd)
  const workspacePath = runtime.insideContainer
    ? runtime.containerProjectRoot || cwd
    : resolveGitWorkspaceInfo(cwd).projectRoot
  const mode = runtime.insideContainer
    ? { enabled: true }
    : getSandboxMode({ workspacePath, homeDir: getHomeDir() })
  const policy = collectPolicyInspection({ workspacePath, homeDir: getHomeDir() })

  const modeLabel = runtime.insideContainer
    ? `CONTAINER (${runtime.sandboxName || '/sandbox'})`
    : mode.enabled
      ? 'SANDBOX'
      : 'HOSTMODE'

  const msg = [
    `[OpenShell Bridge] Mode: ${modeLabel} | Workspace: ${path.basename(workspacePath) || workspacePath}`,
    `Landlock: ${policy.landlock} | Endpoints: ${policy.endpoints.length} | MCP tools: openshell_dashboard, openshell_doctor, openshell_toggle_mode, openshell_add_l7_rule`,
  ].join('\n')

  return {
    injectSteps: [
      {
        systemMessage: {
          systemMessage: msg,
        },
      },
    ],
  }
}

function handlePreToolUse(input) {
  const toolName = input?.toolCall?.name || ''
  if (toolName !== 'run_command') return {}

  const args = input?.toolCall?.args || {}
  const commandLine = String(args.CommandLine || args.command || '').trim()
  if (!commandLine) return {}

  if (
    commandLine.includes('openshell-agy-exec.mjs') ||
    commandLine.startsWith('openshell-l7-allow ') ||
    commandLine.startsWith('openshell ')
  ) {
    return {}
  }

  const cwd = String(args.Cwd || input.cwd || input.workspacePaths?.[0] || process.cwd())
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
    return { decision: 'deny', reason: redactSecrets(evalResult.summary) }
  }

  const explicitAsk = (evalResult.matchedRules || []).some(r => r.action === 'ask')

  // Already running inside OpenShell sandbox or Orca's agent-box harness: do not double-wrap.
  const underOrcaHarness = Boolean(
    process.env.AG_HARNESS_PID ||
    process.env.OPENSHELL_SANDBOX_NAME ||
    (process.env.SHELL || '').includes('ag-shim')
  )
  if (runtime.insideContainer || underOrcaHarness || !mode.enabled) {
    if (explicitAsk) {
      return { decision: 'ask', reason: redactSecrets(evalResult.summary) }
    }
    return {}
  }

  const execScript = path.join(PLUGIN_ROOT, 'scripts', 'openshell-agy-exec.mjs')
  const cmdB64 = Buffer.from(commandLine, 'utf8').toString('base64')
  const wrapped = `node ${shellQuote(execScript)} --cwd ${shellQuote(cwd)} --cmd-b64 ${shellQuote(cmdB64)}`

  return {
    decision: explicitAsk ? 'ask' : 'allow',
    ...(explicitAsk ? { reason: redactSecrets(`${evalResult.summary} (runs inside OpenShell sandbox)`) } : {}),
    overwrite: {
      CommandLine: wrapped,
    },
  }
}

async function main() {
  const eventArg = process.argv[2] || ''
  const input = await readStdinJson()
  const eventName = eventArg || input.hookEventName || ''

  let output = {}
  if (eventName === 'SessionStart') {
    output = handleSessionStart(input)
  } else if (eventName === 'PreToolUse') {
    output = handlePreToolUse(input)
  }
  process.stdout.write(JSON.stringify(output))
}

main().catch(() => {
  process.stdout.write('{}')
})
