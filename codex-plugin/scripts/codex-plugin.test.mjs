import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { handleHookEvent } from './hook-runner.mjs'
import {
  collectPolicyInspection,
  evaluateCommandPolicy,
} from './lib/policy.mjs'
import {
  getSandboxMode,
  setDefaultSandboxEnabled,
  setSandboxIdleTimeoutSeconds,
  setSandboxMode,
} from './lib/state.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const PLUGIN_ROOT = path.resolve(__dirname, '..')
const REPO_ROOT = path.resolve(PLUGIN_ROOT, '..')

function makeTempFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-openshell-test-'))
  const homeDir = path.join(root, 'home')
  const workspaceDir = path.join(root, 'workspace')
  fs.mkdirSync(homeDir, { recursive: true })
  fs.mkdirSync(workspaceDir, { recursive: true })
  return { root, homeDir, workspaceDir }
}

function runMcpRpc(requests, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn('node', [path.join(PLUGIN_ROOT, 'scripts', 'mcp-server.mjs')], {
      env: { ...process.env, ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', chunk => {
      stdout += chunk.toString('utf8')
    })
    child.stderr.on('data', chunk => {
      stderr += chunk.toString('utf8')
    })
    child.on('error', reject)
    child.on('close', code => {
      const responses = stdout
        .split('\n')
        .map(line => line.trim())
        .filter(Boolean)
        .map(line => JSON.parse(line))
      resolve({ code, stdout, stderr, responses })
    })
    for (const req of requests) {
      child.stdin.write(`${JSON.stringify(req)}\n`)
    }
    child.stdin.end()
  })
}

test('manifests, marketplace, hooks config, and skills are valid and complete', () => {
  const rootManifest = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'plugin.json'), 'utf8'))
  const compatManifest = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, '.codex-plugin', 'plugin.json'), 'utf8'))
  const mcpManifest = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'mcp.json'), 'utf8'))
  const compatMcp = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, '.mcp.json'), 'utf8'))
  const hooksConfig = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'hooks', 'hooks.json'), 'utf8'))
  const marketplace = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, '.agents', 'plugins', 'marketplace.json'), 'utf8'))

  assert.equal(rootManifest.name, 'openshell-bridge')
  assert.equal(compatManifest.name, 'openshell-bridge')
  assert.ok(mcpManifest.mcpServers?.openshell)
  assert.ok(compatMcp.mcpServers?.openshell)
  assert.ok(hooksConfig.hooks?.SessionStart?.length)
  assert.ok(hooksConfig.hooks?.PreToolUse?.length)
  assert.ok(hooksConfig.hooks?.PostToolUse?.length)

  const entry = marketplace.plugins?.find(p => p.name === 'openshell-bridge')
  assert.ok(entry)
  assert.equal(entry.source?.path, './codex-plugin')

  for (const skill of ['openshell-status', 'openshell-egress', 'openshell-doctor']) {
    assert.ok(fs.existsSync(path.join(PLUGIN_ROOT, 'skills', skill, 'SKILL.md')))
  }
})

test('Hook events follow Codex JSON contract and handle sandbox toggling & L7 detection', () => {
  const { root, homeDir, workspaceDir } = makeTempFixture()
  const prevHome = process.env.ORCA_OPENSHELL_HOME
  const prevHarness = process.env.AG_HARNESS_PID
  const prevSandboxName = process.env.OPENSHELL_SANDBOX_NAME
  delete process.env.AG_HARNESS_PID
  delete process.env.OPENSHELL_SANDBOX_NAME
  process.env.ORCA_OPENSHELL_HOME = homeDir

  try {
    setSandboxMode(false, { workspacePath: workspaceDir, homeDir })
    const startHost = handleHookEvent('SessionStart', { cwd: workspaceDir, source: 'startup' })
    assert.equal(startHost.hookSpecificOutput.hookEventName, 'SessionStart')
    assert.match(startHost.hookSpecificOutput.additionalContext, /Mode: HOSTMODE/)

    // In Host Mode, safe Bash passes through without rewrite.
    const hostPass = handleHookEvent('PreToolUse', {
      cwd: workspaceDir,
      tool_name: 'Bash',
      tool_input: { command: 'echo hello' },
    })
    assert.deepEqual(hostPass, {})

    // In Sandbox Mode, Bash rewrites updatedInput.command and avoids unsupported fields.
    setSandboxMode(true, { workspacePath: workspaceDir, homeDir })
    const sbRewrite = handleHookEvent(
      'PreToolUse',
      {
        cwd: workspaceDir,
        tool_name: 'Bash',
        tool_input: { command: 'npm test' },
      },
      { pluginRoot: PLUGIN_ROOT }
    )
    assert.equal(sbRewrite.hookSpecificOutput.hookEventName, 'PreToolUse')
    assert.equal(sbRewrite.hookSpecificOutput.permissionDecision, 'allow')
    assert.match(sbRewrite.hookSpecificOutput.updatedInput.command, /openshell-codex-exec\.mjs/)
    assert.equal(sbRewrite.continue, undefined)
    assert.equal(sbRewrite.stopReason, undefined)

    // System path write is denied by Landlock check.
    const denyOut = handleHookEvent('PreToolUse', {
      cwd: workspaceDir,
      tool_name: 'Bash',
      tool_input: { command: 'rm -rf /etc/passwd' },
    })
    assert.equal(denyOut.hookSpecificOutput.permissionDecision, 'deny')

    // Explicit 'ask' CLI policy never emits unsupported permissionDecision: 'ask'.
    const permsDir = path.join(workspaceDir, '.agents', 'permissions')
    fs.mkdirSync(permsDir, { recursive: true })
    fs.writeFileSync(
      path.join(permsDir, 'git.yaml'),
      'name: ask_git_push\nask:\n  - "Bash(git push:*)"\n',
      'utf8'
    )
    const askOut = handleHookEvent(
      'PreToolUse',
      {
        cwd: workspaceDir,
        tool_name: 'Bash',
        tool_input: { command: 'git push origin main' },
      },
      { pluginRoot: PLUGIN_ROOT }
    )
    assert.notEqual(askOut.hookSpecificOutput?.permissionDecision, 'ask')
    assert.equal(askOut.hookSpecificOutput.permissionDecision, 'allow')
    assert.match(askOut.systemMessage, /ask_git_push|git push|confirmation/i)

    // CLI hook-runner invocation over stdin/stdout works end-to-end.
    const cliStdout = execFileSync('node', [path.join(PLUGIN_ROOT, 'scripts', 'hook-runner.mjs'), 'PostToolUse'], {
      input: JSON.stringify({
        cwd: workspaceDir,
        tool_name: 'Bash',
        tool_input: { command: 'curl https://api.stripe.com/v1/charges' },
        tool_response: 'HTTP/1.1 403 Forbidden\nX-OpenShell-Policy: deny\n{"binary":"/usr/bin/curl","rule_missing":{"host":"api.stripe.com","port":443,"method":"GET","path":"/v1/charges"}}',
      }),
      encoding: 'utf8',
      env: { ...process.env, ORCA_OPENSHELL_HOME: homeDir },
    })
    const postParsed = JSON.parse(cliStdout)
    assert.equal(postParsed.hookSpecificOutput.hookEventName, 'PostToolUse')
    assert.match(postParsed.hookSpecificOutput.additionalContext, /api\.stripe\.com:443/)
  } finally {
    if (prevHome === undefined) delete process.env.ORCA_OPENSHELL_HOME
    else process.env.ORCA_OPENSHELL_HOME = prevHome
    if (prevHarness !== undefined) process.env.AG_HARNESS_PID = prevHarness
    if (prevSandboxName !== undefined) process.env.OPENSHELL_SANDBOX_NAME = prevSandboxName
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('MCP stdio server handles initialize, status, mode toggles, L7 persistence, and command tests', async () => {
  const { root, homeDir, workspaceDir } = makeTempFixture()
  try {
    setDefaultSandboxEnabled(true, homeDir)
    setSandboxIdleTimeoutSeconds(600, { workspacePath: workspaceDir, homeDir })

    const res = await runMcpRpc(
      [
        { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } },
        { jsonrpc: '2.0', method: 'notifications/initialized' },
        { jsonrpc: '2.0', id: 2, method: 'tools/list' },
        { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'openshell_status', arguments: { cwd: workspaceDir, includeDoctor: false } } },
        { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'openshell_toggle_mode', arguments: { cwd: workspaceDir, enabled: false } } },
        { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'openshell_add_l7_rule', arguments: { cwd: workspaceDir, scope: 'workspace', host: 'api.github.com', port: 443, method: 'GET', path: '/repos/**' } } },
        { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'openshell_test_command', arguments: { cwd: workspaceDir, command: 'echo ok-from-codex-mcp', execute: true } } },
        { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'openshell_doctor', arguments: { cwd: workspaceDir } } },
      ],
      { ORCA_OPENSHELL_HOME: homeDir }
    )

    assert.equal(res.code, 0)
    const byId = new Map(res.responses.map(r => [r.id, r]))
    assert.equal(byId.get(1).result.serverInfo.name, 'openshell-bridge')

    const toolNames = byId.get(2).result.tools.map(t => t.name)
    assert.deepEqual(toolNames, [
      'openshell_status',
      'openshell_doctor',
      'openshell_toggle_mode',
      'openshell_add_l7_rule',
      'openshell_remove_temp_l7_rule',
      'openshell_sandbox_action',
      'openshell_test_command',
    ])

    const statusOut = byId.get(3).result.structuredContent
    assert.equal(statusOut.sandboxEnabled, true)
    assert.equal(statusOut.idleTimeoutSeconds, 600)

    const toggleOut = byId.get(4).result.structuredContent
    assert.equal(toggleOut.sandboxEnabled, false)
    assert.equal(getSandboxMode({ workspacePath: workspaceDir, homeDir }).enabled, false)

    const addRuleRes = byId.get(5).result
    assert.equal(addRuleRes.isError, undefined)
    assert.ok(fs.existsSync(path.join(workspaceDir, '.agents', 'policies', 'l7-custom.json')))
    const inspected = collectPolicyInspection({ workspacePath: workspaceDir, homeDir })
    assert.ok(inspected.endpoints.some(ep => ep.host === 'api.github.com'))

    const evalRes = evaluateCommandPolicy('curl https://api.github.com/repos/foo/bar', inspected)
    assert.ok(evalRes.sandboxChecks.some(c => c.layer === 'L7 Egress Proxy' && c.status === 'pass'))

    const testOut = byId.get(6).result.structuredContent
    assert.equal(testOut.execResult.exitCode, 0)
    assert.match(testOut.execResult.stdout, /ok-from-codex-mcp/)

    const doctorOut = byId.get(7).result.structuredContent
    assert.ok(Array.isArray(doctorOut.checks))
    assert.ok(doctorOut.checks.length >= 4)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
