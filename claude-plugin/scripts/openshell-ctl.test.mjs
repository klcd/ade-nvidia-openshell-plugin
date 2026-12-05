import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  collectPolicyInspection,
  detectBlockedEgress,
  evaluateCommandPolicy,
  mergePolicyFiles,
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
  setSandboxIdleTimeoutSeconds,
  setSandboxMode,
} from './lib/state.mjs'

function makeTmpHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'cc-openshell-test-'))
}

test('sandbox-mode state tracks per-worktree toggle, defaultEnabled, and idle timeout', () => {
  const home = makeTmpHome()
  try {
    const repo = path.join(home, 'projects', 'app')
    const sub = path.join(repo, 'packages', 'web')
    fs.mkdirSync(sub, { recursive: true })

    assert.equal(getSandboxMode({ workspacePath: repo, homeDir: home }).enabled, false)

    setSandboxMode(true, { workspacePath: repo, homeDir: home })
    assert.equal(getSandboxMode({ workspacePath: repo, homeDir: home }).enabled, true)
    const subMode = getSandboxMode({ workspacePath: sub, homeDir: home })
    assert.equal(subMode.enabled, true)
    assert.equal(subMode.inheritedFrom, repo)

    setDefaultSandboxEnabled(true, home)
    assert.equal(getSandboxMode({ workspacePath: path.join(home, 'other'), homeDir: home }).enabled, true)

    const sec = setSandboxIdleTimeoutSeconds(600, { workspacePath: repo, homeDir: home })
    assert.equal(sec, 600)
    assert.equal(getSandboxMode({ workspacePath: repo, homeDir: home }).idleTimeoutSeconds, 600)
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('policy parser, L7 persistence, command evaluation, and blocked egress detection work together', () => {
  const home = makeTmpHome()
  try {
    const repo = path.join(home, 'repo')
    fs.mkdirSync(path.join(repo, '.agents', 'policies'), { recursive: true })
    fs.mkdirSync(path.join(repo, '.agents', 'permissions'), { recursive: true })

    fs.writeFileSync(
      path.join(repo, '.agents', 'permissions', 'safe.yaml'),
      'name: safe\nallow:\n  - Bash(git status:*)\ndeny:\n  - Bash(rm -rf /)\n'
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
      triggerCommand: 'curl -sS https://api.github.com/repos/a/b',
    })

    recordSessionEgressRule(
      {
        sandboxName: 'claude-repo-abc123',
        workspacePath: repo,
        host: 'httpbin.org',
        port: 443,
        action: 'allow',
        method: 'GET',
        path: '/get',
        binary: '*',
      },
      home
    )

    const parsed = parseOpenShellPolicyFile(customL7)
    assert.equal(parsed.endpoints.length, 1)
    assert.equal(parsed.endpoints[0].host, 'api.github.com')

    const report = {
      projectName: 'repo',
      sandboxEnabled: true,
      insideContainer: false,
      ...collectPolicyInspection({
        workspacePath: repo,
        activeSandboxes: [{ name: 'claude-repo-abc123', phase: 'Ready' }],
        homeDir: home,
      }),
    }
    assert.equal(report.endpoints.length, 2)

    const allowedEval = evaluateCommandPolicy('git status -sb', report)
    assert.equal(allowedEval.verdict, 'allow')

    const deniedEval = evaluateCommandPolicy('rm -rf /', report)
    assert.equal(deniedEval.verdict, 'deny')

    const merged = mergePolicyFiles(report.policyFiles, [])
    assert.ok(merged.network_policies.github_l7)

    assert.equal(removeSessionEgressRule({ workspacePath: repo, host: 'httpbin.org', port: 443 }, home), true)

    const blocked = detectBlockedEgress(
      'curl -sS https://example.com/v1/data',
      56,
      '',
      'X-OpenShell-Policy: deny {"binary":"/usr/bin/curl","rule_missing":{"host":"example.com","port":443,"method":"GET","path":"/v1/data","binary":"/usr/bin/curl"}}'
    )
    assert.deepEqual(blocked, {
      host: 'example.com',
      port: 443,
      method: 'GET',
      path: '/v1/data',
      binary: '/usr/bin/curl',
      commandLine: 'curl -sS https://example.com/v1/data',
    })
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('sandbox helpers parse JSON, detect container runtime, and expose openshell-ctl mode-check/evaluate', () => {
  const home = makeTmpHome()
  try {
    assert.equal(detectContainerRuntime('/sandbox/my-app').insideContainer, true)
    assert.equal(detectContainerRuntime('/sandbox/my-app').containerProjectRoot, '/sandbox/my-app')
    assert.equal(detectContainerRuntime('/Users/dev/my-app').insideContainer, false)

    const list = parseSandboxListJson(
      JSON.stringify({ sandboxes: [{ name: 'claude-demo-123456', phase: 'Ready', created_at: 'now' }] })
    )
    assert.equal(list.length, 1)
    assert.equal(list[0].agent, 'claude')
    assert.ok(deterministicSandboxName('/tmp/demo').startsWith('claude-demo-'))

    const ctlPath = path.resolve('claude-plugin/scripts/openshell-ctl.mjs')
    const res = JSON.parse(
      execFileSync(
        'node',
        [ctlPath, 'mode-check', JSON.stringify({ cwd: process.cwd(), defaultSandboxMode: false })],
        { encoding: 'utf8', env: { ...process.env, ORCA_OPENSHELL_HOME: home } }
      )
    )
    assert.equal(res.insideContainer, false)
    assert.equal(res.sandboxEnabled, false)
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})
