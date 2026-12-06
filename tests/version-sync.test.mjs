import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, '..')
const SCRIPT_PATH = path.join(REPO_ROOT, 'scripts', 'bump-version.ts')

const MANIFEST_PATHS = [
  'orca-plugin/orca-plugin.json',
  'claude-plugin/.claude-plugin/plugin.json',
  '.claude-plugin/marketplace.json',
  'agy-plugin/plugin.json',
  'codex-plugin/plugin.json',
  'codex-plugin/.codex-plugin/plugin.json',
  'paseo-plugin/package.json',
  'paseo-plugin/paseo-plugin.json',
]

function runBumpVersion(args) {
  return spawnSync('bun', [SCRIPT_PATH, ...args], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  })
}

function copyManifestFixture() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'openshell-version-sync-'))
  for (const relPath of [...MANIFEST_PATHS, '.agents/plugins/marketplace.json']) {
    const src = path.join(REPO_ROOT, relPath)
    const dst = path.join(tmpRoot, relPath)
    fs.mkdirSync(path.dirname(dst), { recursive: true })
    fs.copyFileSync(src, dst)
  }
  return tmpRoot
}

test('bump-version.ts --check passes at current synced version 0.4.1', () => {
  const res = runBumpVersion(['--check'])
  assert.equal(res.status, 0, `expected exit 0, got ${res.status}: ${res.stderr}`)
  assert.match(res.stdout, /All 8 plugin manifests match version 0\.4\.1\./)
})

test('bump-version.ts --dry-run previews updates without modifying repo manifests', () => {
  const before = MANIFEST_PATHS.map(relPath => ({
    relPath,
    raw: fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8'),
  }))

  const res = runBumpVersion(['0.4.2', '--dry-run'])
  assert.equal(res.status, 0, `expected exit 0, got ${res.status}: ${res.stderr}`)
  assert.match(res.stdout, /\[dry-run\] Version 0\.4\.2: 8 updated, 0 already at 0\.4\.2\./)
  for (const relPath of MANIFEST_PATHS) {
    assert.ok(res.stdout.includes(relPath), `dry-run output should mention ${relPath}`)
  }

  for (const item of before) {
    const afterRaw = fs.readFileSync(path.join(REPO_ROOT, item.relPath), 'utf8')
    assert.equal(afterRaw, item.raw, `dry-run must not modify ${item.relPath}`)
  }
})

test('bump-version.ts updates a temp manifest tree cleanly and detects version drift', () => {
  const tmpRoot = copyManifestFixture()
  try {
    const bumpRes = runBumpVersion(['0.5.0', '--root', tmpRoot])
    assert.equal(bumpRes.status, 0, `expected exit 0, got ${bumpRes.status}: ${bumpRes.stderr}`)
    assert.match(bumpRes.stdout, /Version 0\.5\.0: 8 updated, 0 already at 0\.5\.0\./)

    const checkAfterBump = runBumpVersion(['--check', '--root', tmpRoot])
    assert.equal(
      checkAfterBump.status,
      0,
      `expected --check exit 0 after bump, got ${checkAfterBump.status}: ${checkAfterBump.stderr}`
    )
    assert.match(checkAfterBump.stdout, /All 8 plugin manifests match version 0\.5\.0\./)

    // Ensure .agents/plugins/marketplace.json stays schema-clean (no injected version field)
    const codexMarketplace = JSON.parse(
      fs.readFileSync(path.join(tmpRoot, '.agents/plugins/marketplace.json'), 'utf8')
    )
    assert.equal('version' in codexMarketplace.plugins[0], false)

    // Simulate a single drifted manifest and verify --check fails
    const driftedPath = path.join(tmpRoot, 'agy-plugin/plugin.json')
    const agyJson = JSON.parse(fs.readFileSync(driftedPath, 'utf8'))
    agyJson.version = '0.4.9'
    fs.writeFileSync(driftedPath, JSON.stringify(agyJson, null, 2), 'utf8')

    const mismatchRes = runBumpVersion(['--check', '--root', tmpRoot])
    assert.equal(mismatchRes.status, 1)
    assert.match(mismatchRes.stderr, /out of sync/i)
    assert.match(mismatchRes.stderr, /agy-plugin\/plugin\.json: 0\.4\.9/)
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  }
})

test('bump-version.ts rejects invalid semver arguments', () => {
  const res = runBumpVersion(['not-a-semver', '--dry-run'])
  assert.equal(res.status, 2)
  assert.match(res.stderr, /Invalid semver version/i)
})
