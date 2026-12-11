// Filesystem state shared by the Orca worker (hook) and the `orca-openshell` CLI.
//
//   <home>/requests/<slug>.json   policies queued by a coordinator, one per worktree, consumed by
//                                 the next agent launch in that worktree
//   <home>/launches/<id>/         one directory per sandboxed launch: request.json, policy.yaml,
//                                 driver.json, inner.sh, launch.sh (kept for auditing)
//
// <home> is $ORCA_OPENSHELL_HOME, else $XDG_CONFIG_HOME/orca-openshell, else ~/.config/orca-openshell.

import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { type GitDirs, type LaunchFiles, type LaunchRequest, parseRequest } from './policy.ts'

export function stateHome(env: NodeJS.ProcessEnv = process.env): string {
  if (env.ORCA_OPENSHELL_HOME) return path.resolve(env.ORCA_OPENSHELL_HOME)
  const config = env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config')
  return path.join(config, 'orca-openshell')
}

const requestsDir = (home: string) => path.join(home, 'requests')
const launchesDir = (home: string) => path.join(home, 'launches')

export function requestFileName(worktree: string): string {
  const slug = worktree
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/^[._]+/, '')
    .slice(0, 120)
  return `${slug || 'worktree'}.json`
}

export function writeRequest(home: string, request: LaunchRequest): string {
  const dir = requestsDir(home)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const file = path.join(dir, requestFileName(request.worktree))
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, `${JSON.stringify(request, null, 2)}\n`, { mode: 0o600 })
  fs.renameSync(tmp, file)
  return file
}

export interface StoredRequest {
  file: string
  request: LaunchRequest | null
  error?: string
}

export function listRequests(home: string): StoredRequest[] {
  let names: string[]
  try {
    names = fs.readdirSync(requestsDir(home))
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw e
  }
  return names
    .filter((n) => n.endsWith('.json'))
    .sort()
    .map((n) => {
      const file = path.join(requestsDir(home), n)
      try {
        return { file, request: parseRequest(JSON.parse(fs.readFileSync(file, 'utf8'))) }
      } catch (e) {
        return { file, request: null, error: (e as Error).message }
      }
    })
}

/** Identifiers Orca may use for a workspace; a request matches if its `worktree` equals any. */
export interface WorkspaceIdentity {
  path: string
  names: string[]
}

export function matchRequest(requests: StoredRequest[], ws: WorkspaceIdentity): StoredRequest | undefined {
  const wsPath = path.resolve(ws.path)
  return requests.find(({ request, file }) => {
    const key = request?.worktree ?? path.basename(file, '.json')
    if (path.isAbsolute(key)) return path.resolve(key) === wsPath
    return ws.names.includes(key) || path.basename(wsPath) === key
  })
}

export function removeRequest(file: string): void {
  fs.rmSync(file, { force: true })
}

/** Moves a queued request into a new launch directory so it applies to exactly one launch. */
export function claimRequest(home: string, stored: StoredRequest, launchId: string): string {
  const dir = createLaunchDir(home, launchId)
  fs.renameSync(stored.file, path.join(dir, 'request.json'))
  return dir
}

export function createLaunchDir(home: string, launchId: string): string {
  const dir = path.join(launchesDir(home), launchId)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  return dir
}

export function writeLaunchFiles(dir: string, files: LaunchFiles): void {
  for (const [name, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, name), content, { mode: name.endsWith('.sh') ? 0o700 : 0o600 })
  }
}

/** Creates writable folders the request names inside the worktree, so their bind mounts exist. */
export function ensureDirs(paths: string[], within: string): void {
  for (const p of paths) {
    const rel = path.relative(within, p)
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) fs.mkdirSync(p, { recursive: true })
  }
}

/**
 * Finds the git directory a commit in this worktree writes to. A linked worktree's `.git` is a
 * file pointing into the main repository (`gitdir: <repo>/.git/worktrees/<name>`), whose
 * `commondir` names the shared `.git` holding objects and refs.
 */
export function resolveGitDirs(worktree: string): GitDirs | null {
  const dotGit = path.join(worktree, '.git')
  let stat: fs.Stats
  try {
    stat = fs.statSync(dotGit)
  } catch {
    return null
  }
  if (stat.isDirectory()) return { commonDir: dotGit }
  const match = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(dotGit, 'utf8'))
  if (!match) return null
  const gitDir = path.resolve(worktree, match[1].trim())
  try {
    const common = fs.readFileSync(path.join(gitDir, 'commondir'), 'utf8').trim()
    return { commonDir: path.resolve(gitDir, common) }
  } catch {
    return { commonDir: gitDir }
  }
}

export function readBaseFragment(file: string): string {
  if (!file) return ''
  return fs.readFileSync(file, 'utf8')
}
