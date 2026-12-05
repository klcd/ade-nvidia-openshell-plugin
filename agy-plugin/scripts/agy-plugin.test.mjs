import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  collectPolicyInspection,
  detectBlockedEgress,
  evaluateCommandPolicy,
  parseOpenShellPolicyFile,
  persistL7PolicyToJsonFile,
} from './lib/policy.mjs'
import {
  detectContainerRuntime,
  deterministicSandboxName,
  parseSandboxListJson,
} from './lib/sandbox.mjs'
import {
  getSandboxMode,
  recordSessionEgressRule,
  removeSessionEgressRule,
  setDefaultSandboxEnabled,
  setSandboxMode,
} from './lib/state.mjs'

const PLUGIN_ROOT = path.resolve(import.meta.dirname, '..')
const HOOK_RUNNER = path.join(PLUGIN_ROOT, 'scripts', 'hook-runner.mjs')
const MCP_SERVER = path.join(PLUGIN_ROOT, 'scripts', 'mcp-server.mjs')

function makeTmpHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'agy-openshell-test-'))
}

function runHook(eventName, payload, extraEnv = {}) {
  const res = spawnSync('node', [HOOK_RUNNER, eventName], {
    cwd: PLUGIN_ROOT,
    input: JSON.stringify(payload),
    encoding: 'utf8',
    env: {
      ...process.env,
      AG_HARNESS_PID: '',
      OPENSHELL_SANDBOX_NAME: '',
      SHELL: '/bin/zsh',
      PLUGIN_ROOT,
      ...extraEnv,
    },
  })
  assert.equal(res.status, 0, `hook exited non-zero: ${res.stderr}`)
  return JSON.parse(res.stdout)
}

function runMcpSession(requests, extraEnv = {}) {
  const input = `${requests.map(r => JSON.stringify(r)).join('\n')}\n`
  const res = spawnSync('node', [MCP_SERVER], {
    cwd: PLUGIN_ROOT,
    input,
    encoding: 'utf8',
    env: {
      ...process.env,
      PLUGIN_ROOT,
      ...extraEnv,
    },
  })
  assert.equal(res.status, 0, `MCP server exited non-zero: ${res.stderr}`)
  return res.stdout
    .trim()
    .split('\n')
    .filter(Boolean)
    .map(line => JSON.parse(line))
}

test('sandbox-mode state and policy evaluator enforce per-worktree isolation & L7 rules', () => {
  const home = makeTmpHome()
  try {
    const repo = path.join(home, 'workspace')
    fs.mkdirSync(path.join(repo, '.agents', 'policies'), { recursive: true })
    fs.mkdirSync(path.join(repo, '.agents', 'permissions'), { recursive: true })

    assert.equal(getSandboxMode({ workspacePath: repo, homeDir: home }).enabled, false)
    setSandboxMode(true, { workspacePath: repo, homeDir: home })
    assert.equal(getSandboxMode({ workspacePath: repo, homeDir: home }).enabled, true)

    setDefaultSandboxEnabled(true, home)
    assert.equal(getSandboxMode({ workspacePath: path.join(home, 'unconfigured'), homeDir: home }).enabled, true)

    fs.writeFileSync(
      path.join(repo, '.agents', 'permissions', 'rules.yaml'),
      'name: rules\nallow:\n  - Bash(git status:*)\ndeny:\n  - Bash(rm -rf /)\n'
    )
    const customL7 = path.join(repo, '.agents', 'policies', 'l7-custom.json')
    persistL7PolicyToJsonFile({
      targetFile: customL7,
      ruleName: 'github_l7',
      host: 'api.github.com',
      port: 443,
      action: 'allow',
      method: 'GET',
      urlPath: '/repos/**',
      effectiveBinaries: ['/usr/bin/curl'],
    })
    recordSessionEgressRule(
      { sandboxName: 'agy-workspace-123', workspacePath: repo, host: 'httpbin.org', port: 443, action: 'allow', method: 'GET', path: '/get' },
      home
    )

    const parsed = parseOpenShellPolicyFile(customL7)
    assert.equal(parsed.endpoints.length, 1)

    const inspection = collectPolicyInspection({
      workspacePath: repo,
      activeSandboxes: [{ name: 'agy-workspace-123', phase: 'Ready' }],
      homeDir: home,
    })
    assert.equal(inspection.endpoints.length, 2)

    const evalOk = evaluateCommandPolicy('git status', { ...inspection, projectName: 'workspace', sandboxEnabled: true, insideContainer: false })
    assert.equal(evalOk.verdict, 'allow')
    const evalDeny = evaluateCommandPolicy('rm -rf /', { ...inspection, projectName: 'workspace', sandboxEnabled: true, insideContainer: false })
    assert.equal(evalDeny.verdict, 'deny')

    const blocked = detectBlockedEgress(
      'curl -sS https://example.com/api',
      56,
      '',
      'X-OpenShell-Policy: deny {"binary":"/usr/bin/curl","rule_missing":{"host":"example.com","port":443,"method":"GET","path":"/api","binary":"/usr/bin/curl"}}'
    )
    assert.equal(blocked?.host, 'example.com')
    assert.equal(removeSessionEgressRule({ workspacePath: repo, host: 'httpbin.org', port: 443 }, home), true)
    assert.equal(detectContainerRuntime('/sandbox/repo').insideContainer, true)
    assert.ok(deterministicSandboxName(repo).startsWith('agy-'))
    assert.equal(parseSandboxListJson('{"sandboxes":[{"name":"agy-x","phase":"Ready"}]}')[0].agent, 'antigravity')
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('lifecycle hooks SessionStart & PreToolUse enforce permissions and sandbox rewrite cleanly', () => {
  const home = makeTmpHome()
  try {
    const repo = path.join(home, 'demo-repo')
    fs.mkdirSync(path.join(repo, '.agents', 'permissions'), { recursive: true })
    fs.writeFileSync(
      path.join(repo, '.agents', 'permissions', 'guard.yaml'),
      'name: guard\ndeny:\n  - Bash(rm -rf /)\nask:\n  - Bash(git push:*)\n'
    )
    setSandboxMode(true, { workspacePath: repo, homeDir: home })

    const sessionOut = runHook('SessionStart', { cwd: repo, workspacePaths: [repo] }, { ORCA_OPENSHELL_HOME: home })
    assert.match(sessionOut.injectSteps?.[0]?.systemMessage?.systemMessage || '', /Mode: SANDBOX/)

    // Deny rule
    const denied = runHook('PreToolUse', {
      hookEventName: 'PreToolUse',
      cwd: repo,
      toolCall: { id: 't1', name: 'run_command', args: { CommandLine: 'rm -rf /', Cwd: repo } },
    }, { ORCA_OPENSHELL_HOME: home })
    assert.equal(denied.decision, 'deny')

    // Explicit ask rule returns ask + sandbox rewrite
    const asked = runHook('PreToolUse', {
      hookEventName: 'PreToolUse',
      cwd: repo,
      toolCall: { id: 't1b', name: 'run_command', args: { CommandLine: 'git push origin main', Cwd: repo } },
    }, { ORCA_OPENSHELL_HOME: home })
    assert.equal(asked.decision, 'ask')
    assert.match(asked.overwrite?.CommandLine || '', /openshell-agy-exec\.mjs/)

    // Host Sandbox rewrite for unlisted command
    const rewritten = runHook('PreToolUse', {
      hookEventName: 'PreToolUse',
      cwd: repo,
      toolCall: { id: 't2', name: 'run_command', args: { CommandLine: 'ls -la', Cwd: repo } },
    }, { ORCA_OPENSHELL_HOME: home })
    assert.equal(rewritten.decision, 'allow')
    assert.match(rewritten.overwrite?.CommandLine || '', /openshell-agy-exec\.mjs/)

    // Do not double-wrap when already inside /sandbox container
    const insideOut = runHook('PreToolUse', {
      hookEventName: 'PreToolUse',
      cwd: '/sandbox/demo-repo',
      toolCall: { id: 't3', name: 'run_command', args: { CommandLine: 'ls -la', Cwd: '/sandbox/demo-repo' } },
    }, { ORCA_OPENSHELL_HOME: home })
    assert.deepEqual(insideOut, {})

    // Pass-through when Host Mode is off
    setSandboxMode(false, { workspacePath: repo, homeDir: home })
    const hostOut = runHook('PreToolUse', {
      hookEventName: 'PreToolUse',
      cwd: repo,
      toolCall: { id: 't4', name: 'run_command', args: { CommandLine: 'ls -la', Cwd: repo } },
    }, { ORCA_OPENSHELL_HOME: home })
    assert.deepEqual(hostOut, {})
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('MCP server exposes MCP App dashboard resource and handles tools/call mutations', () => {
  const home = makeTmpHome()
  try {
    const repo = path.join(home, 'mcp-repo')
    fs.mkdirSync(repo, { recursive: true })

    const responses = runMcpSession([
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } },
      { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
      { jsonrpc: '2.0', id: 3, method: 'resources/list', params: {} },
      { jsonrpc: '2.0', id: 4, method: 'resources/read', params: { uri: 'ui://openshell/dashboard.html' } },
      { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'openshell_toggle_mode', arguments: { cwd: repo, enabled: true } } },
      { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'openshell_add_l7_rule', arguments: { cwd: repo, scope: 'workspace', host: 'api.example.com', method: 'GET', path: '/v1/**' } } },
      { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'openshell_test_command', arguments: { cwd: repo, command: 'curl -sS https://api.example.com/v1/health', execute: false } } },
    ], { ORCA_OPENSHELL_HOME: home })

    assert.equal(responses.length, 7)
    const init = responses[0].result
    assert.equal(init.serverInfo.name, 'openshell-bridge')
    const dashTool = responses[1].result.tools.find(t => t.name === 'openshell_dashboard')
    assert.equal(dashTool._meta.ui.resourceUri, 'ui://openshell/dashboard.html')
    assert.equal(dashTool._meta['com.google.antigravity/ui'].entrypoints.length, 2)

    assert.equal(responses[2].result.resources[0].mimeType, 'text/html;profile=mcp-app')
    assert.match(responses[3].result.contents[0].text, /ui\/initialize/)

    assert.equal(responses[4].result.structuredContent.sandboxEnabled, true)
    assert.equal(responses[5].result.structuredContent.result.ok, true)
    assert.ok(fs.existsSync(path.join(repo, '.agents', 'policies', 'l7-custom.json')))
    assert.match(responses[6].result.content[0].text, /L7 Egress Proxy: pass/)
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})
