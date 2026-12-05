// Generated from plugin-core/ by scripts/build-plugins.ts — do not edit directly
import { execFile, execFileSync, spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { AGENT_CONFIG, normalizeAgentConfig } from './agent-config.mjs'
import { createPolicy, detectBlockedEgress, mergePolicyFiles } from './policy.mjs'
import {
  createState,
  getHomeDir,
  getOrcaPolicyDir,
  normalizeWorktreePath,
  resolveGitWorkspaceInfo,
} from './state.mjs'

const execFileAsync = promisify(execFile)

export const REQUIRED_SANDBOX_IMAGES = [
  { name: 'openshell-base:latest', role: 'Base rootfs & development toolchain' },
  { name: 'openshell-antigravity:latest', role: 'Antigravity sandbox image' },
  { name: 'openshell-claude:latest', role: 'Claude Code sandbox image' },
  { name: 'openshell-codex:latest', role: 'OpenAI Codex sandbox image' },
]

const SHARED_PRUNE_NAMES = [
  '.git',
  'node_modules',
  '.next',
  'target',
  '.venv',
  'venv',
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  '.ruff_cache',
  '.turbo',
  '.cache',
  '.orca-openshell-l7-requests',
]

export function getAugmentedEnv(homeDir = getHomeDir()) {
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
  const seen = new Set()
  const merged = []
  for (const dir of [...currentDirs, ...fallbackDirs]) {
    if (!seen.has(dir)) {
      seen.add(dir)
      merged.push(dir)
    }
  }
  return { ...process.env, PATH: merged.join(path.delimiter) }
}

export function resolveBinary(name, homeDir = getHomeDir()) {
  if (name === 'openshell' && process.env.ORCA_OPENSHELL_BIN && fs.existsSync(process.env.ORCA_OPENSHELL_BIN)) {
    return process.env.ORCA_OPENSHELL_BIN
  }
  if (name === 'docker' && process.env.DOCKER_BIN && fs.existsSync(process.env.DOCKER_BIN)) {
    return process.env.DOCKER_BIN
  }
  const env = getAugmentedEnv(homeDir)
  for (const dir of env.PATH.split(path.delimiter)) {
    const candidate = path.join(dir, name)
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate
    } catch {}
  }
  return name
}

export function detectContainerRuntime(cwd = process.cwd()) {
  const norm = String(cwd || '')
  const sandboxEnv = process.env.OPENSHELL_SANDBOX_NAME || process.env.OPENSHELL_SANDBOX || ''
  const inSandboxPath = norm === '/sandbox' || norm.startsWith('/sandbox/')
  const ubuntuHome = process.env.HOME === '/home/ubuntu' && fs.existsSync('/sandbox')
  const insideContainer = Boolean(sandboxEnv || inSandboxPath || ubuntuHome)
  let containerProjectRoot = null
  if (inSandboxPath) {
    const parts = norm.split('/').filter(Boolean)
    if (parts.length >= 2) containerProjectRoot = `/${parts[0]}/${parts[1]}`
  }
  return {
    insideContainer,
    sandboxName: sandboxEnv || null,
    containerProjectRoot,
  }
}

async function runCmdAsync(bin, args, opts = {}) {
  try {
    const { stdout, stderr } = await execFileAsync(bin, args, {
      encoding: 'utf8',
      timeout: opts.timeoutMs ?? 3000,
      maxBuffer: 8 * 1024 * 1024,
      env: opts.env,
    })
    return { ok: true, stdout: stdout || '', stderr: stderr || '' }
  } catch (err) {
    return {
      ok: false,
      stdout: typeof err?.stdout === 'string' ? err.stdout : '',
      stderr: typeof err?.stderr === 'string' ? err.stderr : err?.message || String(err),
    }
  }
}

function inferAgentFromName(name) {
  const lower = String(name || '').toLowerCase()
  if (lower.startsWith('claude') || lower.includes('-claude')) return 'claude'
  if (lower.startsWith('codex') || lower.includes('-codex')) return 'codex'
  if (lower.startsWith('agy') || lower.startsWith('antigravity') || lower.includes('-agy')) return 'antigravity'
  if (lower.startsWith('paseo') || lower.includes('-paseo')) return 'paseo'
  return 'openshell'
}

export function parseSandboxListJson(raw) {
  const trimmed = String(raw || '').trim()
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed)
      if (Array.isArray(parsed.sandboxes)) {
        return parsed.sandboxes
          .filter(s => typeof s?.name === 'string' && s.name)
          .map(s => ({
            name: s.name,
            phase: String(s.phase || 'Unknown'),
            createdAt: String(s.created_at || ''),
            agent: inferAgentFromName(s.name),
          }))
      }
    } catch {}
  }
  return trimmed
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(l => l && !l.startsWith('NAME') && !l.startsWith('No sandboxes'))
    .map(line => {
      const parts = line.split(/\s{2,}/)
      const name = parts[0] || line.split(/\s+/)[0] || ''
      return {
        name,
        createdAt: parts[1] || '',
        phase: parts[2] || 'Unknown',
        agent: inferAgentFromName(name),
      }
    })
}

export async function inspectDockerImages({ homeDir = getHomeDir(), env = getAugmentedEnv(homeDir) } = {}) {
  const dockerBin = resolveBinary('docker', homeDir)
  const res = await runCmdAsync(
    dockerBin,
    ['images', '--format', '{{.Repository}}:{{.Tag}}\t{{.Size}}'],
    { env, timeoutMs: 3500 }
  )
  if (!res.ok) {
    return {
      dockerAvailable: false,
      allPresent: false,
      missingImages: REQUIRED_SANDBOX_IMAGES.map(i => i.name),
      images: REQUIRED_SANDBOX_IMAGES.map(i => ({ ...i, present: false })),
      error: res.stderr.trim() || 'Docker daemon unavailable',
    }
  }
  const presentMap = new Map()
  for (const line of res.stdout.split(/\r?\n/)) {
    const [name, size] = line.trim().split('\t')
    if (name && name !== '<none>:<none>') presentMap.set(name, size || '')
  }
  const images = REQUIRED_SANDBOX_IMAGES.map(req => ({
    name: req.name,
    role: req.role,
    present: presentMap.has(req.name),
    size: presentMap.get(req.name) || undefined,
  }))
  const missingImages = images.filter(i => !i.present).map(i => i.name)
  return {
    dockerAvailable: true,
    allPresent: missingImages.length === 0,
    missingImages,
    images,
  }
}

function shellQuote(s) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`
}

function isSshControlAlive(sockPath, cfgPath, sshHost) {
  if (!fs.existsSync(sockPath) || !fs.existsSync(cfgPath)) return false
  try {
    execFileSync('ssh', ['-S', sockPath, '-F', cfgPath, '-O', 'check', sshHost], {
      stdio: ['ignore', 'ignore', 'ignore'],
      timeout: 2000,
    })
    return true
  } catch {
    return false
  }
}

function buildFindPruneArgs() {
  const args = ['(']
  SHARED_PRUNE_NAMES.forEach((name, idx) => {
    if (idx > 0) args.push('-o')
    args.push('-name', name)
  })
  args.push(')', '-prune')
  return args
}

function syncHostDeltaToSandbox(workspaceRoot, containerRoot, ctrl, isNewSandbox) {
  const stampFile = path.join(ctrl.ctrlDir, 'sync.stamp')
  if (!fs.existsSync(stampFile)) {
    fs.writeFileSync(stampFile, '')
    if (isNewSandbox) return
  }
  try {
    const findOut = execFileSync(
      'find',
      ['.', ...buildFindPruneArgs(), '-o', '-type', 'f', '-newer', stampFile, '-print'],
      { cwd: workspaceRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 4000 }
    ).trim()
    if (!findOut) return
    const files = findOut.split(/\r?\n/).filter(Boolean)
    if (files.length === 0) return

    const listFile = path.join(ctrl.ctrlDir, `up-${process.pid}.list`)
    fs.writeFileSync(listFile, files.join('\n') + '\n')
    try {
      const tarBuf = execFileSync('tar', ['-cf', '-', '-C', workspaceRoot, '-T', listFile], {
        stdio: ['ignore', 'pipe', 'ignore'],
        maxBuffer: 64 * 1024 * 1024,
        timeout: 10000,
      })
      execFileSync(
        'ssh',
        ['-T', '-S', ctrl.sockPath, '-F', ctrl.cfgPath, ctrl.sshHost, `tar -xf - -C ${shellQuote(containerRoot)}`],
        { input: tarBuf, stdio: ['pipe', 'ignore', 'ignore'], timeout: 15000 }
      )
    } finally {
      try { fs.unlinkSync(listFile) } catch {}
    }
  } catch {}
}

function runRemoteBash(ctrl, containerCwd, containerRoot, commandLine, timeoutMs) {
  return new Promise(resolve => {
    const remoteScript = [
      `cd ${shellQuote(containerCwd)} 2>/dev/null || cd ${shellQuote(containerRoot)}`,
      `export HOME=/home/ubuntu USER=ubuntu LOGNAME=ubuntu TERM=dumb PAGER=cat GIT_PAGER=cat`,
      `export PATH="/sandbox/.orca-delegate/bin:/usr/local/go/bin:/home/ubuntu/go/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"`,
      `bash -c ${shellQuote(commandLine)}`,
    ].join('\n')

    const stdoutChunks = []
    const stderrChunks = []
    const child = spawn(
      'ssh',
      ['-T', '-S', ctrl.sockPath, '-F', ctrl.cfgPath, ctrl.sshHost, remoteScript],
      { stdio: ['ignore', 'pipe', 'pipe'] }
    )
    let timedOut = false
    const timer = timeoutMs
      ? setTimeout(() => {
          timedOut = true
          try { child.kill('SIGTERM') } catch {}
        }, timeoutMs)
      : null

    child.stdout.on('data', chunk => stdoutChunks.push(Buffer.from(chunk)))
    child.stderr.on('data', chunk => stderrChunks.push(Buffer.from(chunk)))
    child.on('close', code => {
      if (timer) clearTimeout(timer)
      const stdout = Buffer.concat(stdoutChunks).toString('utf8')
      const stderr = Buffer.concat(stderrChunks).toString('utf8')
      resolve({
        exitCode: timedOut ? 124 : code ?? 1,
        stdout,
        stderr: timedOut ? `${stderr}\nCommand timed out after ${timeoutMs}ms.`.trim() : stderr,
      })
    })
    child.on('error', err => {
      if (timer) clearTimeout(timer)
      resolve({ exitCode: 1, stdout: '', stderr: err?.message || String(err) })
    })
  })
}

/** Create parameterized sandbox helpers bound to an agent config. */
export function createSandbox(rawConfig = AGENT_CONFIG) {
  const config = normalizeAgentConfig(rawConfig)
  const state = createState(config)
  const policy = createPolicy(config)

  function resolveDefaultSandboxImage() {
    if (config.sandboxImageEnvVar && process.env[config.sandboxImageEnvVar]) {
      return process.env[config.sandboxImageEnvVar]
    }
    return config.defaultSandboxImage
  }

  async function runDoctorChecks({ homeDir = getHomeDir(), cwd = process.cwd() } = {}) {
    const env = getAugmentedEnv(homeDir)
    const runtime = detectContainerRuntime(cwd)
    if (runtime.insideContainer) {
      return {
        ok: true,
        insideContainer: true,
        checks: [
          { id: 'container', label: 'Runtime Environment', status: 'pass', detail: 'Inside active OpenShell sandbox (/sandbox).' },
        ],
      }
    }

    const openshellBin = resolveBinary('openshell', homeDir)
    const binDir = path.join(homeDir, '.local', 'bin')
    const [cliVer, gwInfo, images] = await Promise.all([
      runCmdAsync(openshellBin, ['--version'], { env, timeoutMs: 2500 }),
      runCmdAsync(openshellBin, ['gateway', 'info'], { env, timeoutMs: 3500 }),
      inspectDockerImages({ homeDir, env }),
    ])

    const gatewayHealthy = gwInfo.ok && /healthy|endpoint|openshell/i.test(`${gwInfo.stdout}\n${gwInfo.stderr}`)
    const wrappers = ['agent-box', 'claude-box', 'codex-box', 'agy-box'].map(name => ({
      name,
      present: fs.existsSync(path.join(binDir, name)),
      path: path.join(binDir, name),
    }))
    const policyPaths = [
      path.join(getOrcaPolicyDir(homeDir), config.primaryPolicyJson),
      ...config.doctorPolicyYaml.map(yamlName => path.join(homeDir, '.agents', 'policies', yamlName)),
    ]
    const policies = policyPaths.map(p => ({ name: path.basename(p), path: p, present: fs.existsSync(p) }))

    const checks = [
      {
        id: 'openshell-cli',
        label: 'OpenShell CLI',
        status: cliVer.ok ? 'pass' : 'fail',
        detail: cliVer.ok ? cliVer.stdout.trim().split('\n')[0] : 'openshell CLI not found in PATH',
      },
      {
        id: 'openshell-gateway',
        label: 'OpenShell Gateway',
        status: gatewayHealthy ? 'pass' : 'fail',
        detail: gatewayHealthy
          ? gwInfo.stdout.split('\n').filter(Boolean).slice(0, 3).join(' · ')
          : (gwInfo.stderr || 'Gateway unreachable').replace(/^Error:\s*×?\s*/i, '').trim().split('\n')[0],
      },
      {
        id: 'docker-images',
        label: 'Docker Sandbox Images',
        status: images.dockerAvailable && images.allPresent ? 'pass' : 'fail',
        detail: !images.dockerAvailable
          ? images.error
          : images.allPresent
            ? `All ${images.images.length} images ready`
            : `Missing: ${images.missingImages.join(', ')}`,
      },
      {
        id: 'wrappers',
        label: 'Host Bridge Wrappers (~/.local/bin)',
        status: wrappers.every(w => w.present) ? 'pass' : 'warn',
        detail: `${wrappers.filter(w => w.present).length}/${wrappers.length} wrappers installed`,
      },
      {
        id: 'policies',
        label: 'Baseline Agent Policies',
        status: policies.some(p => p.present) ? 'pass' : 'warn',
        detail: `${policies.filter(p => p.present).length}/${policies.length} global policy files present`,
      },
    ]

    return {
      ok: cliVer.ok && gatewayHealthy && images.dockerAvailable && images.allPresent,
      insideContainer: false,
      checks,
      images,
      wrappers,
      policies,
    }
  }

  function deterministicSandboxName(workspacePath) {
    const normWs = normalizeWorktreePath(workspacePath)
    const base = (path.basename(normWs) || 'ws')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 14) || 'ws'
    const hash = crypto.createHash('sha1').update(normWs).digest('hex').slice(0, 6)
    return `${config.sandboxPrefix}-${base}-${hash}`
  }

  function matchSandboxesForWorkspace(allSandboxes, workspacePath, homeDir = getHomeDir()) {
    const normWs = normalizeWorktreePath(workspacePath)
    const projName = path.basename(normWs) || 'workspace'
    const slugPrefix = projName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 16) || 'ws'
    const deterministicName = deterministicSandboxName(normWs)
    const reg = state.readSandboxRegistryMap(homeDir)

    const matched = []
    for (const sb of allSandboxes) {
      const entry = reg[sb.name]
      if (entry?.workspacePath && normalizeWorktreePath(entry.workspacePath) === normWs) {
        matched.push({ ...sb, projectName: entry.projectName || projName, workspacePath: normWs, agent: entry.agent || sb.agent })
        continue
      }
      if (sb.name === deterministicName || (sb.name.startsWith(`${config.sandboxPrefix}-${slugPrefix}`) && !entry?.workspacePath)) {
        matched.push({ ...sb, projectName: projName, workspacePath: normWs })
      }
    }
    return matched.sort((a, b) => {
      const aPreferred = a.agent === config.agent ? 0 : 1
      const bPreferred = b.agent === config.agent ? 0 : 1
      if (aPreferred !== bPreferred) return aPreferred - bPreferred
      const aReady = a.phase.toLowerCase() === 'ready' ? 0 : 1
      const bReady = b.phase.toLowerCase() === 'ready' ? 0 : 1
      return aReady - bReady
    })
  }

  async function inspectFullEnvironment({
    cwd = process.cwd(),
    fallbackDefault = false,
    includeDoctor = config.defaultIncludeDoctor,
  } = {}) {
    const homeDir = getHomeDir()
    const runtime = detectContainerRuntime(cwd)
    const workspacePath = runtime.insideContainer
      ? runtime.containerProjectRoot || normalizeWorktreePath(cwd)
      : resolveGitWorkspaceInfo(cwd).projectRoot
    const projectName = path.basename(workspacePath) || 'workspace'

    const mode = state.getSandboxMode({ workspacePath, fallbackDefault, homeDir })
    const env = getAugmentedEnv(homeDir)
    const openshellBin = resolveBinary('openshell', homeDir)

    let allSandboxes = []
    let doctor = null
    let images = null

    if (!runtime.insideContainer) {
      const [sbRes, docOrImg] = await Promise.all([
        runCmdAsync(openshellBin, ['sandbox', 'list', '-o', 'json'], { env, timeoutMs: 2500 }),
        includeDoctor ? runDoctorChecks({ homeDir, cwd }) : inspectDockerImages({ homeDir, env }),
      ])
      if (sbRes.ok) allSandboxes = parseSandboxListJson(sbRes.stdout)
      if (includeDoctor) {
        doctor = docOrImg
        images = doctor?.images || null
      } else {
        images = docOrImg
      }
    }

    const activeSandboxes = runtime.insideContainer
      ? (runtime.sandboxName ? [{ name: runtime.sandboxName, phase: 'Ready', agent: config.agent, projectName, workspacePath }] : [])
      : matchSandboxesForWorkspace(allSandboxes, workspacePath, homeDir)

    const policyReport = policy.collectPolicyInspection({ workspacePath, activeSandboxes, homeDir })

    return {
      insideContainer: runtime.insideContainer,
      containerSandboxName: runtime.sandboxName,
      workspacePath,
      projectName,
      sandboxEnabled: runtime.insideContainer ? true : mode.enabled,
      defaultSandboxEnabled: mode.defaultEnabled,
      sandboxInheritedFrom: mode.inheritedFrom,
      idleTimeoutSeconds: mode.idleTimeoutSeconds,
      activeSandboxes,
      allSandboxesCount: allSandboxes.length,
      images,
      doctor,
      ...policyReport,
    }
  }

  async function performSandboxAction({ action, sandboxName, homeDir = getHomeDir() }) {
    const allowed = new Set(['pause', 'resume', 'delete'])
    if (!allowed.has(action)) return { ok: false, message: `Unsupported sandbox action '${action}'.` }
    if (!sandboxName) return { ok: false, message: 'No sandbox name provided.' }
    const env = getAugmentedEnv(homeDir)
    const openshellBin = resolveBinary('openshell', homeDir)
    const res = await runCmdAsync(openshellBin, ['sandbox', action, sandboxName], { env, timeoutMs: 25000 })
    if (!res.ok) return { ok: false, message: res.stderr.trim() || res.stdout.trim() || `openshell sandbox ${action} failed` }
    if (action === 'delete') state.pruneSandboxRegistryEntry(sandboxName, homeDir)
    return { ok: true, message: `Sandbox ${sandboxName}: ${action} completed.` }
  }

  function getCtrlDir(sandboxName) {
    return path.join(os.tmpdir(), config.ctrlDirName, sandboxName)
  }

  function ensureSshControlMaster(openshellBin, sandboxName, env) {
    const ctrlDir = getCtrlDir(sandboxName)
    fs.mkdirSync(ctrlDir, { recursive: true, mode: 0o700 })
    const cfgPath = path.join(ctrlDir, 'ssh.cfg')
    const sockPath = path.join(ctrlDir, 'ctrl.sock')

    let sshHost = `openshell-${sandboxName}`
    if (!fs.existsSync(cfgPath)) {
      const cfgOut = execFileSync(openshellBin, ['sandbox', 'ssh-config', sandboxName], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 8000,
        env,
      })
      fs.writeFileSync(cfgPath, cfgOut, { mode: 0o600 })
    }
    const hostMatch = /^\s*Host\s+(\S+)/m.exec(fs.readFileSync(cfgPath, 'utf8'))
    if (hostMatch?.[1]) sshHost = hostMatch[1]

    if (!isSshControlAlive(sockPath, cfgPath, sshHost)) {
      const cfgOut = execFileSync(openshellBin, ['sandbox', 'ssh-config', sandboxName], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 8000,
        env,
      })
      fs.writeFileSync(cfgPath, cfgOut, { mode: 0o600 })
      const m2 = /^\s*Host\s+(\S+)/m.exec(cfgOut)
      if (m2?.[1]) sshHost = m2[1]
      if (fs.existsSync(sockPath)) {
        try { fs.unlinkSync(sockPath) } catch {}
      }
      execFileSync(
        'ssh',
        ['-fN', '-M', '-S', sockPath, '-o', 'ControlPersist=300', '-F', cfgPath, sshHost],
        { stdio: ['ignore', 'ignore', 'pipe'], timeout: 10000, env }
      )
    }

    return { ctrlDir, cfgPath, sockPath, sshHost }
  }

  function syncSandboxDeltaToHost(workspaceRoot, containerRoot, ctrl, startEpochSec) {
    const pruneExpr = SHARED_PRUNE_NAMES.map(n => `-name ${shellQuote(n)}`).join(' -o ')
    const marker = `/tmp/${config.syncMarkerPrefix}-${process.pid}`
    const remoteCmd = [
      `touch -d @${Math.max(0, startEpochSec - 1)} ${marker}`,
      `FILES=$(cd ${shellQuote(containerRoot)} && find . \\( ${pruneExpr} \\) -prune -o -type f -newer ${marker} -print)`,
      `rm -f ${marker}`,
      `if [ -n "$FILES" ]; then echo "$FILES" | tar -cf - -C ${shellQuote(containerRoot)} -T -; fi`,
    ].join(' && ')
    try {
      const tarBuf = execFileSync(
        'ssh',
        ['-T', '-S', ctrl.sockPath, '-F', ctrl.cfgPath, ctrl.sshHost, remoteCmd],
        { stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024, timeout: 12000 }
      )
      if (tarBuf && tarBuf.length > 0) {
        execFileSync('tar', ['-xf', '-', '-C', workspaceRoot], {
          input: tarBuf,
          stdio: ['pipe', 'ignore', 'ignore'],
          timeout: 10000,
        })
      }
    } catch {}
    try {
      fs.writeFileSync(path.join(ctrl.ctrlDir, 'sync.stamp'), '')
    } catch {}
  }

  function ensureSandboxForWorkspace({
    workspaceRoot,
    projectName,
    sandboxImage = resolveDefaultSandboxImage(),
    homeDir = getHomeDir(),
  }) {
    const env = getAugmentedEnv(homeDir)
    const openshellBin = resolveBinary('openshell', homeDir)
    const listOut = execFileSync(openshellBin, ['sandbox', 'list', '-o', 'json'], {
      encoding: 'utf8',
      timeout: 4000,
      stdio: ['ignore', 'pipe', 'pipe'],
      env,
    })
    const all = parseSandboxListJson(listOut)
    const matched = matchSandboxesForWorkspace(all, workspaceRoot, homeDir)

    if (matched.length > 0) {
      const chosen = matched[0]
      if (chosen.phase.toLowerCase() === 'paused') {
        execFileSync(openshellBin, ['sandbox', 'resume', chosen.name], {
          stdio: ['ignore', 'ignore', 'pipe'],
          timeout: 25000,
          env,
        })
      }
      state.upsertSandboxRegistryEntry(
        { sandboxName: chosen.name, agent: chosen.agent || config.agent, workspacePath: workspaceRoot, projectName },
        homeDir
      )
      return { sandboxName: chosen.name, isNew: false }
    }

    const sbName = deterministicSandboxName(workspaceRoot)
    const policyInfo = policy.collectPolicyInspection({ workspacePath: workspaceRoot, homeDir })
    const sessionEntries = state.readSessionEgressEntries(homeDir).filter(
      e => !e.workspacePath || normalizeWorktreePath(e.workspacePath) === workspaceRoot
    )
    const mergedPolicy = mergePolicyFiles(policyInfo.policyFiles, sessionEntries)

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `${config.sandboxPrefix}-openshell-${sbName}-`))
    const policyPath = path.join(tmpDir, 'policy.json')
    fs.writeFileSync(policyPath, JSON.stringify(mergedPolicy, null, 2), { mode: 0o600 })

    const providers = []
    try {
      const provOut = execFileSync(openshellBin, ['provider', 'list'], {
        encoding: 'utf8',
        timeout: 3000,
        stdio: ['ignore', 'pipe', 'ignore'],
        env,
      })
      for (const prov of config.providers) {
        const escaped = prov.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        if (new RegExp(`\\b${escaped}\\b`).test(provOut)) {
          providers.push(prov)
        }
      }
    } catch {}

    const args = [
      'sandbox', 'create',
      '--name', sbName,
      '--from', sandboxImage || resolveDefaultSandboxImage(),
      '--policy', policyPath,
      '--upload', `${workspaceRoot}:/sandbox/${projectName}`,
      '--detach',
    ]
    for (const p of providers) args.push('--provider', p)

    try {
      execFileSync(openshellBin, args, {
        encoding: 'utf8',
        stdio: ['ignore', 'ignore', 'pipe'],
        timeout: 60000,
        env,
      })
    } finally {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch {}
    }

    state.upsertSandboxRegistryEntry(
      { sandboxName: sbName, agent: config.agent, workspacePath: workspaceRoot, projectName },
      homeDir
    )
    return { sandboxName: sbName, isNew: true }
  }

  async function execCommandInSandbox({
    command,
    cwd = process.cwd(),
    timeoutMs = 120000,
    sandboxImage = resolveDefaultSandboxImage(),
    homeDir = getHomeDir(),
  }) {
    const workspaceRoot = resolveGitWorkspaceInfo(cwd).projectRoot
    const projectName = path.basename(workspaceRoot) || 'workspace'
    const containerRoot = `/sandbox/${projectName}`
    const normCwd = normalizeWorktreePath(cwd)
    const relCwd = normCwd === workspaceRoot
      ? ''
      : normCwd.startsWith(`${workspaceRoot}${path.sep}`)
        ? normCwd.slice(workspaceRoot.length + 1).split(path.sep).join('/')
        : ''
    const containerCwd = relCwd ? `${containerRoot}/${relCwd}` : containerRoot

    const env = getAugmentedEnv(homeDir)
    const openshellBin = resolveBinary('openshell', homeDir)

    const { sandboxName, isNew } = ensureSandboxForWorkspace({
      workspaceRoot,
      projectName,
      sandboxImage,
      homeDir,
    })
    const ctrl = ensureSshControlMaster(openshellBin, sandboxName, env)
    syncHostDeltaToSandbox(workspaceRoot, containerRoot, ctrl, isNew)

    const startEpochSec = Math.floor(Date.now() / 1000)
    const res = await runRemoteBash(ctrl, containerCwd, containerRoot, command, timeoutMs)
    syncSandboxDeltaToHost(workspaceRoot, containerRoot, ctrl, startEpochSec)

    const blockedEgress = detectBlockedEgress(command, res.exitCode, res.stdout, res.stderr)
    return {
      sandboxName,
      workspacePath: workspaceRoot,
      containerCwd,
      exitCode: res.exitCode,
      stdout: res.stdout,
      stderr: res.stderr,
      blockedEgress,
    }
  }

  async function runTestCommand({ command, cwd = process.cwd(), mode = 'auto', sandboxImage = resolveDefaultSandboxImage() }) {
    const runtime = detectContainerRuntime(cwd)
    if (runtime.insideContainer || mode === 'host') {
      const start = Date.now()
      try {
        const { stdout, stderr } = await execFileAsync('bash', ['-c', command], {
          cwd,
          encoding: 'utf8',
          timeout: 45000,
          maxBuffer: 4 * 1024 * 1024,
        })
        return {
          exitCode: 0,
          stdout: stdout || '',
          stderr: stderr || '',
          durationMs: Date.now() - start,
          sandboxName: runtime.sandboxName || 'host',
          blockedEgress: null,
        }
      } catch (err) {
        const stdout = typeof err?.stdout === 'string' ? err.stdout : ''
        const stderr = typeof err?.stderr === 'string' ? err.stderr : err?.message || String(err)
        return {
          exitCode: typeof err?.code === 'number' ? err.code : 1,
          stdout,
          stderr,
          durationMs: Date.now() - start,
          sandboxName: runtime.sandboxName || 'host',
          blockedEgress: runtime.insideContainer ? detectBlockedEgress(command, 1, stdout, stderr) : null,
        }
      }
    }
    const start = Date.now()
    const out = await execCommandInSandbox({ command, cwd, timeoutMs: 45000, sandboxImage })
    return { ...out, durationMs: Date.now() - start }
  }

  return {
    config,
    REQUIRED_SANDBOX_IMAGES,
    getAugmentedEnv,
    resolveBinary,
    detectContainerRuntime,
    parseSandboxListJson,
    inspectDockerImages,
    runDoctorChecks,
    matchSandboxesForWorkspace,
    deterministicSandboxName,
    inspectFullEnvironment,
    performSandboxAction,
    execCommandInSandbox,
    execBashInSandbox: execCommandInSandbox,
    runTestCommand,
  }
}

const defaultSandbox = createSandbox(AGENT_CONFIG)

export const {
  runDoctorChecks,
  matchSandboxesForWorkspace,
  deterministicSandboxName,
  inspectFullEnvironment,
  performSandboxAction,
  execCommandInSandbox,
  execBashInSandbox,
  runTestCommand,
} = defaultSandbox
