// Orca asks this worker before it starts an agent CLI in a terminal (agent.launch.before), from any
// launcher: a new tab, workspace create, `orca agent launch`, automations, orchestration workers.
//
// When a policy is queued for the launch's worktree (`orca-openshell request ...`), or the mode
// setting is "all", the agent command is rewritten to `sh <launchDir>/launch.sh`, which starts it
// inside an OpenShell sandbox whose filesystem policy and bind mounts allow only the requested
// folders. The hook is registered with onError "deny": if it crashes or times out, the launch is
// refused instead of running unsandboxed.
//
// Not covered yet (see README "Roadmap"): agents Orca opens as chats instead of terminals, session
// restores (Orca does not hook them), and workspaces on SSH or remote Orca hosts.

import type { OrcaWorkerApi } from 'orca/worker'
import { randomBytes } from 'node:crypto'
import * as path from 'node:path'
import {
  type LaunchRequest,
  PolicyError,
  normalizeSettings,
  planSandbox,
  renderLaunch,
  sandboxName,
  shellQuote
} from './policy.ts'
import {
  type WorkspaceIdentity,
  claimRequest,
  createLaunchDir,
  ensureDirs,
  listRequests,
  matchRequest,
  readBaseFragment,
  resolveGitDirs,
  stateHome,
  writeLaunchFiles
} from './store.ts'

interface WorkspaceRow extends WorkspaceIdentity {
  id: string
  hostId: string | null
}

export default function activate(orca: OrcaWorkerApi): void {
  orca.hooks.on('agent.launch.before', async (event, next) => {
    const home = stateHome()
    const queued = listRequests(home)
    for (const bad of queued.filter((q) => !q.request)) orca.log(`ignoring unreadable request ${bad.file}: ${bad.error}`)

    const settings = normalizeSettings(await readSettings(orca))
    // Fast path: nothing queued and not sandboxing everything. No host calls, so a broken host
    // cannot turn into refused launches for people not using the plugin right now.
    if (settings.mode === 'requested' && queued.length === 0) return undefined
    if (!event.workspaceId) {
      if (settings.mode === 'all') return { deny: 'OpenShell sandbox: launch has no workspace to confine the agent to' }
      return undefined
    }

    const ws = await findWorkspace(orca, event.workspaceId)
    if (!ws) {
      if (settings.mode === 'all') return { deny: `OpenShell sandbox: workspace ${event.workspaceId} not found` }
      return undefined
    }

    const stored = matchRequest(queued, ws)
    if (!stored && settings.mode === 'requested') return undefined

    // From here on the launch must be sandboxed or refused.
    if (ws.hostId && ws.hostId !== 'local') {
      return { deny: `OpenShell sandbox: workspace is on ${ws.hostId}; only local workspaces are supported yet` }
    }
    if (stored && !stored.request) {
      return { deny: `OpenShell sandbox: queued request ${stored.file} is invalid: ${stored.error}` }
    }

    const launchId = `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomBytes(3).toString('hex')}`
    try {
      const request: LaunchRequest = stored?.request ?? {
        version: 1,
        worktree: ws.path,
        readWrite: [],
        readOnly: [],
        allowGit: true,
        createdAt: new Date().toISOString()
      }
      const plan = planSandbox(ws.path, request, resolveGitDirs(ws.path))
      const baseFragment = readBaseFragment(settings.basePolicyFile)
      const launchDir = stored ? claimRequest(home, stored, launchId) : createLaunchDir(home, launchId)
      ensureDirs(plan.readWrite, ws.path)
      const name = sandboxName(ws.names[0] ?? path.basename(ws.path), launchId.slice(-6))
      writeLaunchFiles(
        launchDir,
        renderLaunch({
          launchDir,
          sandboxName: name,
          worktree: ws.path,
          command: event.command,
          plan,
          settings,
          image: request.image ?? settings.image,
          baseFragment
        })
      )
      orca.log(
        `sandboxing ${event.agent} in ${ws.path} as ${name}: rw=${plan.readWrite.join(',')} ro=${plan.readOnly.join(',')}`
      )
      return next({
        ...event,
        command: `sh ${shellQuote(path.join(launchDir, 'launch.sh'))}`,
        env: { ...event.env, ORCA_OPENSHELL_SANDBOX: name, ORCA_OPENSHELL_LAUNCH_DIR: launchDir }
      })
    } catch (e) {
      const reason = e instanceof PolicyError ? e.message : `unexpected error: ${(e as Error).message}`
      orca.log(`refused launch in ${ws.path}: ${reason}`)
      return { deny: `OpenShell sandbox: ${reason}` }
    }
  })
}

async function readSettings(orca: OrcaWorkerApi): Promise<Record<string, unknown>> {
  const all = (await orca.host.call('settings.get', {})) as unknown
  if (!all || typeof all !== 'object') return {}
  const values = (all as { values?: unknown }).values
  return (values && typeof values === 'object' ? values : all) as Record<string, unknown>
}

/** Looks the workspace up defensively: only id and path are required from Orca's row shape. */
async function findWorkspace(orca: OrcaWorkerApi, workspaceId: string): Promise<WorkspaceRow | null> {
  const result = (await orca.host.call('workspace.list', {})) as unknown
  const rows = Array.isArray(result)
    ? result
    : ((result as { workspaces?: unknown[] } | null)?.workspaces ?? [])
  for (const raw of rows) {
    const row = raw as Record<string, unknown>
    if (row.id !== workspaceId || typeof row.path !== 'string') continue
    const names = ['name', 'displayName', 'branch']
      .map((k) => row[k])
      .filter((v): v is string => typeof v === 'string' && v.length > 0)
    return {
      id: workspaceId,
      path: row.path,
      names: [...names, path.basename(row.path)],
      hostId: typeof row.hostId === 'string' ? row.hostId : null
    }
  }
  return null
}
