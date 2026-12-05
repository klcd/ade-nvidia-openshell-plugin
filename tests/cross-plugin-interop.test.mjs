import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import * as agyState from '../agy-plugin/scripts/lib/state.mjs'
import * as claudeState from '../claude-plugin/scripts/lib/state.mjs'
import * as codexState from '../codex-plugin/scripts/lib/state.mjs'
import * as paseoState from '../paseo-plugin/server/lib/state.mjs'

const PLUGINS = [
  { name: 'claude-plugin', state: claudeState },
  { name: 'agy-plugin', state: agyState },
  { name: 'codex-plugin', state: codexState },
  { name: 'paseo-plugin', state: paseoState },
]

function makeTempHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'orca-openshell-interop-'))
}

function runWithTempEnvHome(homeDir, fn) {
  const prevHome = process.env.ORCA_OPENSHELL_HOME
  const prevModeFile = process.env.ORCA_OPENSHELL_MODE_FILE
  const prevRegistryFile = process.env.ORCA_OPENSHELL_REGISTRY_FILE
  delete process.env.ORCA_OPENSHELL_MODE_FILE
  delete process.env.ORCA_OPENSHELL_REGISTRY_FILE
  process.env.ORCA_OPENSHELL_HOME = homeDir
  try {
    return fn()
  } finally {
    if (prevHome === undefined) delete process.env.ORCA_OPENSHELL_HOME
    else process.env.ORCA_OPENSHELL_HOME = prevHome
    if (prevModeFile === undefined) delete process.env.ORCA_OPENSHELL_MODE_FILE
    else process.env.ORCA_OPENSHELL_MODE_FILE = prevModeFile
    if (prevRegistryFile === undefined) delete process.env.ORCA_OPENSHELL_REGISTRY_FILE
    else process.env.ORCA_OPENSHELL_REGISTRY_FILE = prevRegistryFile
  }
}

test('all 4 plugin state libraries export STATE_SCHEMA_VERSION = 1', () => {
  for (const { name, state } of PLUGINS) {
    assert.equal(state.STATE_SCHEMA_VERSION, 1, `${name} should export STATE_SCHEMA_VERSION = 1`)
  }
})

test('mode, defaultEnabled, idleTimeout, higher schemaVersion, and unknown fields interop across all 4 plugins', () => {
  const home = makeTempHome()
  try {
    runWithTempEnvHome(home, () => {
      const repo = path.join(home, 'workspaces', 'demo-repo')
      const subDir = path.join(repo, 'packages', 'api')
      fs.mkdirSync(subDir, { recursive: true })

      const modeFile = codexState.getSandboxModeFilePath(home)
      fs.mkdirSync(path.dirname(modeFile), { recursive: true })
      fs.writeFileSync(
        modeFile,
        JSON.stringify(
          {
            schemaVersion: 99,
            customGlobalField: { origin: 'future-client', keep: true },
            defaultEnabled: false,
            idleTimeoutSeconds: 420,
            worktrees: {
              [repo]: {
                enabled: false,
                updatedAt: '2026-01-01T00:00:00.000Z',
                customWorktreeField: 'preserve-worktree-meta',
              },
            },
          },
          null,
          2
        ),
        'utf8'
      )

      // All 4 plugins tolerate higher schemaVersion and read identical initial values
      for (const { name, state } of PLUGINS) {
        const readInitial = state.getSandboxMode({ workspacePath: repo })
        assert.equal(readInitial.enabled, false, `${name} initial enabled`)
        assert.equal(readInitial.defaultEnabled, false, `${name} initial defaultEnabled`)
        assert.equal(readInitial.idleTimeoutSeconds, 420, `${name} initial idleTimeoutSeconds`)
      }

      // Mutate via codex-plugin, paseo-plugin, and agy-plugin
      codexState.setSandboxMode(true, { workspacePath: repo })
      paseoState.setDefaultSandboxEnabled(true)
      agyState.setSandboxIdleTimeoutSeconds(900, { workspacePath: repo })
      paseoState.setSandboxIdleTimeoutSeconds(600)

      // Every plugin observes the exact same mode, inheritance, default, and idle timeouts
      for (const { name, state } of PLUGINS) {
        const repoMode = state.getSandboxMode({ workspacePath: repo })
        assert.equal(repoMode.enabled, true, `${name} repo enabled`)
        assert.equal(repoMode.defaultEnabled, true, `${name} repo defaultEnabled`)
        assert.equal(repoMode.idleTimeoutSeconds, 900, `${name} repo idleTimeoutSeconds`)

        const subMode = state.getSandboxMode({ workspacePath: subDir })
        assert.equal(subMode.enabled, true, `${name} sub enabled`)
        assert.equal(subMode.inheritedFrom, repo, `${name} sub inheritedFrom`)
        assert.equal(subMode.idleTimeoutSeconds, 600, `${name} global idleTimeoutSeconds`)
      }

      const rawMode = JSON.parse(fs.readFileSync(modeFile, 'utf8'))
      assert.equal(rawMode.schemaVersion, 1)
      assert.deepEqual(rawMode.customGlobalField, { origin: 'future-client', keep: true })
      assert.equal(rawMode.worktrees[repo].customWorktreeField, 'preserve-worktree-meta')
    })
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('sandbox-registry.json sets schemaVersion and preserves unknown fields across plugins', () => {
  const home = makeTempHome()
  try {
    runWithTempEnvHome(home, () => {
      const repo = path.join(home, 'workspaces', 'registry-repo')
      fs.mkdirSync(repo, { recursive: true })

      const regFile = claudeState.getRegistryFilePath(home)
      fs.mkdirSync(path.dirname(regFile), { recursive: true })
      fs.writeFileSync(
        regFile,
        JSON.stringify(
          {
            schemaVersion: 42,
            customRegistryBanner: 'v42-metadata',
            'codex-demo-123456': {
              sandboxName: 'codex-demo-123456',
              workspacePath: repo,
              customEntryFlag: 'keep-entry-flag',
            },
          },
          null,
          2
        ),
        'utf8'
      )

      // Upsert existing entry from codex-plugin and add a second from paseo-plugin
      codexState.upsertSandboxRegistryEntry({
        sandboxName: 'codex-demo-123456',
        workspacePath: repo,
        agent: 'codex',
      })
      paseoState.upsertSandboxRegistryEntry({
        sandboxName: 'paseo-demo-654321',
        workspacePath: repo,
        agent: 'paseo',
      })

      for (const { name, state } of PLUGINS) {
        const reg = state.readSandboxRegistryMap()
        assert.equal(reg.schemaVersion, 1, `${name} schemaVersion`)
        assert.equal(reg.customRegistryBanner, 'v42-metadata', `${name} customRegistryBanner`)
        assert.equal(
          reg['codex-demo-123456']?.customEntryFlag,
          'keep-entry-flag',
          `${name} entry custom field`
        )
        assert.equal(reg['paseo-demo-654321']?.agent, 'paseo', `${name} second entry`)
      }

      // Prune via agy-plugin and ensure unknown keys + schemaVersion remain intact
      agyState.pruneSandboxRegistryEntry('paseo-demo-654321')
      const finalRaw = JSON.parse(fs.readFileSync(regFile, 'utf8'))
      assert.equal(finalRaw.schemaVersion, 1)
      assert.equal(finalRaw.customRegistryBanner, 'v42-metadata')
      assert.equal(finalRaw['paseo-demo-654321'], undefined)
      assert.equal(finalRaw['codex-demo-123456']?.customEntryFlag, 'keep-entry-flag')
    })
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('session-egress.json round-trips temporary L7 rules and preserves unknown fields across all 4 plugins', () => {
  const home = makeTempHome()
  try {
    runWithTempEnvHome(home, () => {
      const repo = path.join(home, 'workspaces', 'egress-repo')
      fs.mkdirSync(repo, { recursive: true })

      const egressFile = paseoState.getSessionEgressFilePath(home)
      fs.mkdirSync(path.dirname(egressFile), { recursive: true })
      fs.writeFileSync(
        egressFile,
        JSON.stringify(
          {
            schemaVersion: 77,
            customEgressHeader: { format: 'future' },
            entries: [],
          },
          null,
          2
        ),
        'utf8'
      )

      paseoState.recordSessionEgressRule({
        sandboxName: 'paseo-egress-abc123',
        workspacePath: repo,
        host: 'api.example.com',
        port: 443,
        action: 'allow',
        method: 'GET',
        path: '/v1/**',
        binary: '*',
        customRuleTag: 'preserve-rule-tag',
      })

      for (const { name, state } of PLUGINS) {
        const entries = state.readSessionEgressEntries()
        assert.equal(entries.length, 1, `${name} sees 1 session rule`)
        assert.equal(entries[0].host, 'api.example.com', `${name} host`)
        assert.equal(entries[0].customRuleTag, 'preserve-rule-tag', `${name} rule custom field`)
      }

      // Update same key via codex-plugin; verify rule-level custom field is retained
      codexState.recordSessionEgressRule({
        sandboxName: 'paseo-egress-abc123',
        workspacePath: repo,
        host: 'api.example.com',
        port: 443,
        action: 'allow',
        method: 'GET',
        path: '/v1/**',
        binary: '/usr/bin/curl',
      })

      const midRaw = JSON.parse(fs.readFileSync(egressFile, 'utf8'))
      assert.equal(midRaw.schemaVersion, 1)
      assert.deepEqual(midRaw.customEgressHeader, { format: 'future' })
      assert.equal(midRaw.entries.length, 1)
      assert.equal(midRaw.entries[0].binary, '/usr/bin/curl')
      assert.equal(midRaw.entries[0].customRuleTag, 'preserve-rule-tag')

      // Remove via claude-plugin and confirm all 4 plugins see empty entries + preserved custom fields
      const removed = claudeState.removeSessionEgressRule({
        workspacePath: repo,
        host: 'api.example.com',
        port: 443,
      })
      assert.equal(removed, true)

      for (const { name, state } of PLUGINS) {
        assert.deepEqual(state.readSessionEgressEntries(), [], `${name} sees 0 entries after removal`)
      }

      const finalRaw = JSON.parse(fs.readFileSync(egressFile, 'utf8'))
      assert.equal(finalRaw.schemaVersion, 1)
      assert.deepEqual(finalRaw.customEgressHeader, { format: 'future' })
      assert.deepEqual(finalRaw.entries, [])
    })
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})
