import { execFile, execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  inferSandboxAgent,
  type ActiveSandboxInfo,
  type CommandExecutionOutput,
  type L7PolicySuggestion,
  type PolicyInspectionReport,
  type SandboxContainerRuntimeInfo,
  type SandboxDoctorCheck,
  type SandboxDoctorReport,
  type SandboxImageItem,
  type SandboxImagesReport,
  type SandboxLocationInfo,
} from '../types.ts'
import { pruneSandboxRegistryEntry } from '../state/sandbox-mode.ts'
import { readSandboxRegistryMap } from '../state/sandbox-registry.ts'
import { pruneSandboxSessionEgress } from '../state/session-egress.ts'

let cachedSandboxes: ActiveSandboxInfo[] = []
let lastSandboxRefreshAt = 0
let sandboxRefreshInFlight: Promise<void> | null = null

export function getAugmentedPathDirs(homeDir = os.homedir()): string[] {
  const user = process.env.USER || path.basename(homeDir) || ''
  const currentDirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean)
  const fallbackDirs = [
    path.join(homeDir, '.local', 'bin'),
    path.join(homeDir, '.nix-profile', 'bin'),
    user ? `/etc/profiles/per-user/${user}/bin` : '',
    '/run/current-system/sw/bin',
    '/nix/var/nix/profiles/default/bin',
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin',
    '/bin',
  ].filter(Boolean)

  const seen = new Set<string>()
  const merged: string[] = []
  for (const dir of [...currentDirs, ...fallbackDirs]) {
    if (!seen.has(dir)) {
      seen.add(dir)
      merged.push(dir)
    }
  }
  return merged
}

export function getAugmentedEnv(homeDir = os.homedir()): NodeJS.ProcessEnv {
  return {
    ...process.env,
    PATH: getAugmentedPathDirs(homeDir).join(path.delimiter),
  }
}

export function resolveOpenShellBinary(homeDir = os.homedir()): string {
  if (process.env.ORCA_OPENSHELL_BIN && fs.existsSync(process.env.ORCA_OPENSHELL_BIN)) {
    return process.env.ORCA_OPENSHELL_BIN
  }
  for (const dir of getAugmentedPathDirs(homeDir)) {
    const candidate = path.join(dir, 'openshell')
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate
      }
    } catch {}
  }
  return 'openshell'
}

export function resolveDockerBinary(homeDir = os.homedir()): string {
  if (process.env.DOCKER_BIN && fs.existsSync(process.env.DOCKER_BIN)) {
    return process.env.DOCKER_BIN
  }
  for (const dir of getAugmentedPathDirs(homeDir)) {
    const candidate = path.join(dir, 'docker')
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate
      }
    } catch {}
  }
  return 'docker'
}

export const REQUIRED_SANDBOX_IMAGES: ReadonlyArray<{
  name: string
  role: string
}> = [
  { name: 'openshell-base:latest', role: 'Base sandbox container (NixOS rootfs & system tools)' },
  { name: 'openshell-antigravity:latest', role: 'Google Antigravity agent container (gRPC & CLI)' },
  { name: 'openshell-claude:latest', role: 'Claude Code agent container (Node & CLI)' },
  { name: 'openshell-codex:latest', role: 'OpenAI Codex agent container (Node & CLI)' },
]

let cachedSandboxImages: SandboxImagesReport = {
  dockerAvailable: true,
  allPresent: true,
  missingImages: [],
  images: REQUIRED_SANDBOX_IMAGES.map(req => {
    const [repo, tag = 'latest'] = req.name.split(':')
    return {
      name: req.name,
      repository: repo,
      tag,
      role: req.role,
      present: true,
    }
  }),
  checkedAt: new Date().toISOString(),
}
let lastSandboxImagesRefreshAt = 0
let sandboxImagesRefreshInFlight: Promise<SandboxImagesReport> | null = null

export function parseDockerImagesOutput(
  stdout: string
): Map<string, { size: string; createdAt: string }> {
  const map = new Map<string, { size: string; createdAt: string }>()
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const parts = trimmed.split('\t')
    const imgName = parts[0]?.trim()
    if (imgName) {
      map.set(imgName, {
        size: parts[1]?.trim() || '',
        createdAt: parts[2]?.trim() || '',
      })
    }
  }
  return map
}

export function inspectSandboxImagesSync(homeDir = os.homedir()): SandboxImagesReport {
  const dockerBin = resolveDockerBinary(homeDir)
  const env = getAugmentedEnv(homeDir)
  try {
    const dockerOut = execFileSync(
      dockerBin,
      ['images', '--format', '{{.Repository}}:{{.Tag}}\t{{.Size}}\t{{.CreatedAt}}'],
      {
        encoding: 'utf8',
        timeout: 4000,
        stdio: ['ignore', 'pipe', 'pipe'],
        env,
      }
    )
    const existing = parseDockerImagesOutput(dockerOut)
    const items: SandboxImageItem[] = REQUIRED_SANDBOX_IMAGES.map(req => {
      const [repo, tag = 'latest'] = req.name.split(':')
      const info = existing.get(req.name)
      return {
        name: req.name,
        repository: repo,
        tag,
        role: req.role,
        present: Boolean(info),
        size: info?.size,
        createdAt: info?.createdAt,
      }
    })
    const missing = items.filter(it => !it.present).map(it => it.name)
    const report: SandboxImagesReport = {
      dockerAvailable: true,
      allPresent: missing.length === 0,
      missingImages: missing,
      images: items,
      checkedAt: new Date().toISOString(),
    }
    cachedSandboxImages = report
    lastSandboxImagesRefreshAt = Date.now()
    return report
  } catch (err: any) {
    const report: SandboxImagesReport = {
      dockerAvailable: false,
      allPresent: false,
      missingImages: REQUIRED_SANDBOX_IMAGES.map(r => r.name),
      images: REQUIRED_SANDBOX_IMAGES.map(req => {
        const [repo, tag = 'latest'] = req.name.split(':')
        return {
          name: req.name,
          repository: repo,
          tag,
          role: req.role,
          present: false,
        }
      }),
      checkedAt: new Date().toISOString(),
      error: String(
        err?.stderr || err?.message || 'Docker daemon is not running or docker CLI is not found'
      ).trim(),
    }
    cachedSandboxImages = report
    lastSandboxImagesRefreshAt = Date.now()
    return report
  }
}

export async function refreshSandboxImagesCache(
  force = false,
  homeDir = os.homedir()
): Promise<SandboxImagesReport> {
  const now = Date.now()
  if (sandboxImagesRefreshInFlight) return sandboxImagesRefreshInFlight
  if (!force && now - lastSandboxImagesRefreshAt < 3000) {
    return cachedSandboxImages
  }

  const dockerBin = resolveDockerBinary(homeDir)
  const env = getAugmentedEnv(homeDir)
  sandboxImagesRefreshInFlight = new Promise<SandboxImagesReport>(resolve => {
    execFile(
      dockerBin,
      ['images', '--format', '{{.Repository}}:{{.Tag}}\t{{.Size}}\t{{.CreatedAt}}'],
      { timeout: 3500, env },
      (err, stdout, stderr) => {
        sandboxImagesRefreshInFlight = null
        if (err || typeof stdout !== 'string') {
          const report: SandboxImagesReport = {
            dockerAvailable: false,
            allPresent: false,
            missingImages: REQUIRED_SANDBOX_IMAGES.map(r => r.name),
            images: REQUIRED_SANDBOX_IMAGES.map(req => {
              const [repo, tag = 'latest'] = req.name.split(':')
              return {
                name: req.name,
                repository: repo,
                tag,
                role: req.role,
                present: false,
              }
            }),
            checkedAt: new Date().toISOString(),
            error: String(stderr || err?.message || 'Docker daemon is not running').trim(),
          }
          cachedSandboxImages = report
          lastSandboxImagesRefreshAt = Date.now()
          resolve(report)
          return
        }
        const existing = parseDockerImagesOutput(stdout)
        const items: SandboxImageItem[] = REQUIRED_SANDBOX_IMAGES.map(req => {
          const [repo, tag = 'latest'] = req.name.split(':')
          const info = existing.get(req.name)
          return {
            name: req.name,
            repository: repo,
            tag,
            role: req.role,
            present: Boolean(info),
            size: info?.size,
            createdAt: info?.createdAt,
          }
        })
        const missing = items.filter(it => !it.present).map(it => it.name)
        const report: SandboxImagesReport = {
          dockerAvailable: true,
          allPresent: missing.length === 0,
          missingImages: missing,
          images: items,
          checkedAt: new Date().toISOString(),
        }
        cachedSandboxImages = report
        lastSandboxImagesRefreshAt = Date.now()
        resolve(report)
      }
    )
  })
  return sandboxImagesRefreshInFlight
}

export function getSandboxImagesReport(homeDir = os.homedir()): SandboxImagesReport {
  void refreshSandboxImagesCache(false, homeDir)
  return cachedSandboxImages
}

export function parseSandboxListOutput(out: string): ActiveSandboxInfo[] {
  const trimmed = out.trim()
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as {
        sandboxes?: Array<{ name?: string; created_at?: string; phase?: string }>
      }
      if (Array.isArray(parsed.sandboxes)) {
        return parsed.sandboxes
          .filter(s => typeof s?.name === 'string' && s.name.length > 0)
          .map(s => ({
            name: s.name!,
            created: typeof s.created_at === 'string' ? s.created_at : '',
            phase: typeof s.phase === 'string' && s.phase ? s.phase : 'Unknown',
            agent: inferSandboxAgent(s.name!),
          }))
      }
    } catch {}
  }

  const lines = out
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(l => l && !l.startsWith('NAME') && !l.startsWith('No sandboxes'))
  return lines.map(line => {
    const parts = line.split(/\s{2,}/)
    const name = parts[0] || line.split(/\s+/)[0] || ''
    const created = parts[1] || ''
    const phase = parts[2] || 'Unknown'
    return { name, created, phase, agent: inferSandboxAgent(name) }
  })
}

export async function refreshActiveSandboxesCache(force = false): Promise<void> {
  const now = Date.now()
  if (sandboxRefreshInFlight) return sandboxRefreshInFlight
  if (!force && now - lastSandboxRefreshAt < 2000) return

  const openshellBin = resolveOpenShellBinary()
  const env = getAugmentedEnv()
  sandboxRefreshInFlight = new Promise<void>((resolve) => {
    execFile(openshellBin, ['sandbox', 'list', '-o', 'json'], { timeout: 2500, env }, (err, stdout) => {
      if (!err && typeof stdout === 'string') {
        cachedSandboxes = parseSandboxListOutput(stdout)
        lastSandboxRefreshAt = Date.now()
      }
      sandboxRefreshInFlight = null
      resolve()
    })
  })
  return sandboxRefreshInFlight
}

export function listActiveSandboxes(): ActiveSandboxInfo[] {
  void refreshActiveSandboxesCache()
  return cachedSandboxes
}

let cachedDockerContainers = new Map<string, SandboxContainerRuntimeInfo>()
let lastDockerContainersRefreshAt = 0
let dockerContainersRefreshInFlight: Promise<void> | null = null

/** Parse `docker ps` TSV output (`ID\tNames\tImage\tStatus`) into a map keyed by OpenShell sandbox name. */
export function parseDockerContainersOutput(stdout: string): Map<string, SandboxContainerRuntimeInfo> {
  const map = new Map<string, SandboxContainerRuntimeInfo>()
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const [id = '', rawName = '', image = '', status = ''] = trimmed.split('\t')
    const name = rawName.trim()
    if (!name || name.endsWith('-supervisor')) continue
    const match = /^openshell-[^/]+--(.+?)-(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|[0-9a-f]{8})$/i.exec(
      name
    )
    if (!match?.[1]) continue
    map.set(match[1], {
      id: id.trim(),
      name,
      image: image.trim(),
      status: status.trim(),
    })
  }
  return map
}

/** Refresh the cached map of OpenShell Docker containers (`docker ps -a --filter name=openshell-`). */
export async function refreshDockerContainersCache(
  force = false,
  homeDir = os.homedir()
): Promise<void> {
  const now = Date.now()
  if (dockerContainersRefreshInFlight) return dockerContainersRefreshInFlight
  if (!force && now - lastDockerContainersRefreshAt < 3000) return

  const dockerBin = resolveDockerBinary(homeDir)
  const env = getAugmentedEnv(homeDir)
  dockerContainersRefreshInFlight = new Promise<void>(resolve => {
    execFile(
      dockerBin,
      ['ps', '-a', '--filter', 'name=openshell-', '--format', '{{.ID}}\t{{.Names}}\t{{.Image}}\t{{.Status}}'],
      { timeout: 3000, env },
      (err, stdout) => {
        if (!err && typeof stdout === 'string') {
          cachedDockerContainers = parseDockerContainersOutput(stdout)
          lastDockerContainersRefreshAt = Date.now()
        }
        dockerContainersRefreshInFlight = null
        resolve()
      }
    )
  })
  return dockerContainersRefreshInFlight
}

function isLocalhostEndpoint(endpoint: string | null): boolean {
  if (!endpoint) return true
  try {
    const parsed = new URL(endpoint)
    return ['localhost', '127.0.0.1', '::1', '[::1]'].includes(parsed.hostname.toLowerCase())
  } catch {
    return /localhost|127\.0\.0\.1|\[::1\]/i.test(endpoint)
  }
}

/** Read the active OpenShell gateway name, endpoint, and locality from XDG config files. */
export function readOpenShellGatewayMetadata(homeDir = os.homedir()): {
  gatewayName: string
  gatewayEndpoint: string | null
  isRemote: boolean
} {
  const openshellConfigDir = path.join(homeDir, '.config', 'openshell')
  let gatewayName = 'openshell'
  try {
    const activePath = path.join(openshellConfigDir, 'active_gateway')
    if (fs.existsSync(activePath)) {
      const active = fs.readFileSync(activePath, 'utf8').trim()
      if (active) gatewayName = active
    }
  } catch {}

  let gatewayEndpoint: string | null = null
  let isRemote = false
  try {
    const metaPath = path.join(openshellConfigDir, 'gateways', gatewayName, 'metadata.json')
    if (fs.existsSync(metaPath)) {
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as {
        name?: string
        gateway_endpoint?: string
        is_remote?: boolean
      }
      if (typeof meta.name === 'string' && meta.name.trim()) {
        gatewayName = meta.name.trim()
      }
      if (typeof meta.gateway_endpoint === 'string' && meta.gateway_endpoint.trim()) {
        gatewayEndpoint = meta.gateway_endpoint.trim()
      }
      isRemote =
        typeof meta.is_remote === 'boolean' ? meta.is_remote : !isLocalhostEndpoint(gatewayEndpoint)
    }
  } catch {}

  return { gatewayName, gatewayEndpoint, isRemote }
}

/** Read the active Docker context name and endpoint without touching credential fields. */
export function readDockerContextInfo(homeDir = os.homedir()): {
  dockerContext: string | null
  dockerEndpoint: string | null
} {
  let dockerContext: string | null = null
  let dockerEndpoint: string | null = null
  try {
    const cfgPath = path.join(homeDir, '.docker', 'config.json')
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as { currentContext?: unknown }
      if (typeof parsed.currentContext === 'string' && parsed.currentContext.trim()) {
        dockerContext = parsed.currentContext.trim()
      }
    }
  } catch {}

  if (dockerContext && dockerContext !== 'default') {
    try {
      const metaRoot = path.join(homeDir, '.docker', 'contexts', 'meta')
      if (fs.existsSync(metaRoot)) {
        for (const dir of fs.readdirSync(metaRoot)) {
          const metaFile = path.join(metaRoot, dir, 'meta.json')
          if (!fs.existsSync(metaFile)) continue
          const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8')) as {
            Name?: string
            Endpoints?: { docker?: { Host?: string } }
          }
          if (meta.Name === dockerContext) {
            const host = meta.Endpoints?.docker?.Host
            if (typeof host === 'string' && host.trim()) {
              dockerEndpoint = host.trim()
            }
            break
          }
        }
      }
    } catch {}
  }

  return { dockerContext, dockerEndpoint }
}

/** Resolve where the active (or target) OpenShell sandbox container lives. */
export function resolveSandboxLocation(params: {
  sandboxName?: string | null
  projectName: string
  homeDir?: string
}): SandboxLocationInfo {
  const homeDir = params.homeDir || os.homedir()
  const gw = readOpenShellGatewayMetadata(homeDir)
  const { dockerContext, dockerEndpoint } = gw.isRemote
    ? { dockerContext: null, dockerEndpoint: null }
    : readDockerContextInfo(homeDir)

  let runtimeLabel: string
  if (gw.isRemote) {
    runtimeLabel = 'Remote OpenShell Gateway'
  } else if (dockerContext === 'colima' || dockerEndpoint?.includes('.colima')) {
    runtimeLabel = 'Colima Docker'
  } else if (dockerContext) {
    runtimeLabel = `Docker (${dockerContext})`
  } else {
    runtimeLabel = 'Local Docker'
  }

  const container =
    !gw.isRemote && params.sandboxName ? cachedDockerContainers.get(params.sandboxName) || null : null

  return {
    gatewayName: gw.gatewayName,
    gatewayEndpoint: gw.gatewayEndpoint,
    isRemote: gw.isRemote,
    runtimeLabel,
    dockerContext,
    dockerEndpoint,
    containerWorkdir: `/sandbox/${params.projectName}`,
    container,
  }
}

const gitAuthorCache = new Map<string, { value: string | null; checkedAt: number }>()

function parseIniUserSection(filePath: string): { name: string | null; email: string | null } {
  if (!fs.existsSync(filePath)) return { name: null, email: null }
  let inUser = false
  let name: string | null = null
  let email: string | null = null
  try {
    for (const rawLine of fs.readFileSync(filePath, 'utf8').split(/\r?\n/)) {
      const line = rawLine.trim()
      if (!line || line.startsWith('#') || line.startsWith(';')) continue
      if (line.startsWith('[')) {
        inUser = /^\[user\]$/i.test(line)
        continue
      }
      if (!inUser) continue
      const eq = line.indexOf('=')
      if (eq === -1) continue
      const key = line.slice(0, eq).trim().toLowerCase()
      const val = line.slice(eq + 1).trim().replace(/^"(.*)"$/, '$1')
      if (key === 'name' && val) name = val
      else if (key === 'email' && val) email = val
    }
  } catch {}
  return { name, email }
}

function formatGitAuthor(name: string | null, email: string | null): string | null {
  if (name && email) return `${name} <${email}>`
  return name || email || null
}

/** Asynchronously refresh cached git author identity (`user.name` / `user.email`) for a workspace. */
export async function refreshGitAuthorCache(
  workspacePath: string,
  homeDir = os.homedir()
): Promise<void> {
  if (!workspacePath) return
  const cacheKey = `${homeDir}::${workspacePath}`
  const existing = gitAuthorCache.get(cacheKey)
  if (existing && Date.now() - existing.checkedAt < 15000) return

  const env: NodeJS.ProcessEnv = {
    ...getAugmentedEnv(homeDir),
    HOME: homeDir,
    XDG_CONFIG_HOME: path.join(homeDir, '.config'),
  }
  const readKey = (key: string) =>
    new Promise<string | null>(resolve => {
      execFile(
        'git',
        ['-C', workspacePath, 'config', '--get', key],
        { timeout: 1500, env },
        (err, stdout) => {
          resolve(!err && typeof stdout === 'string' && stdout.trim() ? stdout.trim() : null)
        }
      )
    })

  const [name, email] = await Promise.all([readKey('user.name'), readKey('user.email')])
  gitAuthorCache.set(cacheKey, {
    value: formatGitAuthor(name, email) ?? resolveGitAuthorFromFiles(workspacePath, homeDir),
    checkedAt: Date.now(),
  })
}

function resolveGitAuthorFromFiles(workspacePath: string, homeDir: string): string | null {
  const candidates = [
    path.join(workspacePath, '.git', 'config'),
    path.join(homeDir, '.gitconfig'),
    path.join(homeDir, '.config', 'git', 'config'),
  ]
  let name: string | null = null
  let email: string | null = null
  for (const cfg of candidates) {
    const parsed = parseIniUserSection(cfg)
    if (!name && parsed.name) name = parsed.name
    if (!email && parsed.email) email = parsed.email
  }
  return formatGitAuthor(name, email)
}

/** Return the staged git author identity (`Name <email>`) that the sandbox receives in `/sandbox/.gitconfig`. */
export function resolveGitAuthorIdentity(
  workspacePath: string,
  homeDir = os.homedir()
): string | null {
  const cached = gitAuthorCache.get(`${homeDir}::${workspacePath}`)
  if (cached && Date.now() - cached.checkedAt < 15000) {
    return cached.value
  }
  return resolveGitAuthorFromFiles(workspacePath, homeDir)
}

export async function pauseActiveSandbox(sandboxName: string): Promise<{ ok: boolean; message: string }> {
  const cleanName = String(sandboxName || '').trim()
  if (!/^[a-z0-9][a-z0-9-]{0,30}$/.test(cleanName)) {
    return { ok: false, message: `Invalid sandbox name "${sandboxName}".` }
  }
  const openshellBin = resolveOpenShellBinary()
  const env = getAugmentedEnv()
  return new Promise((resolve) => {
    execFile(openshellBin, ['sandbox', 'stop', cleanName], { timeout: 25000, env }, async (err, _stdout, stderr) => {
      await refreshActiveSandboxesCache(true)
      if (err) {
        resolve({
          ok: false,
          message: String(stderr || err.message || `Failed to pause sandbox ${cleanName}`).trim(),
        })
        return
      }
      resolve({ ok: true, message: `Paused sandbox ${cleanName} (filesystem & policies preserved).` })
    })
  })
}

export async function resumeActiveSandbox(sandboxName: string): Promise<{ ok: boolean; message: string }> {
  const cleanName = String(sandboxName || '').trim()
  if (!/^[a-z0-9][a-z0-9-]{0,30}$/.test(cleanName)) {
    return { ok: false, message: `Invalid sandbox name "${sandboxName}".` }
  }
  const openshellBin = resolveOpenShellBinary()
  const env = getAugmentedEnv()
  return new Promise((resolve) => {
    execFile(openshellBin, ['sandbox', 'start', cleanName], { timeout: 35000, env }, async (err, _stdout, stderr) => {
      await refreshActiveSandboxesCache(true)
      if (err) {
        resolve({
          ok: false,
          message: String(stderr || err.message || `Failed to resume sandbox ${cleanName}`).trim(),
        })
        return
      }
      resolve({ ok: true, message: `Resumed sandbox ${cleanName}.` })
    })
  })
}

const PRE_DELETE_SYNC_IGNORED_NAMES = new Set([
  '.git',
  'node_modules',
  '.orca-openshell-l7-requests',
])

function copyNewerOrModifiedTree(srcDir: string, dstDir: string): number {
  let syncedCount = 0
  if (!fs.existsSync(srcDir)) return 0
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (PRE_DELETE_SYNC_IGNORED_NAMES.has(entry.name)) continue
    const srcPath = path.join(srcDir, entry.name)
    const dstPath = path.join(dstDir, entry.name)
    try {
      if (entry.isDirectory()) {
        fs.mkdirSync(dstPath, { recursive: true })
        syncedCount += copyNewerOrModifiedTree(srcPath, dstPath)
      } else if (entry.isFile()) {
        const srcBuf = fs.readFileSync(srcPath)
        const dstExists = fs.existsSync(dstPath)
        const differs = !dstExists || !fs.readFileSync(dstPath).equals(srcBuf)
        if (differs) {
          fs.mkdirSync(path.dirname(dstPath), { recursive: true })
          fs.writeFileSync(dstPath, srcBuf)
          syncedCount++
        }
      }
    } catch {}
  }
  return syncedCount
}

/**
 * Safety net before deleting a running sandbox container:
 * downloads `/sandbox/<projectName>` and syncs any uncommitted file modifications back to the host worktree.
 */
export function syncSandboxWorkspaceBeforeDelete(
  sandboxName: string,
  homeDir = os.homedir()
): number {
  const regEntry = readSandboxRegistryMap(homeDir).get(sandboxName)
  const workspacePath = regEntry?.workspacePath
  if (!workspacePath || !fs.existsSync(workspacePath)) return 0

  const sbInfo = cachedSandboxes.find(s => s.name === sandboxName)
  if (sbInfo && /stopped/i.test(sbInfo.phase || '')) {
    return 0
  }

  const projectName = path.basename(workspacePath)
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `openshell-predelete-${sandboxName}-`))
  const openshellBin = resolveOpenShellBinary(homeDir)
  const env = getAugmentedEnv(homeDir)
  try {
    execFileSync(
      openshellBin,
      ['sandbox', 'download', sandboxName, `/sandbox/${projectName}`, tmpDir],
      { stdio: ['ignore', 'ignore', 'ignore'], timeout: 8000, env }
    )
    const nestedCandidate = path.join(tmpDir, projectName)
    const downloadRoot =
      fs.existsSync(nestedCandidate) && fs.statSync(nestedCandidate).isDirectory()
        ? nestedCandidate
        : tmpDir
    return copyNewerOrModifiedTree(downloadRoot, workspacePath)
  } catch {
    return 0
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    } catch {}
  }
}

export async function stopActiveSandbox(sandboxName: string): Promise<{ ok: boolean; message: string }> {
  const cleanName = String(sandboxName || '').trim()
  if (!/^[a-z0-9][a-z0-9-]{0,30}$/.test(cleanName)) {
    return { ok: false, message: `Invalid sandbox name "${sandboxName}".` }
  }
  const syncedFiles = syncSandboxWorkspaceBeforeDelete(cleanName)
  const openshellBin = resolveOpenShellBinary()
  const env = getAugmentedEnv()
  return new Promise((resolve) => {
    execFile(openshellBin, ['sandbox', 'delete', cleanName], { timeout: 10000, env }, async (err, _stdout, stderr) => {
      pruneSandboxSessionEgress(cleanName)
      pruneSandboxRegistryEntry(cleanName)
      await refreshActiveSandboxesCache(true)
      if (err) {
        resolve({
          ok: false,
          message: String(stderr || err.message || `Failed to delete sandbox ${cleanName}`).trim(),
        })
        return
      }
      const syncNote = syncedFiles > 0 ? ` (synced ${syncedFiles} modified file(s) to host worktree)` : ''
      resolve({ ok: true, message: `Deleted sandbox ${cleanName}${syncNote}.` })
    })
  })
}

export async function runSandboxDoctor(homeDir = os.homedir()): Promise<SandboxDoctorReport> {
  const checks: SandboxDoctorCheck[] = []
  const openshellBin = resolveOpenShellBinary(homeDir)
  const env = getAugmentedEnv(homeDir)

  // 1. OpenShell CLI binary
  let cliVersion = ''
  try {
    cliVersion = execFileSync(openshellBin, ['--version'], {
      encoding: 'utf8',
      timeout: 3000,
      stdio: ['ignore', 'pipe', 'pipe'],
      env,
    }).trim()
    checks.push({
      id: 'openshell-cli',
      label: 'OpenShell CLI',
      status: 'pass',
      detail: `${cliVersion || 'openshell'} (${openshellBin})`,
    })
  } catch (err: any) {
    checks.push({
      id: 'openshell-cli',
      label: 'OpenShell CLI',
      status: 'fail',
      detail: `Not found or failed to execute (${err?.message || 'missing openshell binary'})`,
    })
  }

  // 2. OpenShell Cluster / Gateway reachability
  let liveSandboxes: ActiveSandboxInfo[] = []
  try {
    const out = execFileSync(openshellBin, ['sandbox', 'list', '-o', 'json'], {
      encoding: 'utf8',
      timeout: 4000,
      stdio: ['ignore', 'pipe', 'pipe'],
      env,
    })
    liveSandboxes = parseSandboxListOutput(out)
    cachedSandboxes = liveSandboxes
    lastSandboxRefreshAt = Date.now()
    const readyCount = liveSandboxes.filter(s => /ready|running/i.test(s.phase)).length
    const stoppedCount = liveSandboxes.filter(s => /stopped/i.test(s.phase)).length
    checks.push({
      id: 'openshell-cluster',
      label: 'OpenShell Gateway',
      status: 'pass',
      detail: `Connected (${readyCount} running, ${stoppedCount} paused)`,
    })
  } catch (err: any) {
    checks.push({
      id: 'openshell-cluster',
      label: 'OpenShell Gateway',
      status: 'fail',
      detail: `Unreachable: ${String(err?.stderr || err?.message || err).trim()}`,
    })
  }

  // 3. Host bridge wrappers
  const binDir = process.env.ORCA_OPENSHELL_BRIDGE_BIN_DIR || path.join(homeDir, '.local', 'bin')
  const expectedWrappers = ['agent-box', 'claude-box', 'codex-box', 'agy-box']
  const missingWrappers = expectedWrappers.filter(w => !fs.existsSync(path.join(binDir, w)))
  if (missingWrappers.length === 0) {
    checks.push({
      id: 'host-wrappers',
      label: 'Host Bridge Wrappers',
      status: 'pass',
      detail: `Installed in ${binDir} (${expectedWrappers.join(', ')})`,
    })
  } else {
    checks.push({
      id: 'host-wrappers',
      label: 'Host Bridge Wrappers',
      status: 'fail',
      detail: `Missing in ${binDir}: ${missingWrappers.join(', ')} (run ./scripts/install-orca-host.sh)`,
    })
  }

  // 4. Base policy profiles
  const policyDir =
    process.env.ORCA_OPENSHELL_POLICY_DIR || path.join(homeDir, '.agents', 'orca-openshell-policies')
  const expectedPolicies = ['claude.json', 'codex.json', 'antigravity.json']
  const missingPolicies = expectedPolicies.filter(p => !fs.existsSync(path.join(policyDir, p)))
  if (missingPolicies.length === 0) {
    checks.push({
      id: 'base-policies',
      label: 'Agent L7 Policies',
      status: 'pass',
      detail: `Installed in ${policyDir} (${expectedPolicies.join(', ')})`,
    })
  } else {
    checks.push({
      id: 'base-policies',
      label: 'Agent L7 Policies',
      status: 'fail',
      detail: `Missing in ${policyDir}: ${missingPolicies.join(', ')}`,
    })
  }

  // 5. Required Docker sandbox images
  const imagesReport = inspectSandboxImagesSync(homeDir)
  if (!imagesReport.dockerAvailable) {
    checks.push({
      id: 'docker-images',
      label: 'Docker Sandbox Images',
      status: 'warn',
      detail: `Could not verify Docker images: ${imagesReport.error || 'Docker daemon not running'}`,
    })
  } else if (imagesReport.allPresent) {
    checks.push({
      id: 'docker-images',
      label: 'Docker Sandbox Images',
      status: 'pass',
      detail: `All required agent images present (${imagesReport.images.map(i => `${i.name}${i.size ? ` [${i.size}]` : ''}`).join(', ')})`,
    })
  } else {
    checks.push({
      id: 'docker-images',
      label: 'Docker Sandbox Images',
      status: 'fail',
      detail: `Missing: ${imagesReport.missingImages.join(', ')} (run ./install.sh to build)`,
    })
  }

  // 6. Registry vs live sandbox reconciliation
  const registryMap = readSandboxRegistryMap(homeDir)
  const liveNames = new Set(liveSandboxes.map(s => s.name))
  const staleRegistered: string[] = []
  if (checks.find(c => c.id === 'openshell-cluster')?.status === 'pass') {
    for (const sbName of registryMap.keys()) {
      if (!liveNames.has(sbName)) {
        staleRegistered.push(sbName)
        pruneSandboxRegistryEntry(sbName, homeDir)
        pruneSandboxSessionEgress(sbName, homeDir)
      }
    }
  }
  checks.push({
    id: 'registry-health',
    label: 'Session Registry',
    status: 'pass',
    detail:
      staleRegistered.length > 0
        ? `Pruned ${staleRegistered.length} stale registry entry(s): ${staleRegistered.join(', ')}`
        : `${registryMap.size} active session(s) tracked cleanly`,
  })

  return {
    ok: checks.every(c => c.status !== 'fail'),
    checkedAt: new Date().toISOString(),
    checks,
  }
}

function shellQuoteSingle(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`
}

function resolveRealHostShell(homeDir = os.homedir()): string {
  const user = process.env.USER || path.basename(homeDir) || 'cedric'
  for (const candidate of [
    `/etc/profiles/per-user/${user}/bin/zsh`,
    '/run/current-system/sw/bin/zsh',
    '/bin/zsh',
    '/bin/bash',
  ]) {
    if (fs.existsSync(candidate)) return candidate
  }
  return '/bin/sh'
}

function runSpawnCaptured(
  cmd: string,
  args: string[],
  options: {
    cwd: string
    env: NodeJS.ProcessEnv
    timeoutMs: number
    signal?: AbortSignal
    onOutput?: (chunk: { stream: 'stdout' | 'stderr'; text: string }) => void
  }
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  return new Promise(resolve => {
    const stdoutChunks: Buffer[] = []
    const stderrChunks: Buffer[] = []
    let settled = false
    let timer: ReturnType<typeof setTimeout> | null = null
    let onAbort: (() => void) | null = null

    const finish = (exitCode: number, extraStderr = '') => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      if (options.signal && onAbort) {
        try {
          options.signal.removeEventListener('abort', onAbort)
        } catch {}
      }
      const stdout = Buffer.concat(stdoutChunks).toString('utf8')
      const stderr = Buffer.concat(stderrChunks).toString('utf8') + extraStderr
      resolve({ exitCode, stdout, stderr })
    }

    if (options.signal?.aborted) {
      finish(130, '\nCommand cancelled.')
      return
    }

    const child = spawn(cmd, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })

    timer = setTimeout(() => {
      try {
        child.kill('SIGTERM')
      } catch {}
      finish(124, `\nCommand timed out after ${Math.round(options.timeoutMs / 1000)}s.`)
    }, options.timeoutMs)

    if (options.signal) {
      onAbort = () => {
        try {
          child.kill('SIGTERM')
        } catch {}
        finish(130, '\nCommand cancelled.')
      }
      options.signal.addEventListener('abort', onAbort, { once: true })
    }

    child.stdout.on('data', (chunk: Buffer) => {
      const buf = Buffer.from(chunk)
      stdoutChunks.push(buf)
      options.onOutput?.({ stream: 'stdout', text: buf.toString('utf8') })
    })
    child.stderr.on('data', (chunk: Buffer) => {
      const buf = Buffer.from(chunk)
      stderrChunks.push(buf)
      options.onOutput?.({ stream: 'stderr', text: buf.toString('utf8') })
    })
    child.on('close', (code, signal) => {
      finish(code ?? (signal ? 128 + (os.constants.signals[signal] ?? 1) : 0))
    })
    child.on('error', err => {
      finish(1, String(err?.message || err))
    })
  })
}

export function detectRuntimeL7Block(
  commandLine: string,
  stdoutText: string,
  stderrText: string
): L7PolicySuggestion | null {
  const combined = `${stdoutText}\n${stderrText}`
  if (!combined.includes('X-OpenShell-Policy:') && !combined.includes('"error":"policy_denied"')) {
    return null
  }
  const jsonMatch = /\{"binary":[^\n]*?"rule_missing":\{[^\n]*?\}\}/.exec(combined)
  if (!jsonMatch) return null
  try {
    const parsed = JSON.parse(jsonMatch[0]) as {
      binary?: string
      host?: string
      method?: string
      path?: string
      port?: number
      rule_missing?: {
        binary?: string
        host?: string
        method?: string
        path?: string
        port?: number
      }
    }
    const rm = parsed.rule_missing || parsed
    if (!rm.host) return null
    const host = String(rm.host)
    return {
      ruleName: `allow-${host.replace(/[^a-zA-Z0-9]+/g, '-').toLowerCase()}`,
      host,
      port: Number(rm.port || 443),
      action: 'allow',
      method: String(rm.method || 'GET').toUpperCase(),
      path: String(rm.path || '/**'),
      binary: String(rm.binary || '*'),
      triggerCommand: commandLine.trim(),
    }
  } catch {
    return null
  }
}

export async function executeTestCliCommand(
  command: string,
  report: PolicyInspectionReport,
  options?: {
    timeoutMs?: number
    homeDir?: string
    signal?: AbortSignal
    onOutput?: (chunk: { stream: 'stdout' | 'stderr'; text: string }) => void
  }
): Promise<CommandExecutionOutput> {
  const trimmed = command.trim()
  const homeDir = options?.homeDir || os.homedir()
  const timeoutMs = options?.timeoutMs ?? 90000
  const workspacePath =
    report.selectedWorkspace?.path && fs.existsSync(report.selectedWorkspace.path)
      ? report.selectedWorkspace.path
      : homeDir
  const projectName = path.basename(workspacePath)
  const startTime = Date.now()
  const baseEnv: NodeJS.ProcessEnv = {
    ...getAugmentedEnv(homeDir),
    AG_SANDBOX_HOST_INTERNAL: '1',
    AG_HOST_WORKDIR: workspacePath,
    ORCA_OPENSHELL_DISABLE_POPUP: '1',
    PAGER: 'cat',
    GIT_PAGER: 'cat',
    TERM: 'dumb',
  }
  delete baseEnv.ANTIGRAVITY_HARNESS_PATH

  // 1. Host Mode execution when sandboxing is Off for this worktree
  if (report.sandboxEnabled === false) {
    const shellBin = resolveRealHostShell(homeDir)
    const res = await runSpawnCaptured(shellBin, ['-c', trimmed], {
      cwd: workspacePath,
      env: baseEnv,
      timeoutMs,
      signal: options?.signal,
      onOutput: options?.onOutput,
    })
    return {
      executed: true,
      target: 'host',
      sandboxName: null,
      cwd: workspacePath,
      exitCode: res.exitCode,
      stdout: res.stdout,
      stderr: res.stderr,
      durationMs: Date.now() - startTime,
    }
  }

  // 2. Sandbox Mode execution: prefer active tab sandbox or workspace-registered sandbox
  await refreshActiveSandboxesCache(true)
  if (options?.signal?.aborted) {
    return {
      executed: true,
      target: 'sandbox',
      sandboxName: null,
      cwd: `/sandbox/${projectName}`,
      exitCode: 130,
      stdout: '',
      stderr: '\nCommand cancelled.',
      durationMs: Date.now() - startTime,
    }
  }
  const liveSandboxes = listActiveSandboxes()
  const registryMap = readSandboxRegistryMap(homeDir)
  let targetSb: ActiveSandboxInfo | undefined = report.activeSandboxes?.[0]
    ? liveSandboxes.find(s => s.name === report.activeSandboxes[0].name) || report.activeSandboxes[0]
    : undefined

  if (!targetSb) {
    for (const sb of liveSandboxes) {
      const reg = registryMap.get(sb.name)
      if (reg && reg.workspacePath === workspacePath) {
        targetSb = sb
        break
      }
    }
  }

  const targetReg = targetSb ? registryMap.get(targetSb.name) : undefined
  const reuseAgySessionId =
    targetSb && targetReg?.agent === 'antigravity' && targetReg.agentSessionId
      ? targetReg.agentSessionId
      : null

  const openshellBin = resolveOpenShellBinary(homeDir)
  if (targetSb && !reuseAgySessionId) {
    if (/stopped/i.test(targetSb.phase || '')) {
      const resumeRes = await resumeActiveSandbox(targetSb.name)
      if (!resumeRes.ok && /gateway|connect error|transport error/i.test(resumeRes.message)) {
        return {
          executed: true,
          target: 'sandbox',
          sandboxName: targetSb.name,
          cwd: `/sandbox/${projectName}`,
          exitCode: 1,
          stdout: '',
          stderr: resumeRes.message,
          durationMs: Date.now() - startTime,
        }
      }
    }
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `openshell-testcmd-${targetSb.name}-`))
    const sshConfigPath = path.join(tmpDir, 'ssh_config')
    try {
      const sshConfigRaw = execFileSync(openshellBin, ['sandbox', 'ssh-config', targetSb.name], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 8000,
        env: baseEnv,
      })
      fs.writeFileSync(sshConfigPath, sshConfigRaw, { mode: 0o600 })
      const hostMatch = sshConfigRaw.match(/^\s*Host\s+(\S+)/m)
      const sshHost = hostMatch ? hostMatch[1] : `openshell-${targetSb.name}`
      const containerCwd = `/sandbox/${projectName}`
      const remoteScript = [
        `cd ${shellQuoteSingle(containerCwd)} 2>/dev/null || cd /sandbox`,
        `export HOME=/home/ubuntu USER=ubuntu LOGNAME=ubuntu TERM=dumb PAGER=cat GIT_PAGER=cat`,
        `export PATH="/sandbox/.orca-delegate/bin:/usr/local/go/bin:/home/ubuntu/go/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"`,
        `if command -v zsh >/dev/null 2>&1; then zsh -c ${shellQuoteSingle(trimmed)}; else bash -c ${shellQuoteSingle(trimmed)}; fi`,
      ].join('\n')

      const res = await runSpawnCaptured(
        'ssh',
        ['-T', '-o', 'ConnectTimeout=10', '-F', sshConfigPath, sshHost, remoteScript],
        {
          cwd: workspacePath,
          env: baseEnv,
          timeoutMs,
          signal: options?.signal,
          onOutput: options?.onOutput,
        }
      )
      return {
        executed: true,
        target: 'sandbox',
        sandboxName: targetSb.name,
        cwd: containerCwd,
        exitCode: res.exitCode,
        stdout: res.stdout,
        stderr: res.stderr,
        durationMs: Date.now() - startTime,
      }
    } catch {
      // Fall through to agent-box agy-chat-exec if direct SSH failed
    } finally {
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true })
      } catch {}
    }
  }

  // 3. Provision or reuse worktree sandbox via agent-box agy-chat-exec
  const binDir = process.env.ORCA_OPENSHELL_BRIDGE_BIN_DIR || path.join(homeDir, '.local', 'bin')
  const agentBoxBin = path.join(binDir, 'agent-box')
  const execBin = fs.existsSync(agentBoxBin) ? agentBoxBin : 'agent-box'
  const fallbackTimeoutMs = options?.timeoutMs ?? 115000
  const res = await runSpawnCaptured(execBin, ['agy-chat-exec', 'zsh', trimmed], {
    cwd: workspacePath,
    env: {
      ...baseEnv,
      ORCA_AGENT_SESSION_ID: reuseAgySessionId || `panel-tester-${projectName}`,
    },
    timeoutMs: fallbackTimeoutMs,
    signal: options?.signal,
    onOutput: options?.onOutput,
  })
  await refreshActiveSandboxesCache(true)
  const updatedRegistry = readSandboxRegistryMap(homeDir)
  let resolvedSbName: string | null = null
  for (const sb of listActiveSandboxes()) {
    const reg = updatedRegistry.get(sb.name)
    if (reg && reg.workspacePath === workspacePath) {
      resolvedSbName = sb.name
      break
    }
  }
  return {
    executed: true,
    target: 'sandbox',
    sandboxName: resolvedSbName,
    cwd: `/sandbox/${projectName}`,
    exitCode: res.exitCode,
    stdout: res.stdout,
    stderr: res.stderr,
    durationMs: Date.now() - startTime,
  }
}
