#!/usr/bin/env bun
import fs from 'node:fs'
import path from 'node:path'

const BANNER = '// Generated from plugin-core/ by scripts/build-plugins.ts — do not edit directly'
const REPO_ROOT = path.resolve(import.meta.dir, '..')
const CORE_DIR = path.join(REPO_ROOT, 'plugin-core')
const ICON_SRC = path.join(CORE_DIR, 'assets', 'icon.png')

type McpConfig = {
  statusToolName: string
  statusToolDescription: string
  includeInspectTool: boolean
  hasDashboardResource: boolean
  doctorDescription: string
  addL7Description: string
  toggleEnabledDescription: string
  toggleDefaultDescription: string
  toggleIdleDescription: string
}

type PluginBuildSpec = {
  name: string
  libDir: string
  scriptsDir?: string
  execScriptName?: string
  hasMcp?: boolean
  config: {
    agent: string
    sandboxPrefix: string
    fallbackPolicyJson: string | string[]
    fallbackPolicyYaml: string[]
    doctorPolicyYaml: string[]
    defaultSandboxImage: string
    sandboxImageEnvVar: string | null
    providers: string[]
    ctrlDirName: string
    syncMarkerPrefix: string
    cliRuleTools: string[]
    unlistedCommandSummary: string
    defaultIncludeDoctor: boolean
    defaultSandboxEnabled: boolean
    execScriptName?: string
    mcp?: McpConfig
  }
}

const PLUGIN_SPECS: PluginBuildSpec[] = [
  {
    name: 'claude-plugin',
    libDir: 'claude-plugin/scripts/lib',
    config: {
      agent: 'claude',
      sandboxPrefix: 'claude',
      fallbackPolicyJson: 'claude.json',
      fallbackPolicyYaml: ['default.yaml', 'claude.yaml'],
      doctorPolicyYaml: ['default.yaml', 'claude.yaml'],
      defaultSandboxImage: 'openshell-claude:latest',
      sandboxImageEnvVar: null,
      providers: ['claude-code', 'github'],
      ctrlDirName: 'claude-openshell-ctrl',
      syncMarkerPrefix: '.claude-sync',
      cliRuleTools: ['Bash'],
      unlistedCommandSummary: 'Unlisted command — follows Claude Code permission mode inside sandbox.',
      defaultIncludeDoctor: false,
      defaultSandboxEnabled: false,
    },
  },
  {
    name: 'agy-plugin',
    libDir: 'agy-plugin/scripts/lib',
    scriptsDir: 'agy-plugin/scripts',
    execScriptName: 'openshell-agy-exec',
    hasMcp: true,
    config: {
      agent: 'antigravity',
      sandboxPrefix: 'agy',
      fallbackPolicyJson: ['antigravity.json', 'agy.json'],
      fallbackPolicyYaml: ['default.yaml', 'antigravity.yaml'],
      doctorPolicyYaml: ['default.yaml', 'antigravity.yaml'],
      defaultSandboxImage: 'openshell-antigravity:latest',
      sandboxImageEnvVar: null,
      providers: ['antigravity', 'github'],
      ctrlDirName: 'agy-openshell-ctrl',
      syncMarkerPrefix: '.agy-sync',
      cliRuleTools: ['Bash', 'run_command'],
      unlistedCommandSummary: 'Unlisted command — follows Antigravity command policy inside sandbox.',
      defaultIncludeDoctor: true,
      defaultSandboxEnabled: false,
      execScriptName: 'openshell-agy-exec',
      mcp: {
        statusToolName: 'openshell_dashboard',
        statusToolDescription:
          'Open the interactive OpenShell Bridge control panel (L7 egress rules, Landlock filesystem, Docker/gateway readiness, and command tester) and return current status.',
        includeInspectTool: true,
        hasDashboardResource: true,
        doctorDescription:
          'Check OpenShell CLI, gateway connectivity, the 4 required Docker sandbox images, host wrappers, and baseline policies.',
        addL7Description:
          'Add an OpenShell L7 network egress rule for session (Temporary), workspace (.agents/policies/l7-custom.json), or global (~/.agents/orca-openshell-policies/antigravity.json) and live-update running sandboxes.',
        toggleEnabledDescription:
          'Explicit per-worktree sandbox enabled state; omit to toggle when no other field is set.',
        toggleDefaultDescription: 'Update global default for unconfigured worktrees.',
        toggleIdleDescription: 'Auto-Pause idle timeout in seconds (0 disables).',
      },
    },
  },
  {
    name: 'codex-plugin',
    libDir: 'codex-plugin/scripts/lib',
    scriptsDir: 'codex-plugin/scripts',
    execScriptName: 'openshell-codex-exec',
    hasMcp: true,
    config: {
      agent: 'codex',
      sandboxPrefix: 'codex',
      fallbackPolicyJson: 'codex.json',
      fallbackPolicyYaml: ['default.yaml', 'codex.yaml'],
      doctorPolicyYaml: ['default.yaml'],
      defaultSandboxImage: 'openshell-codex:latest',
      sandboxImageEnvVar: null,
      providers: ['codex', 'github'],
      ctrlDirName: 'codex-openshell-ctrl',
      syncMarkerPrefix: '.codex-sync',
      cliRuleTools: ['Bash', 'Shell'],
      unlistedCommandSummary: 'Unlisted command — follows Codex approval policy inside sandbox.',
      defaultIncludeDoctor: true,
      defaultSandboxEnabled: false,
      execScriptName: 'openshell-codex-exec',
      mcp: {
        statusToolName: 'openshell_status',
        statusToolDescription:
          'Inspect OpenShell sandbox mode (Sandbox Mode vs Host Mode), active Codex sandboxes, Landlock filesystem rules, L7 egress rules, and Docker/gateway readiness.',
        includeInspectTool: false,
        hasDashboardResource: false,
        doctorDescription:
          'Check OpenShell CLI, gateway connectivity, required Docker sandbox images (openshell-base, openshell-antigravity, openshell-claude, openshell-codex), codex-box wrapper, and baseline policies.',
        addL7Description:
          'Add an L7 HTTP egress allow/deny rule for Codex (session temporary, workspace .agents/policies/l7-custom.json, or global ~/.agents/orca-openshell-policies/codex.json) and hot-apply to ready sandboxes.',
        toggleEnabledDescription: 'Enable (true) or disable (false) Sandbox Mode for this workspace.',
        toggleDefaultDescription: 'Optional global default Sandbox Mode across workspaces.',
        toggleIdleDescription: 'Optional Auto-Pause idle timeout in seconds (60-3600).',
      },
    },
  },
  {
    name: 'paseo-plugin',
    libDir: 'paseo-plugin/server/lib',
    config: {
      agent: 'paseo',
      sandboxPrefix: 'paseo',
      fallbackPolicyJson: 'paseo.json',
      fallbackPolicyYaml: ['default.yaml', 'paseo.yaml'],
      doctorPolicyYaml: ['default.yaml'],
      defaultSandboxImage: 'openshell-base:latest',
      sandboxImageEnvVar: 'OPENSHELL_PASEO_IMAGE',
      providers: ['github'],
      ctrlDirName: 'paseo-openshell-ctrl',
      syncMarkerPrefix: '.paseo-sync',
      cliRuleTools: ['Bash', 'Shell'],
      unlistedCommandSummary: 'Unlisted command — follows Paseo agent approval policy inside sandbox.',
      defaultIncludeDoctor: true,
      defaultSandboxEnabled: false,
    },
  },
]

const ICON_TARGETS = [
  'claude-plugin/.claude-plugin/icon.png',
  'codex-plugin/assets/icon.png',
  'codex-plugin/assets/logo.png',
  'paseo-plugin/assets/icon.png',
]

function withBanner(source: string): string {
  const normalized = source.replace(/\r\n/g, '\n')
  if (normalized.startsWith('#!')) {
    const firstNewline = normalized.indexOf('\n')
    const shebang = firstNewline === -1 ? normalized : normalized.slice(0, firstNewline)
    const rest = firstNewline === -1 ? '' : normalized.slice(firstNewline + 1)
    return `${shebang}\n${BANNER}\n${rest}`
  }
  return `${BANNER}\n${normalized}`
}

function rewriteCoreImportsToLib(source: string): string {
  return source
    .replaceAll("from './agent-config.mjs'", "from './lib/agent-config.mjs'")
    .replaceAll("from './mcp-core.mjs'", "from './lib/mcp-core.mjs'")
    .replaceAll("from './policy.mjs'", "from './lib/policy.mjs'")
    .replaceAll("from './sandbox.mjs'", "from './lib/sandbox.mjs'")
    .replaceAll("from './state.mjs'", "from './lib/state.mjs'")
}

function renderAgentConfigModule(config: PluginBuildSpec['config']): string {
  const coreAgentConfigSrc = fs.readFileSync(path.join(CORE_DIR, 'agent-config.mjs'), 'utf8')
  const normalizeIdx = coreAgentConfigSrc.indexOf('export function normalizeAgentConfig')
  if (normalizeIdx === -1) {
    throw new Error('plugin-core/agent-config.mjs is missing normalizeAgentConfig')
  }
  const normalizeFn = coreAgentConfigSrc.slice(normalizeIdx)
  return withBanner(
    `export const DEFAULT_AGENT_CONFIG = ${JSON.stringify(config, null, 2)}\n\nexport const AGENT_CONFIG = DEFAULT_AGENT_CONFIG\n\n${normalizeFn}`
  )
}

function assertNoParentImports(relPath: string, text: string): void {
  const importParentRe = /\bfrom\s+['"]\.\.\//g
  const dynamicParentRe = /\bimport\(\s*['"]\.\.\//g
  if (importParentRe.test(text) || dynamicParentRe.test(text)) {
    throw new Error(`Generated file ${relPath} contains a forbidden parent-directory ('..') import`)
  }
}

type PlannedFile = {
  relPath: string
  content: Buffer
  mode: number
}

function buildPlan(): PlannedFile[] {
  const planned: PlannedFile[] = []

  const coreState = fs.readFileSync(path.join(CORE_DIR, 'state.mjs'), 'utf8')
  const corePolicy = fs.readFileSync(path.join(CORE_DIR, 'policy.mjs'), 'utf8')
  const coreSandbox = fs.readFileSync(path.join(CORE_DIR, 'sandbox.mjs'), 'utf8')
  const coreMcpCore = fs.readFileSync(path.join(CORE_DIR, 'mcp-core.mjs'), 'utf8')
  const coreMcpServer = fs.readFileSync(path.join(CORE_DIR, 'mcp-server.mjs'), 'utf8')
  const coreEgressExec = fs.readFileSync(path.join(CORE_DIR, 'egress-exec.mjs'), 'utf8')

  const addTextFile = (relPath: string, text: string, executable = false) => {
    assertNoParentImports(relPath, text)
    planned.push({
      relPath,
      content: Buffer.from(text, 'utf8'),
      mode: executable ? 0o755 : 0o644,
    })
  }

  for (const spec of PLUGIN_SPECS) {
    addTextFile(`${spec.libDir}/agent-config.mjs`, renderAgentConfigModule(spec.config))
    addTextFile(`${spec.libDir}/state.mjs`, withBanner(coreState))
    addTextFile(`${spec.libDir}/policy.mjs`, withBanner(corePolicy))
    addTextFile(`${spec.libDir}/sandbox.mjs`, withBanner(coreSandbox))

    if (spec.hasMcp && spec.scriptsDir) {
      addTextFile(`${spec.libDir}/mcp-core.mjs`, withBanner(coreMcpCore))
      addTextFile(
        `${spec.scriptsDir}/mcp-server.mjs`,
        withBanner(rewriteCoreImportsToLib(coreMcpServer)),
        true
      )
    }

    if (spec.execScriptName && spec.scriptsDir) {
      addTextFile(
        `${spec.scriptsDir}/${spec.execScriptName}.mjs`,
        withBanner(rewriteCoreImportsToLib(coreEgressExec)),
        true
      )
    }
  }

  if (!fs.existsSync(ICON_SRC)) {
    throw new Error(`Missing canonical icon asset: ${path.relative(REPO_ROOT, ICON_SRC)}`)
  }
  const iconBytes = fs.readFileSync(ICON_SRC)
  for (const relTarget of ICON_TARGETS) {
    planned.push({
      relPath: relTarget,
      content: iconBytes,
      mode: 0o644,
    })
  }

  return planned
}

function main(): void {
  const args = new Set(process.argv.slice(2))
  const checkOnly = args.has('--check')
  const unknown = [...args].filter(a => a !== '--check')
  if (unknown.length > 0) {
    console.error(`Unknown argument(s): ${unknown.join(', ')}`)
    process.exit(2)
  }

  const plan = buildPlan()
  const drifted: string[] = []
  let updatedCount = 0

  for (const file of plan) {
    const absPath = path.join(REPO_ROOT, file.relPath)
    const exists = fs.existsSync(absPath)
    const current = exists ? fs.readFileSync(absPath) : null
    const contentMatches = current !== null && Buffer.compare(current, file.content) === 0

    if (!contentMatches) {
      if (checkOnly) {
        drifted.push(`${file.relPath} (${exists ? 'stale' : 'missing'})`)
      } else {
        fs.mkdirSync(path.dirname(absPath), { recursive: true })
        fs.writeFileSync(absPath, file.content)
        fs.chmodSync(absPath, file.mode)
        updatedCount++
      }
    } else if (!checkOnly) {
      fs.chmodSync(absPath, file.mode)
    }
  }

  if (checkOnly) {
    if (drifted.length > 0) {
      console.error('Generated plugin files are out of date with plugin-core/:')
      for (const item of drifted) {
        console.error(`  - ${item}`)
      }
      console.error('Run `bun ./scripts/build-plugins.ts` to regenerate.')
      process.exit(1)
    }
    console.log(`All ${plan.length} generated plugin files and icon assets are up to date.`)
    return
  }

  console.log(`Synced ${plan.length} plugin files and icon assets (${updatedCount} updated).`)
}

main()
