// Generated from plugin-core/ by scripts/build-plugins.ts — do not edit directly
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { AGENT_CONFIG, normalizeAgentConfig } from './agent-config.mjs'
import {
  createState,
  getHomeDir,
  getOrcaPolicyDir,
  normalizeWorktreePath,
  readJsonSafe,
  withStateLock,
  writeJsonAtomic,
} from './state.mjs'

export const DEFAULT_L7_WILDCARD_BINARIES = [
  '/usr/bin/curl',
  '/usr/bin/git',
  '/usr/local/bin/node',
  '/usr/bin/python3',
  '/usr/bin/gh',
]

const SENSITIVE_QUERY_PARAM_RE =
  /([?&])(token|key|api_key|apikey|secret|password|passwd|access_token|auth|sig|signature|x-amz-signature|x-amz-credential|x-amz-security-token|credential|client_secret|refresh_token)=([^&\s"'`#<>]+)/gi

const SENSITIVE_HEADER_NAME_RE =
  /^(?:authorization|proxy-authorization|cookie|set-cookie|x-api-key|api-key|apikey|private-token)$|(?:auth|token|key|secret|pass|cookie|credential|sig)/i

function redactHeaderFlagValue(headerName, rawValue) {
  const val = String(rawValue || '').trim()
  if (/^Bearer\s+/i.test(val)) return `${headerName}: Bearer [REDACTED]`
  if (/^Basic\s+/i.test(val)) return `${headerName}: Basic [REDACTED]`
  return `${headerName}: [REDACTED]`
}

/** Scrub credentials, auth headers, sensitive query params, and known tokens from text. */
export function redactSecrets(text) {
  if (text === null || text === undefined) return ''
  let out = String(text)
  if (!out) return ''

  // Embedded URL credentials (scheme://user:pass@host or scheme://:pass@host)
  out = out.replace(
    /([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)(?:[^/\s:@"'`]+:[^/\s@"'`]*|:[^/\s@"'`]+)@/g,
    '$1[REDACTED]@'
  )

  // Sensitive URL query parameters (preserve parameter names)
  out = out.replace(SENSITIVE_QUERY_PARAM_RE, '$1$2=[REDACTED]')

  // CLI user credential flags (-u user:pass, --user user:pass)
  out = out.replace(
    /(^|\s)(--user(?:\s+|=))(?:"[^"]*"|'[^']*'|[^\s"']+)/g,
    '$1$2[REDACTED]'
  )
  out = out.replace(
    /(^|\s)(-u\s+)(?:"[^":]*:[^"]*"|'[^':]*:[^']*'|[^\s"']*:[^\s"']*)/g,
    '$1$2[REDACTED]'
  )

  // CLI header flags (-H "Authorization: ...", --header '...')
  out = out.replace(
    /(^|\s)(-H|--header)((?:\s+|=)")([A-Za-z0-9-]+)\s*:\s*([^"\r\n]*)"/g,
    (match, prefix, flag, sep, headerName, headerVal) =>
      SENSITIVE_HEADER_NAME_RE.test(headerName)
        ? `${prefix}${flag}${sep}${redactHeaderFlagValue(headerName, headerVal)}"`
        : match
  )
  out = out.replace(
    /(^|\s)(-H|--header)((?:\s+|=)')([A-Za-z0-9-]+)\s*:\s*([^'\r\n]*)'/g,
    (match, prefix, flag, sep, headerName, headerVal) =>
      SENSITIVE_HEADER_NAME_RE.test(headerName)
        ? `${prefix}${flag}${sep}${redactHeaderFlagValue(headerName, headerVal)}'`
        : match
  )
  out = out.replace(
    /(^|\s)(-H\s+|--header(?:\s+|=))([A-Za-z0-9-]+):([^\s"']+)/g,
    (match, prefix, flag, headerName, headerVal) =>
      SENSITIVE_HEADER_NAME_RE.test(headerName)
        ? `${prefix}${flag}${headerName}:[REDACTED]`
        : match
  )

  // Authorization headers and Bearer / Basic schemes
  out = out.replace(
    /(Authorization\s*:\s*)(?:(Bearer|Basic)\s+([^\s"'`<>]+)|(?!Bearer\b|Basic\b)([^\r\n"'`<>]+))/gi,
    (_, prefix, scheme) => (scheme ? `${prefix}${scheme} [REDACTED]` : `${prefix}[REDACTED]`)
  )
  out = out.replace(/\b(Bearer)\s+([^\s"'`<>]+)/gi, '$1 [REDACTED]')
  out = out.replace(/\b(Basic)\s+([A-Za-z0-9+/=_-]{4,}|\[REDACTED\])/gi, '$1 [REDACTED]')

  // Well-known token shapes
  out = out.replace(/\bgithub_pat_[A-Za-z0-9_]{4,}/g, '[REDACTED]')
  out = out.replace(/\bgh[pousr]_[A-Za-z0-9_]{4,}/g, '[REDACTED]')
  out = out.replace(/\bsk-ant-[A-Za-z0-9_-]{4,}/g, '[REDACTED]')
  out = out.replace(/\bsk-[A-Za-z0-9_-]{6,}/g, '[REDACTED]')
  out = out.replace(/\bxox[baprs]-[A-Za-z0-9-]{4,}/g, '[REDACTED]')
  out = out.replace(/\bAKIA[A-Za-z0-9]{4,}/g, '[REDACTED]')

  return out
}

export function parseOpenShellPolicyFile(filePath) {
  const result = { readOnly: [], readWrite: [], endpoints: [], landlock: undefined, includeWorkdir: undefined }
  if (!filePath || !fs.existsSync(filePath)) return result
  let content = ''
  try {
    content = fs.readFileSync(filePath, 'utf8')
  } catch {
    return result
  }
  const sourceLabel = path.basename(filePath)

  if (filePath.endsWith('.json')) {
    try {
      const parsed = JSON.parse(content)
      if (parsed.landlock?.compatibility) result.landlock = String(parsed.landlock.compatibility)
      if (typeof parsed.filesystem_policy?.include_workdir === 'boolean') {
        result.includeWorkdir = parsed.filesystem_policy.include_workdir
      }
      if (Array.isArray(parsed.filesystem_policy?.read_only)) {
        result.readOnly.push(...parsed.filesystem_policy.read_only.map(String))
      }
      if (Array.isArray(parsed.filesystem_policy?.read_write)) {
        result.readWrite.push(...parsed.filesystem_policy.read_write.map(String))
      }
      if (parsed.network_policies && typeof parsed.network_policies === 'object') {
        for (const [policyKey, netPol] of Object.entries(parsed.network_policies)) {
          const binaries = Array.isArray(netPol?.binaries)
            ? netPol.binaries.map(b => (typeof b === 'string' ? b : b?.path)).filter(Boolean)
            : []
          for (const ep of netPol?.endpoints ?? []) {
            if (!ep?.host) continue
            const l7Rules = []
            for (const r of ep?.rules ?? []) {
              if (r?.allow?.method || r?.allow?.path) {
                l7Rules.push({
                  action: 'allow',
                  method: String(r.allow.method || '*'),
                  path: String(r.allow.path || '/**'),
                })
              }
            }
            for (const d of ep?.deny_rules ?? []) {
              if (d?.method || d?.path) {
                l7Rules.push({
                  action: 'deny',
                  method: String(d.method || '*'),
                  path: String(d.path || '/**'),
                })
              }
            }
            result.endpoints.push({
              policyName: netPol?.name || policyKey,
              source: sourceLabel,
              sourcePath: filePath,
              host: String(ep.host),
              port: Number(ep.port || 443),
              protocol: String(ep.protocol || 'rest'),
              access: String(ep.access || (l7Rules.length > 0 ? 'l7-rules' : 'read-write')),
              enforcement: String(ep.enforcement || 'enforce'),
              binaries,
              l7Rules,
            })
          }
        }
      }
      return result
    } catch {
      return result
    }
  }

  let section = 'none'
  let currentNetPolicy = 'custom'
  let currentEndpoint = null
  const flushEndpoint = () => {
    if (currentEndpoint?.host) {
      result.endpoints.push({
        policyName: currentNetPolicy,
        source: sourceLabel,
        sourcePath: filePath,
        host: currentEndpoint.host,
        port: currentEndpoint.port ?? 443,
        protocol: currentEndpoint.protocol ?? 'rest',
        access: currentEndpoint.access ?? 'read-write',
        enforcement: currentEndpoint.enforcement ?? 'enforce',
        binaries: currentEndpoint.binaries ?? [],
        l7Rules: [],
      })
    }
    currentEndpoint = null
  }

  for (const rawLine of content.split(/\r?\n/)) {
    const trimmed = rawLine.replace(/#.*$/, '').trim()
    if (!trimmed) continue
    const indent = rawLine.search(/\S/)
    if (trimmed.startsWith('compatibility:')) {
      result.landlock = trimmed.split(':')[1]?.trim()
    } else if (trimmed.startsWith('include_workdir:')) {
      result.includeWorkdir = trimmed.split(':')[1]?.trim() === 'true'
    } else if (trimmed === 'read_only:') {
      flushEndpoint()
      section = 'fs_ro'
    } else if (trimmed === 'read_write:') {
      flushEndpoint()
      section = 'fs_rw'
    } else if (trimmed === 'network_policies:') {
      flushEndpoint()
      section = 'net'
    } else if (trimmed === 'network_middlewares:' || trimmed === 'landlock:' || trimmed === 'filesystem_policy:') {
      flushEndpoint()
      if (trimmed !== 'filesystem_policy:') section = 'none'
    } else if (section === 'fs_ro' && trimmed.startsWith('- ')) {
      result.readOnly.push(trimmed.slice(2).trim())
    } else if (section === 'fs_rw' && trimmed.startsWith('- ')) {
      result.readWrite.push(trimmed.slice(2).trim())
    } else if (section === 'net') {
      if (indent === 2 && trimmed.endsWith(':')) {
        flushEndpoint()
        currentNetPolicy = trimmed.slice(0, -1).trim()
      } else if (trimmed.startsWith('- host:')) {
        flushEndpoint()
        currentEndpoint = { host: trimmed.slice('- host:'.length).trim() }
      } else if (currentEndpoint) {
        if (trimmed.startsWith('port:')) currentEndpoint.port = Number(trimmed.slice('port:'.length).trim()) || 443
        else if (trimmed.startsWith('protocol:')) currentEndpoint.protocol = trimmed.slice('protocol:'.length).trim()
        else if (trimmed.startsWith('access:')) currentEndpoint.access = trimmed.slice('access:'.length).trim()
        else if (trimmed.startsWith('enforcement:')) currentEndpoint.enforcement = trimmed.slice('enforcement:'.length).trim()
      }
    }
  }
  flushEndpoint()
  return result
}

export function parsePermissionYaml(content, sourceFile, scope) {
  let name = path.basename(sourceFile, path.extname(sourceFile))
  let description = ''
  let currentList = null
  const rules = []

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim()
    if (!line) continue
    const nameMatch = /^name:\s*(.+)$/.exec(line)
    if (nameMatch) {
      name = nameMatch[1].trim().replace(/^['"]|['"]$/g, '')
      currentList = null
      continue
    }
    const descMatch = /^description:\s*(.+)$/.exec(line)
    if (descMatch) {
      description = descMatch[1].trim().replace(/^['"]|['"]$/g, '')
      currentList = null
      continue
    }
    if (/^(allow|ask|deny):\s*$/.test(line)) {
      currentList = line.replace(/:.*$/, '')
      continue
    }
    if (currentList && line.startsWith('-')) {
      const item = line.slice(1).trim().replace(/^['"]|['"]$/g, '')
      const ruleMatch = /^(\w+)\((.*)\)$/.exec(item)
      const tool = ruleMatch ? ruleMatch[1] : 'Bash'
      const pattern = ruleMatch ? ruleMatch[2].trim() : item
      rules.push({
        raw: item,
        tool,
        pattern,
        action: currentList,
        scope,
        groupName: name,
        groupDescription: description,
        sourceFile,
      })
    }
  }
  return { name, description, sourceFile, scope, rules }
}

function loadPermissionRulesFromDir(dirPath, scope) {
  if (!dirPath || !fs.existsSync(dirPath)) return []
  const out = []
  try {
    for (const file of fs.readdirSync(dirPath).sort()) {
      if (!file.endsWith('.yaml') && !file.endsWith('.yml')) continue
      const parsed = parsePermissionYaml(fs.readFileSync(path.join(dirPath, file), 'utf8'), file, scope)
      out.push(...parsed.rules)
    }
  } catch {}
  return out
}

function matchesCommandRule(command, pattern) {
  const normCmd = command.trim()
  const normPat = pattern.trim()
  if (normPat.endsWith(':*')) {
    const prefix = normPat.slice(0, -2).trim()
    return normCmd === prefix || normCmd.startsWith(`${prefix} `)
  }
  if (normPat.endsWith('*')) {
    return normCmd.startsWith(normPat.slice(0, -1))
  }
  return normCmd === normPat
}

export function detectBlockedEgress(commandLine, exitCode, stdoutText = '', stderrText = '') {
  const combined = `${stdoutText}\n${stderrText}`
  if (combined.includes('X-OpenShell-Policy:') || combined.includes('"error":"policy_denied"')) {
    const jsonMatch = /\{"binary":[^\n]*?"rule_missing":\{[^\n]*?\}\}/.exec(combined)
    if (jsonMatch) {
      try {
        const parsed = JSON.parse(jsonMatch[0])
        const rm = parsed.rule_missing || parsed
        if (rm?.host) {
          return {
            host: String(rm.host),
            port: Number(rm.port || 443),
            method: String(rm.method || 'GET').toUpperCase(),
            path: redactSecrets(String(rm.path || '/**')),
            binary: String(rm.binary || '*'),
            commandLine: redactSecrets(String(commandLine || '').trim()),
          }
        }
      } catch {}
    }
  }

  const isNetworkFailure =
    exitCode !== 0 &&
    /Failed to connect|Couldn't connect|Connection refused|Could not resolve host|X-OpenShell-Policy:|403 Forbidden|policy_denied/i.test(
      combined
    )
  if (!isNetworkFailure) return null

  const urlMatch = /(https?):\/\/([a-zA-Z0-9.-]+)(?::(\d+))?(\/[^\s"']*)?/.exec(commandLine)
  if (urlMatch && /\b(curl|wget|fetch|http|gh|npm|bun|pip|poetry|cargo|go|python3?|node)\b/.test(commandLine)) {
    const scheme = urlMatch[1].toLowerCase()
    const cleanPath = (urlMatch[4] || '/**').split('?')[0] || '/**'
    const methodMatch = /(?:-X|--request)\s+['"]?(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)['"]?/i.exec(commandLine)
    const method = methodMatch
      ? methodMatch[1].toUpperCase()
      : /\s(?:-d|--data|--data-raw|--data-binary)\s/.test(commandLine)
        ? 'POST'
        : 'GET'
    return {
      host: urlMatch[2],
      port: Number(urlMatch[3] || (scheme === 'http' ? 80 : 443)),
      method,
      path: cleanPath,
      binary: '*',
      commandLine: redactSecrets(String(commandLine || '').trim()),
    }
  }
  return null
}

export function persistL7PolicyToJsonFile({
  targetFile,
  ruleName,
  host,
  port,
  action,
  method,
  urlPath,
  effectiveBinaries,
  triggerCommand,
}) {
  withStateLock(targetFile, () => {
    const doc = readJsonSafe(targetFile, { version: 1, network_policies: {} })
    doc.version ??= 1
    doc.network_policies ??= {}

    const pol = doc.network_policies[ruleName] || {
      name: ruleName,
      binaries: effectiveBinaries.map(p => ({ path: p })),
      endpoints: [],
    }
    const bins = Array.isArray(pol.binaries) ? pol.binaries : []
    for (const b of effectiveBinaries) {
      if (!bins.some(item => item?.path === b)) bins.push({ path: b })
    }
    pol.binaries = bins

    const endpoints = Array.isArray(pol.endpoints) ? pol.endpoints : []
    let ep = endpoints.find(e => e?.host === host && Number(e?.port || 443) === port)
    if (!ep) {
      ep = { host, port, protocol: 'rest', enforcement: 'enforce' }
      endpoints.push(ep)
    }
    const safeTriggerCommand = redactSecrets(String(triggerCommand || '').trim())
    if (safeTriggerCommand) ep.trigger_command = safeTriggerCommand
    delete ep.access

    if (action === 'allow') {
      ep.rules = Array.isArray(ep.rules) ? ep.rules : []
      if (!ep.rules.some(r => r?.allow?.method === method && r?.allow?.path === urlPath)) {
        ep.rules.push({ allow: { method, path: urlPath } })
      }
    } else {
      ep.deny_rules = Array.isArray(ep.deny_rules) ? ep.deny_rules : []
      if (!ep.deny_rules.some(d => d?.method === method && d?.path === urlPath)) {
        ep.deny_rules.push({ method, path: urlPath })
      }
    }
    pol.endpoints = endpoints
    doc.network_policies[ruleName] = pol
    writeJsonAtomic(targetFile, doc)
  })
}

export function mergePolicyFiles(filePaths, extraSessionEntries = []) {
  const merged = {
    version: 1,
    filesystem_policy: {
      include_workdir: true,
      read_only: ['/bin', '/usr', '/lib', '/proc', '/etc', '/dev/urandom'],
      read_write: ['/tmp', '/dev/null'],
    },
    landlock: { compatibility: 'hard_requirement' },
    network_policies: {},
  }
  const roSet = new Set(merged.filesystem_policy.read_only)
  const rwSet = new Set(merged.filesystem_policy.read_write)

  for (const filePath of filePaths) {
    if (!filePath || !fs.existsSync(filePath)) continue
    if (filePath.endsWith('.json')) {
      const doc = readJsonSafe(filePath, {})
      if (doc.filesystem_policy) {
        if (typeof doc.filesystem_policy.include_workdir === 'boolean') {
          merged.filesystem_policy.include_workdir = doc.filesystem_policy.include_workdir
        }
        for (const p of doc.filesystem_policy.read_only || []) roSet.add(p)
        for (const p of doc.filesystem_policy.read_write || []) rwSet.add(p)
      }
      if (doc.network_policies && typeof doc.network_policies === 'object') {
        Object.assign(merged.network_policies, doc.network_policies)
      }
    } else {
      const parsed = parseOpenShellPolicyFile(filePath)
      for (const p of parsed.readOnly) roSet.add(p)
      for (const p of parsed.readWrite) rwSet.add(p)
      for (const ep of parsed.endpoints) {
        const key = `${ep.policyName}_${ep.host.replace(/[^a-zA-Z0-9]/g, '_')}`
        const bins = (ep.binaries || []).length ? ep.binaries : DEFAULT_L7_WILDCARD_BINARIES
        merged.network_policies[key] = {
          name: key,
          binaries: bins.map(p => ({ path: p })),
          endpoints: [
            {
              host: ep.host,
              port: ep.port,
              protocol: ep.protocol || 'rest',
              enforcement: ep.enforcement || 'enforce',
              access: ep.access || 'read-write',
            },
          ],
        }
      }
    }
  }

  for (const entry of extraSessionEntries) {
    const key = entry.ruleName || `session_${String(entry.host || '').replace(/[^a-zA-Z0-9]/g, '_')}`
    const bins = entry.binary && entry.binary !== '*' ? [entry.binary] : DEFAULT_L7_WILDCARD_BINARIES
    merged.network_policies[key] = {
      name: key,
      binaries: bins.map(p => ({ path: p })),
      endpoints: [
        {
          host: entry.host,
          port: Number(entry.port || 443),
          protocol: 'rest',
          enforcement: 'enforce',
          rules:
            entry.action === 'deny'
              ? []
              : [{ allow: { method: entry.method || 'GET', path: entry.path || '/**' } }],
          deny_rules:
            entry.action === 'deny'
              ? [{ method: entry.method || 'GET', path: entry.path || '/**' }]
              : [],
        },
      ],
    }
  }

  merged.filesystem_policy.read_only = [...roSet]
  merged.filesystem_policy.read_write = [...rwSet]
  return merged
}

/** Create parameterized policy helpers bound to an agent config. */
export function createPolicy(rawConfig = AGENT_CONFIG) {
  const config = normalizeAgentConfig(rawConfig)
  const state = createState(config)
  const allowedCliTools = new Set(config.cliRuleTools)

  function collectPolicyInspection({ workspacePath, activeSandboxes = [], homeDir = getHomeDir() }) {
    const normWs = normalizeWorktreePath(workspacePath)
    const orcaPolicyDir = getOrcaPolicyDir(homeDir)
    const candidateFiles = []

    for (const jsonName of config.fallbackPolicyJson) {
      const p = path.join(orcaPolicyDir, jsonName)
      if (fs.existsSync(p)) {
        candidateFiles.push(p)
        break
      }
    }
    for (const yamlName of config.fallbackPolicyYaml) {
      const p = path.join(homeDir, '.agents', 'policies', yamlName)
      if (fs.existsSync(p)) candidateFiles.push(p)
    }

    const projectPolDir = path.join(normWs, '.agents', 'policies')
    if (fs.existsSync(projectPolDir)) {
      try {
        for (const file of fs.readdirSync(projectPolDir).sort()) {
          if (file.endsWith('.json') || file.endsWith('.yaml') || file.endsWith('.yml')) {
            candidateFiles.push(path.join(projectPolDir, file))
          }
        }
      } catch {}
    }

    const readOnlySet = new Set()
    const readWriteSet = new Set()
    const endpoints = []
    let landlock = 'hard_requirement'
    let includeWorkdir = true

    for (const filePath of candidateFiles) {
      const parsed = parseOpenShellPolicyFile(filePath)
      if (parsed.landlock) landlock = parsed.landlock
      if (typeof parsed.includeWorkdir === 'boolean') includeWorkdir = parsed.includeWorkdir
      for (const ro of parsed.readOnly) readOnlySet.add(ro)
      for (const rw of parsed.readWrite) readWriteSet.add(rw)
      endpoints.push(...parsed.endpoints)
    }

    const activeNames = new Set(activeSandboxes.map(s => s.name))
    const sessionEntries = state.readSessionEgressEntries(homeDir).filter(item => {
      const sameWs = !item.workspacePath || normalizeWorktreePath(item.workspacePath) === normWs
      const sbMatch = !item.sandboxName || activeNames.size === 0 || activeNames.has(item.sandboxName)
      return sameWs && sbMatch
    })

    for (const entry of sessionEntries) {
      endpoints.push({
        policyName: entry.ruleName || 'session_temp_l7',
        source: 'Session (Temporary)',
        sourcePath: '',
        isTemporary: true,
        sandboxName: entry.sandboxName || '',
        host: entry.host,
        port: Number(entry.port || 443),
        protocol: 'rest',
        access: 'l7-rules',
        enforcement: 'enforce',
        binaries: entry.binary && entry.binary !== '*' ? [entry.binary] : DEFAULT_L7_WILDCARD_BINARIES,
        l7Rules: [
          {
            action: entry.action === 'deny' ? 'deny' : 'allow',
            method: entry.method || 'GET',
            path: entry.path || '/**',
          },
        ],
      })
    }

    const cliRules = [
      ...loadPermissionRulesFromDir(path.join(homeDir, '.agents', 'permissions'), 'global'),
      ...loadPermissionRulesFromDir(path.join(normWs, '.agents', 'permissions'), 'workspace'),
    ]

    return {
      landlock,
      includeWorkdir,
      readOnly: [...readOnlySet],
      readWrite: [...readWriteSet],
      endpoints,
      cliRules,
      policyFiles: candidateFiles,
    }
  }

  function evaluateCommandPolicy(command, report) {
    const trimmed = String(command || '').trim()
    const cliRules = report.cliRules || []
    const matchedRules = cliRules.filter(
      r => allowedCliTools.has(r.tool) && matchesCommandRule(trimmed, r.pattern)
    )
    const denies = matchedRules.filter(r => r.action === 'deny')
    const asks = matchedRules.filter(r => r.action === 'ask')
    const allows = matchedRules.filter(r => r.action === 'allow')

    let verdict = 'ask'
    let summary = config.unlistedCommandSummary

    if (denies.length > 0) {
      verdict = 'deny'
      summary = `Blocked by ${denies[0].scope} policy '${denies[0].groupName}' (${denies[0].raw}).`
    } else if (asks.length > 0) {
      verdict = 'ask'
      summary = `Requires confirmation per ${asks[0].scope} policy '${asks[0].groupName}' (${asks[0].raw}).`
    } else if (allows.length > 0) {
      verdict = 'allow'
      summary = `Allowed by ${allows[0].scope} policy '${allows[0].groupName}' (${allows[0].raw}).`
    }

    const sandboxChecks = []
    if (!report.sandboxEnabled && !report.insideContainer) {
      sandboxChecks.push({
        layer: 'OpenShell Sandbox',
        status: 'warn',
        detail: 'Host Mode active — runs unsandboxed on host unless Sandbox Mode is enabled.',
      })
    }

    const writesSystemPath =
      /(?:^|\s)(?:\/etc|\/bin|\/usr|\/lib|\/System|\/Users)(?:\/|\s|$)/.test(trimmed) &&
      /\b(?:rm|mv|cp|touch|chmod|chown|tee|dd|mkfs)\b|>/.test(trimmed)

    if (writesSystemPath) {
      sandboxChecks.push({
        layer: `Landlock (${report.landlock || 'hard_requirement'})`,
        status: 'block',
        detail: 'Landlock blocks writes outside /sandbox/<workspace> and /tmp.',
      })
      verdict = 'deny'
    } else {
      sandboxChecks.push({
        layer: `Landlock (${report.landlock || 'hard_requirement'})`,
        status: 'pass',
        detail: `RW: /sandbox/${report.projectName} & /tmp`,
      })
    }

    let l7Suggestion
    const safeTriggerCommand = redactSecrets(trimmed)
    const urlMatch = /(https?):\/\/([a-zA-Z0-9.-]+)(?::(\d+))?(\/[^\s"']*)?/.exec(trimmed)
    if (urlMatch) {
      const host = urlMatch[2].toLowerCase()
      const port = Number(urlMatch[3] || (urlMatch[1].toLowerCase() === 'http' ? 80 : 443))
      const rawPath = (urlMatch[4] || '/**').split('?')[0] || '/**'
      const methodMatch = /(?:-X|--request)\s+['"]?(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)['"]?/i.exec(trimmed)
      const method = methodMatch
        ? methodMatch[1].toUpperCase()
        : /\s(?:-d|--data|--data-raw|--data-binary)\s/.test(trimmed)
          ? 'POST'
          : 'GET'
      l7Suggestion = {
        ruleName: `${host.replace(/[^a-z0-9]+/g, '_')}_l7`,
        host,
        port,
        action: 'allow',
        method,
        path: rawPath.endsWith('*') ? rawPath : `${rawPath.replace(/\/$/, '') || ''}/**`,
        binary: '*',
        triggerCommand: safeTriggerCommand,
      }
      const matchedEp = (report.endpoints || []).find(ep => ep.host.toLowerCase() === host)
      sandboxChecks.push(
        matchedEp
          ? {
              layer: 'L7 Egress Proxy',
              status: 'pass',
              detail: `Host ${host}:${matchedEp.port} matched (${matchedEp.source}).`,
            }
          : {
              layer: 'L7 Egress Proxy',
              status: 'block',
              detail: `Host ${host}:${port} has no L7 allow rule — proxy will prompt or block.`,
            }
      )
    } else if (/^gh\s+/.test(trimmed)) {
      l7Suggestion = {
        ruleName: 'github_l7',
        host: 'api.github.com',
        port: 443,
        action: 'allow',
        method: /gh\s+(?:pr|issue)\s+(?:create|edit|comment|merge|close)/i.test(trimmed) ? 'POST' : 'GET',
        path: '/repos/**',
        binary: '/usr/bin/gh',
        triggerCommand: safeTriggerCommand,
      }
    } else if (/^(?:npm|npx|bun|pnpm)\s+/.test(trimmed)) {
      l7Suggestion = {
        ruleName: 'npm_registry_l7',
        host: 'registry.npmjs.org',
        port: 443,
        action: 'allow',
        method: 'GET',
        path: '/**',
        binary: '*',
        triggerCommand: safeTriggerCommand,
      }
    }

    return { command: trimmed, verdict, summary, matchedRules, sandboxChecks, l7Suggestion }
  }

  function addL7Policy(req, { openshellBin, env, activeSandboxes = [], homeDir = getHomeDir() }) {
    const host = String(req.host || '').trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '')
    if (!host || !/^[a-zA-Z0-9.-]+$/.test(host)) {
      return { ok: false, scope: req.scope, message: redactSecrets(`Invalid hostname '${req.host}'.`) }
    }
    const port = Number(req.port || 443)
    const action = req.action === 'deny' ? 'deny' : 'allow'
    const method = String(req.method || 'GET').trim().toUpperCase() || 'GET'
    const rawPath = String(req.path || '/**').trim()
    const urlPath = rawPath.startsWith('/') ? rawPath : `/${rawPath}`
    const binary = String(req.binary || '*').trim() || '*'
    const effectiveBinaries = binary === '*' ? DEFAULT_L7_WILDCARD_BINARIES : [binary]
    const ruleName =
      String(req.ruleName || `${host.replace(/[^a-zA-Z0-9]+/g, '_')}_l7`)
        .trim()
        .replace(/[^a-zA-Z0-9_-]/g, '_') || 'custom_l7'
    const normWs = normalizeWorktreePath(req.workspacePath || process.cwd())
    const safeTriggerCommand = redactSecrets(String(req.triggerCommand || '').trim())

    let targetFile
    if (req.scope === 'workspace' || req.scope === 'global') {
      targetFile =
        req.scope === 'workspace'
          ? path.join(normWs, '.agents', 'policies', 'l7-custom.json')
          : path.join(getOrcaPolicyDir(homeDir), config.primaryPolicyJson)
      persistL7PolicyToJsonFile({
        targetFile,
        ruleName,
        host,
        port,
        action,
        method,
        urlPath,
        effectiveBinaries,
        triggerCommand: safeTriggerCommand,
      })
      state.removeSessionEgressRule({ workspacePath: normWs, host, port }, homeDir)
    }

    const targetSandboxes = req.sandboxName
      ? [req.sandboxName]
      : activeSandboxes.filter(s => String(s.phase || '').toLowerCase() === 'ready').map(s => s.name)
    const binFlags = effectiveBinaries.flatMap(b => ['--binary', b])
    const appliedSandboxes = []
    const liveErrors = []

    for (const sbName of targetSandboxes) {
      try {
        execFileSync(
          openshellBin || 'openshell',
          ['policy', 'update', sbName, '--rule-name', ruleName, ...binFlags, '--add-endpoint', `${host}:${port}:read-write:rest:enforce`],
          { encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'pipe'], env }
        )
        execFileSync(
          openshellBin || 'openshell',
          ['policy', 'update', sbName, '--rule-name', ruleName, ...binFlags, action === 'allow' ? '--add-allow' : '--add-deny', `${host}:${port}:${method}:${urlPath}`],
          { encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'pipe'], env }
        )
        appliedSandboxes.push(sbName)
      } catch (err) {
        liveErrors.push(`${sbName}: ${err?.stderr?.toString()?.trim() || err?.message || String(err)}`)
      }
    }

    if (req.scope === 'session' && targetSandboxes.length > 0 && appliedSandboxes.length === 0 && liveErrors.length > 0) {
      return {
        ok: false,
        scope: 'session',
        message: redactSecrets(`Failed to update live sandbox policy: ${liveErrors.join('; ')}`),
      }
    }

    if (req.scope === 'session') {
      state.recordSessionEgressRule(
        {
          sandboxName: appliedSandboxes[0] || req.sandboxName || undefined,
          workspacePath: normWs,
          agent: config.agent,
          ruleName,
          host,
          port,
          action,
          method,
          path: urlPath,
          binary,
          ...(safeTriggerCommand ? { triggerCommand: safeTriggerCommand } : {}),
        },
        homeDir
      )
    }

    const parts = [
      req.scope === 'session'
        ? `Added temporary L7 ${action.toUpperCase()} (${method} https://${host}:${port}${urlPath})`
        : `Saved L7 ${action.toUpperCase()} (${method} https://${host}:${port}${urlPath}) to ${targetFile}`,
    ]
    if (appliedSandboxes.length > 0) parts.push(`Live on: ${appliedSandboxes.join(', ')}`)
    return {
      ok: true,
      scope: req.scope,
      targetFile,
      appliedSandboxes,
      ...(safeTriggerCommand ? { triggerCommand: safeTriggerCommand } : {}),
      message: redactSecrets(parts.join(' — ')),
    }
  }

  return {
    config,
    DEFAULT_L7_WILDCARD_BINARIES,
    redactSecrets,
    parseOpenShellPolicyFile,
    parsePermissionYaml,
    collectPolicyInspection,
    evaluateCommandPolicy,
    detectBlockedEgress,
    persistL7PolicyToJsonFile,
    addL7Policy,
    mergePolicyFiles,
  }
}

const defaultPolicy = createPolicy(AGENT_CONFIG)

export const {
  collectPolicyInspection,
  evaluateCommandPolicy,
  addL7Policy,
} = defaultPolicy
