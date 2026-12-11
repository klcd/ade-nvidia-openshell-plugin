import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import {
  type LaunchRequest,
  DEFAULT_SETTINGS,
  PolicyError,
  normalizeSettings,
  parseRequest,
  planSandbox,
  renderLaunch,
  renderPolicy,
  sandboxName,
  shellQuote
} from './policy.ts'

const req = (over: Partial<LaunchRequest> = {}): LaunchRequest => ({
  version: 1,
  worktree: 'w',
  readWrite: [],
  readOnly: [],
  allowGit: false,
  createdAt: '2026-12-11T00:00:00.000Z',
  ...over
})

test('no readWrite means the whole worktree is writable', () => {
  const plan = planSandbox('/repo/wt', req(), null)
  assert.deepEqual(plan.readWrite, ['/repo/wt'])
  assert.deepEqual(plan.readOnly, [])
  assert.deepEqual(plan.mounts, [{ type: 'bind', source: '/repo/wt', target: '/repo/wt', read_only: false }])
})

test('folder restriction: worktree read-only, listed folders read-write, mounted parent first', () => {
  const plan = planSandbox('/repo/wt', req({ readWrite: ['src/api', 'tests'], readOnly: ['/data'] }), {
    commonDir: '/repo/.git'
  })
  assert.deepEqual(plan.readWrite, ['/repo/wt/src/api', '/repo/wt/tests'])
  assert.deepEqual(plan.readOnly, ['/repo/wt', '/data'])
  assert.deepEqual(
    plan.mounts.map((m) => `${m.read_only ? 'ro' : 'rw'} ${m.target}`),
    ['ro /data', 'ro /repo/wt', 'rw /repo/wt/tests', 'rw /repo/wt/src/api']
  )
})

test('allowGit adds the common git dir read-write', () => {
  const plan = planSandbox('/repo/wt', req({ readWrite: ['src'], allowGit: true }), { commonDir: '/repo/.git' })
  assert.ok(plan.readWrite.includes('/repo/.git'))
  assert.ok(plan.mounts.some((m) => m.target === '/repo/.git' && !m.read_only))
})

test('nested writable folders collapse into one mount', () => {
  const plan = planSandbox('/repo/wt', req({ readWrite: ['src', 'src/api'] }), null)
  assert.deepEqual(
    plan.mounts.filter((m) => !m.read_only).map((m) => m.target),
    ['/repo/wt/src']
  )
})

test('refuses escapes and the filesystem root', () => {
  assert.throws(() => planSandbox('/repo/wt', req({ readWrite: ['../other'] }), null), PolicyError)
  assert.throws(() => planSandbox('/repo/wt', req({ readWrite: ['/'] }), null), PolicyError)
  assert.throws(() => planSandbox('relative/wt', req(), null), PolicyError)
})

test('policy YAML: generated filesystem section plus the base fragment', () => {
  const plan = planSandbox('/repo/wt', req({ readWrite: ['src'] }), null)
  const yaml = renderPolicy(plan, 'network_policies:\n  anthropic:\n    endpoints: []\n')
  assert.match(yaml, /^version: 1$/m)
  assert.match(yaml, /^ {2}include_workdir: false$/m)
  assert.match(yaml, /read_write:\n(?: {4}- ".*"\n)*? {4}- "\/repo\/wt\/src"/)
  assert.match(yaml, /compatibility: hard_requirement/)
  assert.match(yaml, /^network_policies:$/m)
})

test('base fragment may not redefine owned keys', () => {
  const plan = planSandbox('/repo/wt', req(), null)
  assert.throws(() => renderPolicy(plan, 'filesystem_policy:\n  read_write: [/]\n'), PolicyError)
  assert.throws(() => renderPolicy(plan, 'version: 1\n'), PolicyError)
})

test('launch script wraps the original command and forwards env by prefix', () => {
  const plan = planSandbox('/repo/w t', req(), null)
  const files = renderLaunch({
    launchDir: '/state/launches/1',
    sandboxName: 'orca-w-t-abc',
    worktree: "/repo/w t",
    command: "claude --append-system-prompt 'hi'",
    plan,
    settings: { ...DEFAULT_SETTINGS, providers: ['anthropic'], image: 'img:1' },
    image: 'img:1',
    baseFragment: ''
  })
  assert.equal(files['inner.sh'], `cd '/repo/w t' && exec claude --append-system-prompt 'hi'\n`)
  assert.match(files['launch.sh'], /^D='\/state\/launches\/1'$/m)
  assert.match(files['launch.sh'], /--policy "\$D\/policy.yaml"/)
  assert.match(files['launch.sh'], /--from 'img:1'/)
  assert.match(files['launch.sh'], /--provider 'anthropic'/)
  assert.match(files['launch.sh'], /grep -E '\^\(ORCA_\)\[A-Za-z0-9_\]\*='/)
  assert.deepEqual(JSON.parse(files['driver.json']), { docker: { mounts: plan.mounts } })
})

test('helpers', () => {
  assert.equal(shellQuote("it's"), `'it'\\''s'`)
  assert.equal(sandboxName('Feature/API Fix', 'abc123'), 'orca-feature-api-fix-abc123')
  assert.deepEqual(normalizeSettings({ mode: 'all', providers: 'a, b', driver: 'bogus' }), {
    ...DEFAULT_SETTINGS,
    mode: 'all',
    providers: ['a', 'b']
  })
  assert.equal(parseRequest({ version: 1, worktree: 'x' }).allowGit, true)
  assert.throws(() => parseRequest({ version: 2, worktree: 'x' }), PolicyError)
  assert.throws(() => parseRequest({ version: 1, worktree: 'x', readWrite: 'src' }), PolicyError)
})
