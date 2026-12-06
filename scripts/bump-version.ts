#!/usr/bin/env bun
import fs from 'node:fs'
import path from 'node:path'

const DEFAULT_REPO_ROOT = path.resolve(import.meta.dir, '..')
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/

type ManifestTarget = {
  relPath: string
  kind: 'top-level' | 'claude-marketplace'
}

export const VERSION_MANIFEST_TARGETS: ManifestTarget[] = [
  { relPath: 'orca-plugin/orca-plugin.json', kind: 'top-level' },
  { relPath: 'claude-plugin/.claude-plugin/plugin.json', kind: 'top-level' },
  { relPath: '.claude-plugin/marketplace.json', kind: 'claude-marketplace' },
  { relPath: 'agy-plugin/plugin.json', kind: 'top-level' },
  { relPath: 'codex-plugin/plugin.json', kind: 'top-level' },
  { relPath: 'codex-plugin/.codex-plugin/plugin.json', kind: 'top-level' },
  { relPath: 'paseo-plugin/package.json', kind: 'top-level' },
  { relPath: 'paseo-plugin/paseo-plugin.json', kind: 'top-level' },
]

const OPTIONAL_MARKETPLACE_PATH = '.agents/plugins/marketplace.json'

function printUsage(): void {
  console.error(
    'Usage:\n' +
      '  bun ./scripts/bump-version.ts --check [--root <dir>]\n' +
      '  bun ./scripts/bump-version.ts <x.y.z> [--dry-run] [--root <dir>]'
  )
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function formatJsonLikeOriginal(data: unknown, originalRaw: string): string {
  const trailingNewline = originalRaw.endsWith('\n') ? '\n' : ''
  return `${JSON.stringify(data, null, 2)}${trailingNewline}`
}

type ReadTargetResult = {
  relPath: string
  absPath: string
  raw: string
  data: Record<string, unknown>
  versions: string[]
}

function readManifestTarget(repoRoot: string, target: ManifestTarget): ReadTargetResult {
  const absPath = path.join(repoRoot, target.relPath)
  if (!fs.existsSync(absPath)) {
    throw new Error(`Missing manifest: ${target.relPath}`)
  }
  const raw = fs.readFileSync(absPath, 'utf8')
  const parsed: unknown = JSON.parse(raw)
  if (!isPlainObject(parsed)) {
    throw new Error(`Manifest is not a JSON object: ${target.relPath}`)
  }

  const versions: string[] = []
  if (target.kind === 'top-level') {
    if (typeof parsed.version !== 'string' || !SEMVER_RE.test(parsed.version)) {
      throw new Error(`Invalid or missing top-level version in ${target.relPath}: ${String(parsed.version)}`)
    }
    versions.push(parsed.version)
  } else {
    if (!Array.isArray(parsed.plugins) || parsed.plugins.length === 0) {
      throw new Error(`Missing plugins array in ${target.relPath}`)
    }
    for (const [idx, entry] of parsed.plugins.entries()) {
      if (!isPlainObject(entry)) {
        throw new Error(`Invalid plugin entry at index ${idx} in ${target.relPath}`)
      }
      if (typeof entry.version !== 'string' || !SEMVER_RE.test(entry.version)) {
        throw new Error(
          `Invalid or missing plugin[${idx}].version in ${target.relPath}: ${String(entry.version)}`
        )
      }
      versions.push(entry.version)
    }
  }

  return { relPath: target.relPath, absPath, raw, data: parsed, versions }
}

function validateOptionalCodexMarketplace(repoRoot: string, expectedVersion?: string): string[] {
  const absPath = path.join(repoRoot, OPTIONAL_MARKETPLACE_PATH)
  if (!fs.existsSync(absPath)) return []
  const raw = fs.readFileSync(absPath, 'utf8')
  const parsed: unknown = JSON.parse(raw)
  if (!isPlainObject(parsed) || !Array.isArray(parsed.plugins)) {
    throw new Error(`Invalid Codex marketplace JSON: ${OPTIONAL_MARKETPLACE_PATH}`)
  }
  const found: string[] = []
  for (const [idx, entry] of parsed.plugins.entries()) {
    if (!isPlainObject(entry)) {
      throw new Error(`Invalid plugin entry at index ${idx} in ${OPTIONAL_MARKETPLACE_PATH}`)
    }
    if ('version' in entry && entry.version !== undefined) {
      if (typeof entry.version !== 'string' || !SEMVER_RE.test(entry.version)) {
        throw new Error(`Invalid version at plugins[${idx}] in ${OPTIONAL_MARKETPLACE_PATH}`)
      }
      if (expectedVersion && entry.version !== expectedVersion) {
        throw new Error(
          `Version mismatch in ${OPTIONAL_MARKETPLACE_PATH}: expected ${expectedVersion}, found ${entry.version}`
        )
      }
      found.push(entry.version)
    }
  }
  return found
}

function applyVersionToTarget(
  target: ManifestTarget,
  result: ReadTargetResult,
  nextVersion: string
): { nextData: Record<string, unknown>; changed: boolean } {
  if (target.kind === 'top-level') {
    const changed = result.data.version !== nextVersion
    const nextData = { ...result.data, version: nextVersion }
    return { nextData, changed }
  }

  const plugins = (result.data.plugins as Record<string, unknown>[]).map(entry => ({
    ...entry,
    version: nextVersion,
  }))
  const changed = result.versions.some(v => v !== nextVersion)
  return {
    nextData: { ...result.data, plugins },
    changed,
  }
}

function parseCliArgs(argv: string[]): {
  check: boolean
  dryRun: boolean
  repoRoot: string
  targetVersion: string | null
} {
  let check = false
  let dryRun = false
  let repoRoot = DEFAULT_REPO_ROOT
  const positionals: string[] = []

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--check') {
      check = true
    } else if (arg === '--dry-run') {
      dryRun = true
    } else if (arg === '--root') {
      const next = argv[++i]
      if (!next) {
        console.error('Missing path after --root')
        process.exit(2)
      }
      repoRoot = path.resolve(next)
    } else if (arg === '--help' || arg === '-h') {
      printUsage()
      process.exit(0)
    } else if (arg.startsWith('-')) {
      console.error(`Unknown option: ${arg}`)
      printUsage()
      process.exit(2)
    } else {
      positionals.push(arg)
    }
  }

  if (check && positionals.length > 0) {
    console.error('Cannot combine --check with a positional version argument.')
    printUsage()
    process.exit(2)
  }

  if (check && dryRun) {
    console.error('Cannot combine --check with --dry-run.')
    printUsage()
    process.exit(2)
  }

  if (!check && positionals.length !== 1) {
    printUsage()
    process.exit(2)
  }

  const targetVersion = positionals[0] ?? null
  if (targetVersion !== null && !SEMVER_RE.test(targetVersion)) {
    console.error(`Invalid semver version: ${targetVersion}`)
    process.exit(2)
  }

  return { check, dryRun, repoRoot, targetVersion }
}

function runCheck(repoRoot: string): void {
  const results: ReadTargetResult[] = []
  const errors: string[] = []

  for (const target of VERSION_MANIFEST_TARGETS) {
    try {
      results.push(readManifestTarget(repoRoot, target))
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err))
    }
  }

  if (errors.length > 0) {
    console.error('Version check failed:')
    for (const msg of errors) console.error(`  - ${msg}`)
    process.exit(1)
  }

  const allVersions = new Set<string>()
  for (const res of results) {
    for (const v of res.versions) allVersions.add(v)
  }

  if (allVersions.size !== 1) {
    console.error('Manifest versions are out of sync:')
    for (const res of results) {
      console.error(`  - ${res.relPath}: ${res.versions.join(', ')}`)
    }
    process.exit(1)
  }

  const [canonicalVersion] = [...allVersions]
  try {
    validateOptionalCodexMarketplace(repoRoot, canonicalVersion)
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err))
    process.exit(1)
  }

  console.log(`All ${results.length} plugin manifests match version ${canonicalVersion}.`)
}

function runBump(repoRoot: string, nextVersion: string, dryRun: boolean): void {
  const updated: string[] = []
  const unchanged: string[] = []

  for (const target of VERSION_MANIFEST_TARGETS) {
    const res = readManifestTarget(repoRoot, target)
    const { nextData, changed } = applyVersionToTarget(target, res, nextVersion)
    if (!changed) {
      unchanged.push(res.relPath)
      continue
    }

    if (!dryRun) {
      fs.writeFileSync(res.absPath, formatJsonLikeOriginal(nextData, res.raw), 'utf8')
    }
    updated.push(`${res.relPath} (${res.versions.join(', ')} -> ${nextVersion})`)
  }

  validateOptionalCodexMarketplace(repoRoot)

  const prefix = dryRun ? '[dry-run] ' : ''
  console.log(
    `${prefix}Version ${nextVersion}: ${updated.length} updated, ${unchanged.length} already at ${nextVersion}.`
  )
  for (const item of updated) {
    console.log(`${prefix}  updated: ${item}`)
  }
  for (const item of unchanged) {
    console.log(`${prefix}  unchanged: ${item}`)
  }
}

function main(): void {
  const { check, dryRun, repoRoot, targetVersion } = parseCliArgs(process.argv.slice(2))
  if (check) {
    runCheck(repoRoot)
    return
  }
  runBump(repoRoot, targetVersion!, dryRun)
}

main()
