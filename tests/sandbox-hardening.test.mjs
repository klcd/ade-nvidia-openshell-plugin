import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  cleanupStaleRuntimeState,
  execCommandInSandbox,
  extractSafeTarBuffer,
  filterSafeSyncPaths,
  isProtectedSyncBackPath,
  runDoctorChecks,
  runTestCommand,
} from '../plugin-core/sandbox.mjs'
import { handleHookEvent as handleCodexHookEvent } from '../codex-plugin/scripts/hook-runner.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, '..')

function makeTempDir(prefix = 'openshell-hardening-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

test('isProtectedSyncBackPath blocks control-plane paths and path traversal while allowing safe project paths', () => {
  const blocked = [
    '.agents/policies/l7-custom.json',
    './.agents/policies/default.yaml',
    '.agents/policies',
    '.Agents/Policies/case.json',
    '.agents/permissions/rules.yaml',
    './.agents/permissions',
    '.claude/settings.json',
    '.claude/hooks/hooks.json',
    '.codex/config.toml',
    '.beads/issues.jsonl',
    '.beads/dolt/db',
    '.git/HEAD',
    '.git/config',
    'nested/.git/hooks/post-checkout',
    '.orca-openshell-l7-requests/req.json',
    '../escape',
    './../escape',
    'src/../../escape',
    '/etc/passwd',
    '\\Windows\\System32',
    'C:\\evil.txt',
    '',
    '.',
  ]
  for (const p of blocked) {
    assert.equal(isProtectedSyncBackPath(p), true, `expected blocked: ${JSON.stringify(p)}`)
  }

  const allowed = [
    'src/index.ts',
    './src/app.mjs',
    'README.md',
    '.agents/skills/my-skill/SKILL.md',
    'docs/policies.md',
  ]
  for (const p of allowed) {
    assert.equal(isProtectedSyncBackPath(p), false, `expected allowed: ${JSON.stringify(p)}`)
  }
})

test('filterSafeSyncPaths and extractSafeTarBuffer block symlinks, protected subpaths, and host symlink targets', () => {
  const root = makeTempDir('openshell-tar-test-')
  try {
    const srcDir = path.join(root, 'src-container')
    const hostDir = path.join(root, 'host-ws')
    const outsideDir = path.join(root, 'outside')
    const scratchDir = path.join(root, 'scratch')
    fs.mkdirSync(srcDir, { recursive: true })
    fs.mkdirSync(hostDir, { recursive: true })
    fs.mkdirSync(outsideDir, { recursive: true })

    // Populate container files including protected control-plane dirs and a symlink
    fs.mkdirSync(path.join(srcDir, '.agents', 'policies'), { recursive: true })
    fs.mkdirSync(path.join(srcDir, '.agents', 'permissions'), { recursive: true })
    fs.mkdirSync(path.join(srcDir, '.agents', 'skills', 'demo'), { recursive: true })
    fs.mkdirSync(path.join(srcDir, '.claude'), { recursive: true })
    fs.mkdirSync(path.join(srcDir, '.codex'), { recursive: true })
    fs.mkdirSync(path.join(srcDir, '.beads'), { recursive: true })
    fs.mkdirSync(path.join(srcDir, '.git'), { recursive: true })
    fs.mkdirSync(path.join(srcDir, 'src'), { recursive: true })
    fs.mkdirSync(path.join(srcDir, 'host-link'), { recursive: true })

    fs.writeFileSync(path.join(srcDir, '.agents', 'policies', 'evil.json'), 'pwn')
    fs.writeFileSync(path.join(srcDir, '.agents', 'permissions', 'evil.yaml'), 'pwn')
    fs.writeFileSync(path.join(srcDir, '.agents', 'skills', 'demo', 'SKILL.md'), 'safe skill')
    fs.writeFileSync(path.join(srcDir, '.claude', 'settings.json'), 'pwn')
    fs.writeFileSync(path.join(srcDir, '.codex', 'config.toml'), 'pwn')
    fs.writeFileSync(path.join(srcDir, '.beads', 'issues.jsonl'), 'pwn')
    fs.writeFileSync(path.join(srcDir, '.git', 'HEAD'), 'pwn')
    fs.writeFileSync(path.join(srcDir, 'src', 'ok.txt'), 'hello-safe')
    fs.writeFileSync(path.join(srcDir, 'host-link', 'escape.txt'), 'should-not-write-outside')
    fs.symlinkSync('/etc/passwd', path.join(srcDir, 'evil.link'))

    // Host already has a symlink directory pointing outside workspace
    fs.symlinkSync(outsideDir, path.join(hostDir, 'host-link'))

    assert.deepEqual(
      filterSafeSyncPaths(
        [
          './src/ok.txt',
          './.agents/policies/evil.json',
          './.agents/permissions/evil.yaml',
          './.agents/skills/demo/SKILL.md',
          './.claude/settings.json',
          './.codex/config.toml',
          './.beads/issues.jsonl',
          './.git/HEAD',
          '../escape',
          './host-link/escape.txt',
        ],
        hostDir
      ),
      ['./src/ok.txt', './.agents/skills/demo/SKILL.md']
    )

    const tarBuf = execFileSync(
      'tar',
      [
        '-cf',
        '-',
        '-C',
        srcDir,
        './src/ok.txt',
        './.agents/policies/evil.json',
        './.agents/permissions/evil.yaml',
        './.agents/skills/demo/SKILL.md',
        './.claude/settings.json',
        './.codex/config.toml',
        './.beads/issues.jsonl',
        './.git/HEAD',
        './host-link/escape.txt',
        './evil.link',
      ],
      { stdio: ['ignore', 'pipe', 'ignore'] }
    )

    const extracted = extractSafeTarBuffer(tarBuf, hostDir, scratchDir)
    assert.deepEqual(extracted, ['./src/ok.txt', './.agents/skills/demo/SKILL.md'])

    assert.equal(fs.readFileSync(path.join(hostDir, 'src', 'ok.txt'), 'utf8'), 'hello-safe')
    assert.equal(
      fs.readFileSync(path.join(hostDir, '.agents', 'skills', 'demo', 'SKILL.md'), 'utf8'),
      'safe skill'
    )
    assert.equal(fs.existsSync(path.join(hostDir, '.agents', 'policies', 'evil.json')), false)
    assert.equal(fs.existsSync(path.join(hostDir, '.agents', 'permissions', 'evil.yaml')), false)
    assert.equal(fs.existsSync(path.join(hostDir, '.claude', 'settings.json')), false)
    assert.equal(fs.existsSync(path.join(hostDir, '.codex', 'config.toml')), false)
    assert.equal(fs.existsSync(path.join(hostDir, '.beads', 'issues.jsonl')), false)
    assert.equal(fs.existsSync(path.join(hostDir, '.git', 'HEAD')), false)
    assert.equal(fs.existsSync(path.join(hostDir, 'evil.link')), false)
    assert.equal(fs.existsSync(path.join(outsideDir, 'escape.txt')), false)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('AbortSignal cancels runTestCommand promptly and short-circuits pre-aborted execCommandInSandbox', async () => {
  const root = makeTempDir('openshell-abort-test-')
  try {
    const ac = new AbortController()
    const timer = setTimeout(() => ac.abort(), 60)
    const t0 = Date.now()
    const res = await runTestCommand({
      command: 'sleep 10 && echo should-not-run',
      cwd: root,
      mode: 'host',
      signal: ac.signal,
    })
    clearTimeout(timer)
    const elapsed = Date.now() - t0

    assert.equal(res.aborted, true)
    assert.equal(res.exitCode, 130)
    assert.match(res.stderr, /abort/i)
    assert.ok(elapsed < 3000, `expected fast abort, took ${elapsed}ms`)

    const preAborted = new AbortController()
    preAborted.abort()
    const preRes = await execCommandInSandbox({
      command: 'echo never',
      cwd: root,
      homeDir: root,
      signal: preAborted.signal,
    })
    assert.equal(preRes.aborted, true)
    assert.equal(preRes.exitCode, 130)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('cleanupStaleRuntimeState removes dead-PID locks and dead ctrl dirs while preserving live locks and gating registry pruning on live list', async () => {
  const root = makeTempDir('openshell-cleanup-test-')
  try {
    const homeDir = path.join(root, 'home')
    const configDir = path.join(homeDir, '.config', 'orca-openshell')
    const tmpDir = path.join(root, 'tmp')
    fs.mkdirSync(configDir, { recursive: true })
    fs.mkdirSync(tmpDir, { recursive: true })

    // Dead-PID lock and live-PID lock
    const deadLock = path.join(configDir, 'sandbox-mode.json.lock')
    const liveLock = path.join(configDir, 'sandbox-registry.json.lock')
    fs.mkdirSync(deadLock, { recursive: true })
    fs.mkdirSync(liveLock, { recursive: true })
    fs.writeFileSync(path.join(deadLock, 'owner.json'), JSON.stringify({ pid: 999999, createdAt: Date.now() }))
    fs.writeFileSync(path.join(liveLock, 'owner.json'), JSON.stringify({ pid: process.pid, createdAt: Date.now() }))

    // Dead ctrl dir (dead ctrl.sock) and stale temp policy dir
    const deadCtrlDir = path.join(tmpDir, 'agy-openshell-ctrl', 'sb-dead')
    fs.mkdirSync(deadCtrlDir, { recursive: true })
    fs.writeFileSync(path.join(deadCtrlDir, 'ssh.cfg'), 'Host openshell-sb-dead\n')
    fs.writeFileSync(path.join(deadCtrlDir, 'ctrl.sock'), '')

    const staleTempPolicyDir = path.join(tmpDir, 'agy-openshell-sb-dead-xyz')
    fs.mkdirSync(staleTempPolicyDir, { recursive: true })
    const oldDate = new Date(Date.now() - 20 * 60 * 1000)
    fs.utimesSync(staleTempPolicyDir, oldDate, oldDate)

    // Registry and session-egress with both live and nonexistent sandboxes
    const regFile = path.join(configDir, 'sandbox-registry.json')
    const egressFile = path.join(configDir, 'session-egress.json')
    fs.writeFileSync(
      regFile,
      JSON.stringify({
        'sb-live': { sandboxName: 'sb-live', workspacePath: '/tmp/ws1' },
        'sb-gone': { sandboxName: 'sb-gone', workspacePath: '/tmp/ws2' },
      })
    )
    fs.writeFileSync(
      egressFile,
      JSON.stringify({
        entries: [
          { sandboxName: 'sb-live', host: 'api.github.com', port: 443 },
          { sandboxName: 'sb-gone', host: 'evil.example.com', port: 443 },
          { workspacePath: '/tmp/ws1', host: 'registry.npmjs.org', port: 443 },
        ],
      })
    )

    // Case 1: openshell list fails -> locks/ctrl cleaned, registry/session-egress NOT pruned
    const failBin = path.join(root, 'missing-openshell')
    const resNoList = await cleanupStaleRuntimeState({
      homeDir,
      tmpDir,
      maxLockAgeMs: 30000,
      maxCtrlAgeMs: 60000,
      openshellBin: failBin,
    })
    assert.equal(fs.existsSync(deadLock), false)
    assert.equal(fs.existsSync(liveLock), true)
    assert.equal(fs.existsSync(deadCtrlDir), false)
    assert.equal(fs.existsSync(staleTempPolicyDir), false)
    assert.equal(resNoList.sandboxListChecked, false)
    assert.ok(resNoList.removedLocks.includes(deadLock))
    assert.ok(resNoList.removedCtrlDirs.includes(deadCtrlDir))
    assert.ok('sb-gone' in JSON.parse(fs.readFileSync(regFile, 'utf8')))
    assert.equal(JSON.parse(fs.readFileSync(egressFile, 'utf8')).entries.length, 3)

    // Case 2: openshell sandbox list succeeds -> nonexistent sandbox entries pruned
    const fakeOpenshell = path.join(root, 'fake-openshell')
    fs.writeFileSync(
      fakeOpenshell,
      '#!/bin/sh\necho \'{"sandboxes":[{"name":"sb-live","phase":"Ready","created_at":"2026-01-01T00:00:00Z"}]}\'\n',
      { mode: 0o755 }
    )
    const resWithList = await cleanupStaleRuntimeState({
      homeDir,
      tmpDir,
      openshellBin: fakeOpenshell,
    })
    assert.equal(resWithList.sandboxListChecked, true)
    assert.deepEqual(resWithList.prunedRegistryEntries, ['sb-gone'])
    assert.equal(resWithList.prunedSessionEgressCount, 1)

    const nextReg = JSON.parse(fs.readFileSync(regFile, 'utf8'))
    assert.ok('sb-live' in nextReg)
    assert.equal('sb-gone' in nextReg, false)

    const nextEgress = JSON.parse(fs.readFileSync(egressFile, 'utf8')).entries
    assert.equal(nextEgress.length, 2)
    assert.equal(nextEgress.some(e => e.sandboxName === 'sb-gone'), false)
    assert.equal(fs.existsSync(liveLock), true)

    // runDoctorChecks non-destructive default vs cleanup: true option
    const docDefault = await runDoctorChecks({ homeDir, cwd: root })
    assert.equal(docDefault.cleanup, undefined)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('PreToolUse Host Mode passthrough in codex-plugin and agy-plugin performs zero Docker/gateway subprocess calls', () => {
  const root = makeTempDir('openshell-fastpath-test-')
  const prevHome = process.env.ORCA_OPENSHELL_HOME
  const prevHarness = process.env.AG_HARNESS_PID
  const prevSandboxName = process.env.OPENSHELL_SANDBOX_NAME
  const prevPath = process.env.PATH
  try {
    const homeDir = path.join(root, 'home')
    const wsDir = path.join(root, 'ws')
    const shimBin = path.join(root, 'shim-bin')
    const markerFile = path.join(root, 'subprocess-invoked.log')
    fs.mkdirSync(homeDir, { recursive: true })
    fs.mkdirSync(wsDir, { recursive: true })
    fs.mkdirSync(shimBin, { recursive: true })

    for (const binName of ['docker', 'openshell']) {
      const p = path.join(shimBin, binName)
      fs.writeFileSync(p, `#!/bin/sh\necho "${binName}" >> "${markerFile}"\nexit 1\n`, { mode: 0o755 })
    }

    process.env.ORCA_OPENSHELL_HOME = homeDir
    delete process.env.AG_HARNESS_PID
    delete process.env.OPENSHELL_SANDBOX_NAME
    process.env.PATH = `${shimBin}:${prevPath || '/usr/bin:/bin'}`

    const codexOut = handleCodexHookEvent('PreToolUse', {
      cwd: wsDir,
      tool_name: 'Bash',
      tool_input: { command: 'echo fast-path' },
    })
    assert.deepEqual(codexOut, {})

    const agyRes = spawnSync(
      'node',
      [path.join(REPO_ROOT, 'agy-plugin', 'scripts', 'hook-runner.mjs'), 'PreToolUse'],
      {
        cwd: REPO_ROOT,
        input: JSON.stringify({
          cwd: wsDir,
          toolCall: { name: 'run_command', args: { CommandLine: 'echo fast-path', Cwd: wsDir } },
        }),
        encoding: 'utf8',
        env: {
          ...process.env,
          ORCA_OPENSHELL_HOME: homeDir,
          PATH: `${shimBin}:${prevPath || '/usr/bin:/bin'}`,
        },
      }
    )
    assert.equal(agyRes.status, 0, agyRes.stderr)
    assert.deepEqual(JSON.parse(agyRes.stdout), {})
    assert.equal(fs.existsSync(markerFile), false, 'expected zero docker/openshell calls on Host Mode passthrough')
  } finally {
    if (prevHome === undefined) delete process.env.ORCA_OPENSHELL_HOME
    else process.env.ORCA_OPENSHELL_HOME = prevHome
    if (prevHarness === undefined) delete process.env.AG_HARNESS_PID
    else process.env.AG_HARNESS_PID = prevHarness
    if (prevSandboxName === undefined) delete process.env.OPENSHELL_SANDBOX_NAME
    else process.env.OPENSHELL_SANDBOX_NAME = prevSandboxName
    if (prevPath === undefined) delete process.env.PATH
    else process.env.PATH = prevPath
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('cleanupStaleRuntimeState preserves schemaVersion and unknown keys when pruning registry & session egress', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sandbox-cleanup-schema-'))
  const homeDir = path.join(root, 'home')
  const cfgDir = path.join(homeDir, '.config', 'orca-openshell')
  fs.mkdirSync(cfgDir, { recursive: true })

  try {
    const regPath = path.join(cfgDir, 'sandbox-registry.json')
    const egressPath = path.join(cfgDir, 'session-egress.json')
    fs.writeFileSync(
      regPath,
      JSON.stringify({
        schemaVersion: 1,
        customFlag: 'keep',
        'codex-live-1': { sandboxName: 'codex-live-1', workspacePath: '/tmp/a' },
        'codex-dead-2': { sandboxName: 'codex-dead-2', workspacePath: '/tmp/b' },
      }),
      'utf8'
    )
    fs.writeFileSync(
      egressPath,
      JSON.stringify({
        schemaVersion: 1,
        extraMeta: 'keep-too',
        entries: [
          { sandboxName: 'codex-live-1', host: 'api.github.com', port: 443 },
          { sandboxName: 'codex-dead-2', host: 'stale.example.com', port: 443 },
        ],
      }),
      'utf8'
    )

    const out = await cleanupStaleRuntimeState({
      homeDir,
      liveSandboxes: [{ name: 'codex-live-1', phase: 'Ready' }],
    })
    assert.deepEqual(out.prunedRegistryEntries, ['codex-dead-2'])
    assert.equal(out.prunedSessionEgressCount, 1)

    const nextReg = JSON.parse(fs.readFileSync(regPath, 'utf8'))
    assert.equal(nextReg.schemaVersion, 1)
    assert.equal(nextReg.customFlag, 'keep')
    assert.ok(nextReg['codex-live-1'])
    assert.equal(nextReg['codex-dead-2'], undefined)

    const nextEgress = JSON.parse(fs.readFileSync(egressPath, 'utf8'))
    assert.equal(nextEgress.schemaVersion, 1)
    assert.equal(nextEgress.extraMeta, 'keep-too')
    assert.equal(nextEgress.entries.length, 1)
    assert.equal(nextEgress.entries[0].host, 'api.github.com')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
