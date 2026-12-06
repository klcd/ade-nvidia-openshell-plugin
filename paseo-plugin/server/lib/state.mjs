// Generated from plugin-core/ by scripts/build-plugins.ts — do not edit directly
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { AGENT_CONFIG, normalizeAgentConfig } from './agent-config.mjs'

export const STATE_SCHEMA_VERSION = 1
export const DEFAULT_SANDBOX_ENABLED = false
export const DEFAULT_SANDBOX_IDLE_TIMEOUT_SEC = 300

const SLEEP_ARRAY = new Int32Array(new SharedArrayBuffer(4))

function sleepSync(ms) {
  try {
    Atomics.wait(SLEEP_ARRAY, 0, 0, ms)
  } catch {
    const end = Date.now() + ms
    while (Date.now() < end) {}
  }
}

export function getHomeDir() {
  return process.env.ORCA_OPENSHELL_HOME || os.homedir()
}

export function getConfigDir(homeDir = getHomeDir()) {
  return path.join(homeDir, '.config', 'orca-openshell')
}

export function getSandboxModeFilePath(homeDir = getHomeDir()) {
  if (process.env.ORCA_OPENSHELL_MODE_FILE) {
    return process.env.ORCA_OPENSHELL_MODE_FILE
  }
  return path.join(getConfigDir(homeDir), 'sandbox-mode.json')
}

export function getRegistryFilePath(homeDir = getHomeDir()) {
  if (process.env.ORCA_OPENSHELL_REGISTRY_FILE) {
    return process.env.ORCA_OPENSHELL_REGISTRY_FILE
  }
  return path.join(getConfigDir(homeDir), 'sandbox-registry.json')
}

export function getSessionEgressFilePath(homeDir = getHomeDir()) {
  return path.join(getConfigDir(homeDir), 'session-egress.json')
}

export function getOrcaPolicyDir(homeDir = getHomeDir()) {
  if (process.env.ORCA_OPENSHELL_POLICY_DIR) {
    return process.env.ORCA_OPENSHELL_POLICY_DIR
  }
  return path.join(homeDir, '.agents', 'orca-openshell-policies')
}

export function normalizeWorktreePath(p) {
  if (!p) return ''
  const resolved = path.resolve(String(p))
  return resolved.length > 1 ? resolved.replace(/\/+$/, '') : resolved
}

export function readJsonSafe(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback
    const raw = fs.readFileSync(filePath, 'utf8')
    if (!raw.trim()) return fallback
    return JSON.parse(raw)
  } catch {
    return fallback
  }
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function readStateObject(filePath, fallback = {}) {
  const parsed = readJsonSafe(filePath, fallback)
  return isPlainObject(parsed) ? parsed : fallback
}

function isPidAlive(pid) {
  if (typeof pid !== 'number' || !Number.isFinite(pid) || pid <= 1) return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function isLockStale(lockDir, staleMs) {
  try {
    const ownerPath = path.join(lockDir, 'owner.json')
    if (fs.existsSync(ownerPath)) {
      const owner = JSON.parse(fs.readFileSync(ownerPath, 'utf8'))
      if (owner?.pid && !isPidAlive(owner.pid)) return true
      if (typeof owner?.createdAt === 'number' && Date.now() - owner.createdAt > staleMs) {
        return true
      }
    }
    const stat = fs.statSync(lockDir)
    return Date.now() - stat.mtimeMs > staleMs
  } catch {
    return false
  }
}

/** Execute `fn` under a `<targetFilePath>.lock` directory lock compatible with Orca. */
export function withStateLock(targetFilePath, fn, timeoutMs = 4000, staleMs = 30000) {
  const parentDir = path.dirname(targetFilePath)
  fs.mkdirSync(parentDir, { recursive: true })
  const lockDir = `${targetFilePath}.lock`
  const deadline = Date.now() + timeoutMs
  let acquired = false

  while (Date.now() < deadline) {
    try {
      fs.mkdirSync(lockDir)
      acquired = true
      try {
        fs.writeFileSync(
          path.join(lockDir, 'owner.json'),
          JSON.stringify({ pid: process.pid, createdAt: Date.now() }),
          'utf8'
        )
      } catch {}
      break
    } catch (err) {
      if (err?.code !== 'EEXIST') break
      if (isLockStale(lockDir, staleMs)) {
        const staleDir = `${lockDir}.stale-${process.pid}-${Date.now()}`
        try {
          fs.renameSync(lockDir, staleDir)
          fs.rmSync(staleDir, { recursive: true, force: true })
          continue
        } catch {}
      }
      sleepSync(15)
    }
  }

  try {
    return fn()
  } finally {
    if (acquired) {
      try {
        fs.rmSync(lockDir, { recursive: true, force: true })
      } catch {}
    }
  }
}

/** Write JSON atomically using a temporary file and renameSync. */
export function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}`
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8')
  fs.renameSync(tmpPath, filePath)
}

function resolveEnvDefaultEnabled() {
  const raw = process.env.ORCA_OPENSHELL_DEFAULT_ENABLED
  if (raw === undefined || !raw.trim()) return undefined
  const lower = raw.trim().toLowerCase()
  if (['1', 'true', 'on', 'yes'].includes(lower)) return true
  if (['0', 'false', 'off', 'no'].includes(lower)) return false
  return undefined
}

/** Resolve git toplevel and main worktree root for a directory when present. */
export function resolveGitWorkspaceInfo(cwd) {
  const start = normalizeWorktreePath(cwd || process.cwd())
  if (!start || !fs.existsSync(start)) {
    return { projectRoot: start, mainWorktreeRoot: null }
  }
  try {
    const topLevel = execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd: start,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 2000,
    }).trim()
    const commonDirRaw = execFileSync('git', ['rev-parse', '--git-common-dir'], {
      cwd: start,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 2000,
    }).trim()
    const resolvedTop = topLevel ? normalizeWorktreePath(topLevel) : start
    let mainWorktreeRoot = null
    if (commonDirRaw) {
      const commonAbs = path.isAbsolute(commonDirRaw)
        ? commonDirRaw
        : path.resolve(resolvedTop, commonDirRaw)
      if (path.basename(commonAbs) === '.git') {
        const candidate = normalizeWorktreePath(path.dirname(commonAbs))
        if (candidate && candidate !== resolvedTop) {
          mainWorktreeRoot = candidate
        }
      }
    }
    return { projectRoot: resolvedTop, mainWorktreeRoot }
  } catch {
    return { projectRoot: start, mainWorktreeRoot: null }
  }
}

function resolveIdleTimeoutSeconds(data, workspacePath) {
  const norm = normalizeWorktreePath(workspacePath)
  if (norm && data?.idleTimeouts && typeof data.idleTimeouts === 'object') {
    const val = data.idleTimeouts[norm]
    if (typeof val === 'number' && Number.isFinite(val) && val >= 0) return val
  }
  if (typeof data?.idleTimeoutSeconds === 'number' && Number.isFinite(data.idleTimeoutSeconds) && data.idleTimeoutSeconds >= 0) {
    return data.idleTimeoutSeconds
  }
  return DEFAULT_SANDBOX_IDLE_TIMEOUT_SEC
}

/** Create parameterized state helpers bound to an agent config. */
export function createState(rawConfig = AGENT_CONFIG) {
  const config = normalizeAgentConfig(rawConfig)
  const defaultSandboxEnabled =
    typeof config.defaultSandboxEnabled === 'boolean' ? config.defaultSandboxEnabled : DEFAULT_SANDBOX_ENABLED

  function getSandboxMode(options = {}) {
    const homeDir = options.homeDir || getHomeDir()
    const filePath = getSandboxModeFilePath(homeDir)
    const fallbackDefault =
      resolveEnvDefaultEnabled() ??
      (typeof options.fallbackDefault === 'boolean' ? options.fallbackDefault : defaultSandboxEnabled)
    const data = readStateObject(filePath, {})

    const defaultEnabled =
      resolveEnvDefaultEnabled() ??
      (typeof data.defaultEnabled === 'boolean'
        ? data.defaultEnabled
        : typeof data.enabled === 'boolean'
          ? data.enabled
          : fallbackDefault)

    const idleTimeoutSeconds = resolveIdleTimeoutSeconds(data, options.workspacePath)
    const worktrees = data.worktrees && typeof data.worktrees === 'object' ? data.worktrees : {}
    const worktreeMap = new Map()
    for (const [k, v] of Object.entries(worktrees)) {
      if (v && typeof v === 'object') {
        worktreeMap.set(normalizeWorktreePath(k), v)
      }
    }

    const startPath = normalizeWorktreePath(options.workspacePath)
    if (!startPath) {
      return {
        enabled: defaultEnabled,
        inheritedFrom: null,
        updatedAt: typeof data.updatedAt === 'string' ? data.updatedAt : null,
        defaultEnabled,
        idleTimeoutSeconds,
      }
    }

    const exact = worktreeMap.get(startPath)
    if (exact && typeof exact.enabled === 'boolean') {
      return {
        enabled: exact.enabled,
        inheritedFrom: null,
        updatedAt: typeof exact.updatedAt === 'string' ? exact.updatedAt : null,
        defaultEnabled,
        idleTimeoutSeconds,
      }
    }

    // Walk parentPaths chain if configured
    const parentPaths = data.parentPaths && typeof data.parentPaths === 'object' ? data.parentPaths : {}
    let cursor = startPath
    const visited = new Set([startPath])
    for (let i = 0; i < 16; i++) {
      const parentRaw = parentPaths[cursor]
      if (!parentRaw) break
      const parent = normalizeWorktreePath(parentRaw)
      if (!parent || visited.has(parent)) break
      visited.add(parent)
      const entry = worktreeMap.get(parent)
      if (entry && typeof entry.enabled === 'boolean') {
        return {
          enabled: entry.enabled,
          inheritedFrom: parent,
          updatedAt: typeof entry.updatedAt === 'string' ? entry.updatedAt : null,
          defaultEnabled,
          idleTimeoutSeconds,
        }
      }
      cursor = parent
    }

    // Fallback to git main worktree root
    const gitInfo = resolveGitWorkspaceInfo(startPath)
    if (gitInfo.mainWorktreeRoot && worktreeMap.has(gitInfo.mainWorktreeRoot)) {
      const mainEntry = worktreeMap.get(gitInfo.mainWorktreeRoot)
      if (typeof mainEntry?.enabled === 'boolean') {
        return {
          enabled: mainEntry.enabled,
          inheritedFrom: gitInfo.mainWorktreeRoot,
          updatedAt: typeof mainEntry.updatedAt === 'string' ? mainEntry.updatedAt : null,
          defaultEnabled,
          idleTimeoutSeconds,
        }
      }
    }

    // Check if startPath is a subdirectory of a configured worktree
    let bestPrefix = ''
    let bestEntry = null
    for (const [wtPath, entry] of worktreeMap.entries()) {
      if (startPath.startsWith(`${wtPath}${path.sep}`) && wtPath.length > bestPrefix.length) {
        bestPrefix = wtPath
        bestEntry = entry
      }
    }
    if (bestEntry && typeof bestEntry.enabled === 'boolean') {
      return {
        enabled: bestEntry.enabled,
        inheritedFrom: bestPrefix,
        updatedAt: typeof bestEntry.updatedAt === 'string' ? bestEntry.updatedAt : null,
        defaultEnabled,
        idleTimeoutSeconds,
      }
    }

    return {
      enabled: defaultEnabled,
      inheritedFrom: null,
      updatedAt: typeof data.updatedAt === 'string' ? data.updatedAt : null,
      defaultEnabled,
      idleTimeoutSeconds,
    }
  }

  function setSandboxMode(enabled, options = {}) {
    const homeDir = options.homeDir || getHomeDir()
    const filePath = getSandboxModeFilePath(homeDir)
    const normPath = normalizeWorktreePath(options.workspacePath)
    const now = new Date().toISOString()

    return withStateLock(filePath, () => {
      const existing = readStateObject(filePath, {})
      const worktrees = isPlainObject(existing.worktrees) ? { ...existing.worktrees } : {}
      if (normPath) {
        const prevEntry = isPlainObject(worktrees[normPath]) ? worktrees[normPath] : {}
        worktrees[normPath] = {
          ...prevEntry,
          enabled: Boolean(enabled),
          updatedAt: now,
        }
      }
      writeJsonAtomic(filePath, {
        ...existing,
        schemaVersion: STATE_SCHEMA_VERSION,
        enabled: Boolean(enabled),
        updatedAt: now,
        worktrees,
      })
      return { enabled: Boolean(enabled), updatedAt: now, workspacePath: normPath }
    })
  }

  function setDefaultSandboxEnabled(enabled, homeDir = getHomeDir()) {
    const filePath = getSandboxModeFilePath(homeDir)
    const now = new Date().toISOString()
    return withStateLock(filePath, () => {
      const existing = readStateObject(filePath, {})
      writeJsonAtomic(filePath, {
        ...existing,
        schemaVersion: STATE_SCHEMA_VERSION,
        defaultEnabled: Boolean(enabled),
        updatedAt: now,
      })
      return Boolean(enabled)
    })
  }

  function setSandboxIdleTimeoutSeconds(seconds, options = {}) {
    const homeDir = options.homeDir || getHomeDir()
    const filePath = getSandboxModeFilePath(homeDir)
    const cleanSec = Math.max(0, Math.round(Number(seconds) || 0))
    const normPath = normalizeWorktreePath(options.workspacePath)
    const now = new Date().toISOString()

    return withStateLock(filePath, () => {
      const existing = readStateObject(filePath, {})
      const idleTimeouts = isPlainObject(existing.idleTimeouts) ? { ...existing.idleTimeouts } : {}
      if (normPath) {
        idleTimeouts[normPath] = cleanSec
      }
      writeJsonAtomic(filePath, {
        ...existing,
        schemaVersion: STATE_SCHEMA_VERSION,
        ...(normPath ? {} : { idleTimeoutSeconds: cleanSec }),
        idleTimeouts,
        updatedAt: now,
      })
      return cleanSec
    })
  }

  function readSandboxRegistryMap(homeDir = getHomeDir()) {
    return readStateObject(getRegistryFilePath(homeDir), {})
  }

  function upsertSandboxRegistryEntry(entry, homeDir = getHomeDir()) {
    const filePath = getRegistryFilePath(homeDir)
    if (!entry?.sandboxName || entry.sandboxName === 'schemaVersion') return
    withStateLock(filePath, () => {
      const current = readStateObject(filePath, {})
      const prevEntry = isPlainObject(current[entry.sandboxName]) ? current[entry.sandboxName] : {}
      writeJsonAtomic(filePath, {
        ...current,
        schemaVersion: STATE_SCHEMA_VERSION,
        [entry.sandboxName]: {
          ...prevEntry,
          ...entry,
          updatedAt: new Date().toISOString(),
        },
      })
    })
  }

  function pruneSandboxRegistryEntry(sandboxName, homeDir = getHomeDir()) {
    const filePath = getRegistryFilePath(homeDir)
    if (!sandboxName || sandboxName === 'schemaVersion' || !fs.existsSync(filePath)) return
    withStateLock(filePath, () => {
      const current = readStateObject(filePath, {})
      if (Object.prototype.hasOwnProperty.call(current, sandboxName)) {
        const next = {
          ...current,
          schemaVersion: STATE_SCHEMA_VERSION,
        }
        delete next[sandboxName]
        writeJsonAtomic(filePath, next)
      }
    })
  }

  function readSessionEgressEntries(homeDir = getHomeDir()) {
    const parsed = readStateObject(getSessionEgressFilePath(homeDir), { entries: [] })
    return Array.isArray(parsed.entries) ? parsed.entries : []
  }

  function recordSessionEgressRule(entry, homeDir = getHomeDir()) {
    const filePath = getSessionEgressFilePath(homeDir)
    const normWs = normalizeWorktreePath(entry.workspacePath)
    withStateLock(filePath, () => {
      const parsed = readStateObject(filePath, { entries: [] })
      const entries = Array.isArray(parsed.entries) ? parsed.entries : []
      const keyMatch = item =>
        isPlainObject(item) &&
        normalizeWorktreePath(item.workspacePath) === normWs &&
        String(item.host || '').toLowerCase() === String(entry.host || '').toLowerCase() &&
        Number(item.port || 443) === Number(entry.port || 443) &&
        String(item.method || 'GET').toUpperCase() === String(entry.method || 'GET').toUpperCase() &&
        String(item.path || '/**') === String(entry.path || '/**') &&
        (item.sandboxName || '') === (entry.sandboxName || '')
      const existingMatch = entries.find(keyMatch)
      const filtered = entries.filter(item => !keyMatch(item))
      filtered.push({
        ...(existingMatch || {}),
        ...entry,
        workspacePath: normWs,
        createdAt: entry.createdAt || existingMatch?.createdAt || new Date().toISOString(),
      })
      writeJsonAtomic(filePath, {
        ...parsed,
        schemaVersion: STATE_SCHEMA_VERSION,
        entries: filtered,
      })
    })
  }

  function removeSessionEgressRule(filter, homeDir = getHomeDir()) {
    const filePath = getSessionEgressFilePath(homeDir)
    if (!fs.existsSync(filePath)) return false
    const normWs = normalizeWorktreePath(filter.workspacePath)
    return withStateLock(filePath, () => {
      const parsed = readStateObject(filePath, { entries: [] })
      const entries = Array.isArray(parsed.entries) ? parsed.entries : []
      const nextEntries = entries.filter(item => {
        if (!isPlainObject(item)) return true
        const sameHost = String(item.host || '').toLowerCase() === String(filter.host || '').toLowerCase()
        const samePort = filter.port === undefined || Number(item.port || 443) === Number(filter.port)
        const sameWs = !normWs || normalizeWorktreePath(item.workspacePath) === normWs
        const sameSb = !filter.sandboxName || !item.sandboxName || item.sandboxName === filter.sandboxName
        return !(sameHost && samePort && sameWs && sameSb)
      })
      if (nextEntries.length !== entries.length) {
        writeJsonAtomic(filePath, {
          ...parsed,
          schemaVersion: STATE_SCHEMA_VERSION,
          entries: nextEntries,
        })
        return true
      }
      return false
    })
  }

  return {
    config,
    STATE_SCHEMA_VERSION,
    DEFAULT_SANDBOX_ENABLED,
    DEFAULT_SANDBOX_IDLE_TIMEOUT_SEC,
    getHomeDir,
    getConfigDir,
    getSandboxModeFilePath,
    getRegistryFilePath,
    getSessionEgressFilePath,
    getOrcaPolicyDir,
    normalizeWorktreePath,
    readJsonSafe,
    withStateLock,
    writeJsonAtomic,
    resolveGitWorkspaceInfo,
    getSandboxMode,
    setSandboxMode,
    setDefaultSandboxEnabled,
    setSandboxIdleTimeoutSeconds,
    readSandboxRegistryMap,
    upsertSandboxRegistryEntry,
    pruneSandboxRegistryEntry,
    readSessionEgressEntries,
    recordSessionEgressRule,
    removeSessionEgressRule,
  }
}

const defaultState = createState(AGENT_CONFIG)

export const {
  getSandboxMode,
  setSandboxMode,
  setDefaultSandboxEnabled,
  setSandboxIdleTimeoutSeconds,
  readSandboxRegistryMap,
  upsertSandboxRegistryEntry,
  pruneSandboxRegistryEntry,
  readSessionEgressEntries,
  recordSessionEgressRule,
  removeSessionEgressRule,
} = defaultState
