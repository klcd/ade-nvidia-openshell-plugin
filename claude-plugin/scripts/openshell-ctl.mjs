#!/usr/bin/env node
import {
  addL7Policy,
  evaluateCommandPolicy,
} from './lib/policy.mjs'
import {
  execBashInSandbox,
  getAugmentedEnv,
  inspectFullEnvironment,
  performSandboxAction,
  resolveBinary,
  runDoctorChecks,
  runTestCommand,
} from './lib/sandbox.mjs'
import {
  getHomeDir,
  removeSessionEgressRule,
  resolveGitWorkspaceInfo,
  setDefaultSandboxEnabled,
  setSandboxIdleTimeoutSeconds,
  setSandboxMode,
} from './lib/state.mjs'

async function readStdinText() {
  if (process.stdin.isTTY) return ''
  const chunks = []
  for await (const chunk of process.stdin) chunks.push(chunk)
  return Buffer.concat(chunks).toString('utf8')
}

function parseJsonArg(raw, fallback = {}) {
  if (!raw) return fallback
  try {
    return JSON.parse(raw)
  } catch {
    return fallback
  }
}

async function main() {
  const [, , cmd, arg1] = process.argv
  const stdinRaw = await readStdinText()
  const payload = parseJsonArg(arg1 || stdinRaw, {})
  const cwd = payload.cwd || process.cwd()
  const homeDir = getHomeDir()

  let out
  switch (cmd) {
    case 'mode-check': {
      const { detectContainerRuntime } = await import('./lib/sandbox.mjs')
      const { getSandboxMode } = await import('./lib/state.mjs')
      const rt = detectContainerRuntime(cwd)
      const ws = rt.insideContainer
        ? rt.containerProjectRoot || cwd
        : resolveGitWorkspaceInfo(cwd).projectRoot
      const mode = getSandboxMode({
        workspacePath: ws,
        fallbackDefault: Boolean(payload.defaultSandboxMode),
        homeDir,
      })
      out = {
        insideContainer: rt.insideContainer,
        sandboxName: rt.sandboxName,
        workspacePath: ws,
        sandboxEnabled: rt.insideContainer ? true : mode.enabled,
      }
      break
    }
    case 'inspect': {
      out = await inspectFullEnvironment({
        cwd,
        fallbackDefault: Boolean(payload.defaultSandboxMode),
        includeDoctor: Boolean(payload.includeDoctor),
      })
      break
    }
    case 'doctor': {
      out = await runDoctorChecks({ homeDir })
      break
    }
    case 'set-mode': {
      const workspacePath = payload.workspacePath || resolveGitWorkspaceInfo(cwd).projectRoot
      out = setSandboxMode(Boolean(payload.enabled), { workspacePath, homeDir })
      break
    }
    case 'set-default-mode': {
      out = { defaultEnabled: setDefaultSandboxEnabled(Boolean(payload.enabled), homeDir) }
      break
    }
    case 'set-idle': {
      const workspacePath = payload.workspacePath || resolveGitWorkspaceInfo(cwd).projectRoot
      out = {
        idleTimeoutSeconds: setSandboxIdleTimeoutSeconds(payload.seconds, { workspacePath, homeDir }),
      }
      break
    }
    case 'sandbox-action': {
      out = await performSandboxAction({
        action: payload.action,
        sandboxName: payload.sandboxName,
        homeDir,
      })
      break
    }
    case 'evaluate': {
      const report = await inspectFullEnvironment({ cwd, fallbackDefault: Boolean(payload.defaultSandboxMode) })
      out = evaluateCommandPolicy(payload.command || '', report)
      break
    }
    case 'test-run': {
      const report = await inspectFullEnvironment({ cwd, fallbackDefault: Boolean(payload.defaultSandboxMode) })
      const mode = report.sandboxEnabled || report.insideContainer ? 'sandbox' : 'host'
      const evalResult = evaluateCommandPolicy(payload.command || '', report)
      if (evalResult.verdict === 'deny') {
        out = { blockedByPolicy: true, evalResult, exitCode: 1, stdout: '', stderr: evalResult.summary }
      } else {
        const execResult = await runTestCommand({
          command: payload.command || '',
          cwd,
          mode,
          sandboxImage: payload.sandboxImage,
        })
        out = { ...execResult, evalResult }
      }
      break
    }
    case 'bash-exec': {
      out = await execBashInSandbox({
        command: payload.command || '',
        cwd,
        timeoutMs: Number(payload.timeoutMs || 120000),
        sandboxImage: payload.sandboxImage || 'openshell-claude:latest',
        homeDir,
      })
      break
    }
    case 'add-l7': {
      const env = getAugmentedEnv(homeDir)
      const openshellBin = resolveBinary('openshell', homeDir)
      const report = await inspectFullEnvironment({ cwd })
      out = addL7Policy(
        { ...payload, workspacePath: payload.workspacePath || report.workspacePath },
        { openshellBin, env, activeSandboxes: report.activeSandboxes, homeDir }
      )
      break
    }
    case 'remove-l7': {
      const workspacePath = payload.workspacePath || resolveGitWorkspaceInfo(cwd).projectRoot
      out = {
        ok: removeSessionEgressRule(
          { workspacePath, host: payload.host, port: payload.port, sandboxName: payload.sandboxName },
          homeDir
        ),
      }
      break
    }
    default:
      out = { ok: false, error: `Unknown command '${cmd || ''}'` }
      process.exitCode = 1
  }

  process.stdout.write(JSON.stringify(out))
}

main().catch(err => {
  process.stderr.write(err?.stack || err?.message || String(err))
  process.exit(1)
})
