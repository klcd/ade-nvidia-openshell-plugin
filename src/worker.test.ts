// Runs the hook through a fake Orca worker API (test/fake-orca.ts) against a temporary state home.
import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import activate from './worker.ts'
import { mountFake } from '../test/fake-orca.ts'

function setup(settings: Record<string, string> = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-openshell-home-'))
  const wt = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-openshell-wt-'))
  process.env.ORCA_OPENSHELL_HOME = home
  const mount = () =>
    mountFake(activate, {
      'settings.get': settings,
      'workspace.list': [
        { id: 'ws1', path: wt, name: 'api-fix', branch: 'api-fix', hostId: 'local' },
        { id: 'ws2', path: '/remote/x', name: 'remote', hostId: 'ssh:box' }
      ]
    })
  return { home, wt, mount }
}

const launch = (workspaceId: string | null) => ({
  agent: 'claude',
  workspaceId,
  workspaceKind: 'worktree' as const,
  command: 'claude',
  env: {}
})

function queue(home: string, request: object) {
  fs.mkdirSync(path.join(home, 'requests'), { recursive: true })
  fs.writeFileSync(path.join(home, 'requests', 'api-fix.json'), JSON.stringify(request))
}

test('passes launches through untouched when nothing is queued', async () => {
  const { mount } = setup()
  const worker = mount()
  assert.deepEqual(await worker.fire('agent.launch.before', launch('ws1')), {
    kind: 'continue',
    event: launch('ws1')
  })
  assert.equal(worker.calls.filter((c) => c.method === 'workspace.list').length, 0)
})

test('a queued request rewrites the launch into a sandbox and is consumed', async () => {
  const { home, wt, mount } = setup({ image: 'img:1' })
  queue(home, { version: 1, worktree: 'api-fix', readWrite: ['src'], readOnly: [], allowGit: false })
  const worker = mount()
  const decision = await worker.fire('agent.launch.before', launch('ws1'))
  assert.equal(decision.kind, 'continue')
  const event = (decision as { event: { command: string; env: Record<string, string> } }).event
  assert.match(event.command, /^sh '.*\/launch\.sh'$/)
  const dir = event.env.ORCA_OPENSHELL_LAUNCH_DIR
  assert.ok(fs.existsSync(path.join(dir, 'request.json')))
  assert.match(fs.readFileSync(path.join(dir, 'policy.yaml'), 'utf8'), new RegExp(`"${wt}/src"`))
  assert.ok(fs.statSync(path.join(wt, 'src')).isDirectory(), 'writable folder is created for its mount')
  assert.deepEqual(fs.readdirSync(path.join(home, 'requests')), [], 'request applies to one launch only')
  // A second launch in the same worktree is not sandboxed in "requested" mode.
  assert.equal((await worker.fire('agent.launch.before', launch('ws1'))).kind, 'continue')
})

test('mode "all" sandboxes unrequested launches and refuses what it cannot confine', async () => {
  const { mount } = setup({ mode: 'all' })
  const worker = mount()
  const ok = await worker.fire('agent.launch.before', launch('ws1'))
  assert.match((ok as { event: { command: string } }).event.command, /launch\.sh/)
  assert.equal((await worker.fire('agent.launch.before', launch('ws2'))).kind, 'deny')
  assert.equal((await worker.fire('agent.launch.before', launch(null))).kind, 'deny')
})

test('an invalid request for the worktree refuses the launch', async () => {
  const { home, mount } = setup()
  queue(home, { version: 1, worktree: 'api-fix', readWrite: ['../../etc'] })
  const worker = mount()
  const decision = await worker.fire('agent.launch.before', launch('ws1'))
  assert.equal(decision.kind, 'deny')
})
