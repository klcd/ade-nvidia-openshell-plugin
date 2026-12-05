#!/usr/bin/env node
// Generated from plugin-core/ by scripts/build-plugins.ts — do not edit directly
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { AGENT_CONFIG, normalizeAgentConfig } from './lib/agent-config.mjs'
import { createPolicy } from './lib/policy.mjs'
import { createSandbox } from './lib/sandbox.mjs'
import { getHomeDir } from './lib/state.mjs'

export function parseArgs(argv) {
  let cwd = process.cwd()
  let cmd = ''
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--cwd' && argv[i + 1]) {
      cwd = argv[++i]
    } else if (arg === '--cmd-b64' && argv[i + 1]) {
      cmd = Buffer.from(argv[++i], 'base64').toString('utf8')
    } else if (arg === '--cmd' && argv[i + 1]) {
      cmd = argv[++i]
    }
  }
  return { cwd, cmd }
}

export function promptL7Approval(blocked, sandboxName) {
  const auto = process.env.ORCA_OPENSHELL_AUTO_APPROVE_SCOPE
  if (auto && ['session', 'workspace', 'global', 'deny'].includes(auto)) {
    return auto
  }
  if (process.platform !== 'darwin' || process.env.ORCA_OPENSHELL_DISABLE_POPUP === '1') {
    return 'non-gui-deny'
  }
  const optSession = '1. Allow temporarily (This session - tagged Temporary)'
  const optWorkspace = '2. Allow (Project: .agents/policies/l7-custom.json)'
  const optGlobal = '3. Allow globally (All projects)'
  const optDeny = '4. Keep blocked (Deny)'
  const promptText =
    `OpenShell blocked outbound network egress in sandbox ${sandboxName}:\\n\\n` +
    `  ${blocked.method} https://${blocked.host}:${blocked.port}${blocked.path}\\n\\n` +
    'Select how to handle this L7 rule:'
  const script = [
    `set opts to {${JSON.stringify(optSession)}, ${JSON.stringify(optWorkspace)}, ${JSON.stringify(optGlobal)}, ${JSON.stringify(optDeny)}}`,
    `set choice to choose from list opts with title "OpenShell L7 Network Policy" with prompt "${promptText}" default items {${JSON.stringify(optSession)}} OK button name "Apply Rule" cancel button name "Keep Blocked"`,
    'if choice is false then return "deny"',
    'return item 1 of choice',
  ].join('\n')
  try {
    const out = execFileSync('osascript', ['-e', script], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 60000,
    }).trim()
    if (out.startsWith('1.')) return 'session'
    if (out.startsWith('2.')) return 'workspace'
    if (out.startsWith('3.')) return 'global'
    return 'deny'
  } catch {
    return 'deny'
  }
}

export async function runEgressExec(rawConfig = AGENT_CONFIG, argv = process.argv.slice(2)) {
  const config = normalizeAgentConfig(rawConfig)
  const policy = createPolicy(config)
  const sandbox = createSandbox(config)
  const { cwd, cmd } = parseArgs(argv)
  if (!cmd.trim()) {
    process.stderr.write(`No command provided to ${config.execScriptName}.\n`)
    process.exit(1)
  }

  const homeDir = getHomeDir()
  const env = sandbox.getAugmentedEnv(homeDir)
  const openshellBin = sandbox.resolveBinary('openshell', homeDir)

  let res = await sandbox.execCommandInSandbox({ command: cmd, cwd, homeDir })
  let retries = 0

  while (res.blockedEgress && retries < 2) {
    const blocked = res.blockedEgress
    const target = `${blocked.method} https://${blocked.host}:${blocked.port}${blocked.path}`
    const choice = promptL7Approval(blocked, res.sandboxName)

    if (choice === 'non-gui-deny') {
      if (res.stdout) process.stdout.write(res.stdout)
      if (res.stderr) process.stderr.write(res.stderr)
      process.stderr.write(
        `\n[OpenShell L7 Blocked] ${target} in sandbox ${res.sandboxName}. Approve via MCP tool openshell_add_l7_rule (scope: "session" | "workspace" | "global") and retry.\n`
      )
      process.exit(res.exitCode !== 0 ? res.exitCode : 1)
    }

    if (choice === 'deny') {
      if (res.stdout) process.stdout.write(res.stdout)
      if (res.stderr) process.stderr.write(res.stderr)
      process.stderr.write(
        `\n[OpenShell Egress Denied by User] Target: ${target} (sandbox: ${res.sandboxName})\n`
      )
      process.exit(res.exitCode !== 0 ? res.exitCode : 1)
    }

    const addRes = policy.addL7Policy(
      {
        scope: choice,
        host: blocked.host,
        port: blocked.port,
        action: 'allow',
        method: blocked.method,
        path: blocked.path,
        binary: blocked.binary || '*',
        sandboxName: res.sandboxName,
        workspacePath: res.workspacePath,
        triggerCommand: cmd,
      },
      {
        openshellBin,
        env,
        activeSandboxes: [{ name: res.sandboxName, phase: 'Ready' }],
        homeDir,
      }
    )

    if (!addRes.ok) {
      if (res.stdout) process.stdout.write(res.stdout)
      if (res.stderr) process.stderr.write(res.stderr)
      process.stderr.write(`\n[OpenShell L7 Policy Error] ${addRes.message}\n`)
      process.exit(res.exitCode !== 0 ? res.exitCode : 1)
    }

    res = await sandbox.execCommandInSandbox({ command: cmd, cwd, homeDir })
    retries++
  }

  if (res.stdout) process.stdout.write(res.stdout)
  if (res.stderr) process.stderr.write(res.stderr)
  process.exit(res.exitCode ?? 0)
}

function isExecutedDirectly() {
  if (!process.argv[1]) return false
  const selfPath = fileURLToPath(import.meta.url)
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(selfPath)
  } catch {
    return path.resolve(process.argv[1]) === selfPath
  }
}

if (isExecutedDirectly()) {
  runEgressExec(AGENT_CONFIG).catch(err => {
    process.stderr.write(`${err?.message || String(err)}\n`)
    process.exit(1)
  })
}
