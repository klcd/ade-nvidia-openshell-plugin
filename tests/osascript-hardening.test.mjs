import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  L7_APPROVAL_APPLESCRIPT as CORE_SCRIPT,
  buildL7ApprovalOsascriptArgs as buildCoreArgs,
  promptL7Approval as promptCoreL7,
  sanitizeDialogText as sanitizeCoreText,
} from '../plugin-core/egress-exec.mjs'
import {
  L7_APPROVAL_APPLESCRIPT as AGY_SCRIPT,
  buildL7ApprovalOsascriptArgs as buildAgyArgs,
  sanitizeDialogText as sanitizeAgyText,
} from '../agy-plugin/scripts/openshell-agy-exec.mjs'
import {
  L7_APPROVAL_APPLESCRIPT as CODEX_SCRIPT,
  buildL7ApprovalOsascriptArgs as buildCodexArgs,
  sanitizeDialogText as sanitizeCodexText,
} from '../codex-plugin/scripts/openshell-codex-exec.mjs'

test('importing core and generated egress-exec modules does not auto-execute CLI entrypoint', () => {
  assert.equal(typeof buildCoreArgs, 'function')
  assert.equal(typeof buildAgyArgs, 'function')
  assert.equal(typeof buildCodexArgs, 'function')
  assert.equal(typeof sanitizeCoreText, 'function')
  assert.equal(typeof sanitizeAgyText, 'function')
  assert.equal(typeof sanitizeCodexText, 'function')
  assert.equal(AGY_SCRIPT, CORE_SCRIPT)
  assert.equal(CODEX_SCRIPT, CORE_SCRIPT)
})

test('sanitizeDialogText strips control chars and non-ASCII and truncates to <= 240 chars', () => {
  assert.equal(sanitizeCoreText(null), '')
  assert.equal(sanitizeCoreText(undefined), '')
  assert.equal(sanitizeCoreText(443), '443')

  const withControls = 'GET\r\n/v1/items\t\x00\x07\x1b[31m\x7fnext'
  const cleanedControls = sanitizeCoreText(withControls)
  assert.equal(cleanedControls, 'GET /v1/items [31mnext')
  assert.equal(/[\x00-\x1f\x7f]/.test(cleanedControls), false)

  const withNonAscii = 'api.\u202eevil.com\u0085\u2028\u2029/café/🚀/test'
  const cleanedNonAscii = sanitizeCoreText(withNonAscii)
  assert.equal(cleanedNonAscii, 'api.evil.com/caf//test')
  assert.equal(/[^\x20-\x7e]/.test(cleanedNonAscii), false)

  const longUrl = `https://api.example.com/${'a'.repeat(300)}`
  const truncated = sanitizeCoreText(longUrl)
  assert.equal(truncated.length, 240)
  assert.ok(truncated.endsWith('...'))
})

test('buildL7ApprovalOsascriptArgs keeps crafted payloads strictly in argv and uses static on run argv script', () => {
  const baselineArgs = buildCoreArgs(
    { method: 'GET', host: 'api.github.com', port: 443, path: '/user' },
    'agy-demo'
  )

  const craftedBlocked = {
    method: 'POST\r\n" & do shell script "touch /tmp/pwn"',
    host: 'evil.example.com" & do shell script "id" & "\\',
    port: '443\x00\x1b',
    path: '/v1/run\n"end run\ntell application "Terminal" to do script "id"\u202e\u0007',
  }
  const craftedSandbox = '-e " & do shell script "open -a Calculator" \\ \r\n\x1b[31m🔥'

  for (const buildArgs of [buildCoreArgs, buildAgyArgs, buildCodexArgs]) {
    const args = buildArgs(craftedBlocked, craftedSandbox)

    assert.equal(args[0], '-e')
    assert.equal(args[1], baselineArgs[1])
    assert.equal(args[2], '--')
    assert.equal(args.length, 5)

    const script = args[1]
    assert.match(script, /^on run argv\b/)
    assert.match(script, /\bitem 1 of argv\b/)
    assert.match(script, /\bitem 2 of argv\b/)
    assert.match(script, /\bend run$/)
    assert.equal(script.includes('evil.example.com'), false)
    assert.equal(script.includes('do shell script'), false)
    assert.equal(script.includes('Terminal'), false)
    assert.equal(script.includes('Calculator'), false)
    assert.equal(script.includes('\\'), false)

    const [, , , argSandbox, argTarget] = args
    assert.ok(argSandbox.includes('-e " & do shell script "open -a Calculator" \\'))
    assert.ok(argTarget.includes('evil.example.com" & do shell script "id" & "\\'))
    assert.equal(/[\x00-\x1f\x7f]/.test(argSandbox), false)
    assert.equal(/[\x00-\x1f\x7f]/.test(argTarget), false)
    assert.equal(/[^\x20-\x7e]/.test(argSandbox), false)
    assert.equal(/[^\x20-\x7e]/.test(argTarget), false)
    assert.ok(argSandbox.length <= 240)
    assert.ok(argTarget.length <= 240)
  }
})

test('buildL7ApprovalOsascriptArgs truncates overly long URLs safely to <= 240 chars', () => {
  const args = buildCoreArgs(
    {
      method: 'GET',
      host: 'very-long-subdomain.api.example.com',
      port: 443,
      path: `/v1/${'segment/'.repeat(60)}`,
    },
    'agy-long-url-sandbox'
  )

  const targetDisplay = args[4]
  assert.equal(targetDisplay.length, 240)
  assert.ok(targetDisplay.startsWith('GET https://very-long-subdomain.api.example.com:443/v1/'))
  assert.ok(targetDisplay.endsWith('...'))
})

test('promptL7Approval respects auto-approve and non-gui-deny env guards', () => {
  const prevAuto = process.env.ORCA_OPENSHELL_AUTO_APPROVE_SCOPE
  const prevDisable = process.env.ORCA_OPENSHELL_DISABLE_POPUP
  try {
    process.env.ORCA_OPENSHELL_AUTO_APPROVE_SCOPE = 'workspace'
    assert.equal(
      promptCoreL7({ method: 'GET', host: 'example.com', port: 443, path: '/' }, 'sb'),
      'workspace'
    )

    delete process.env.ORCA_OPENSHELL_AUTO_APPROVE_SCOPE
    process.env.ORCA_OPENSHELL_DISABLE_POPUP = '1'
    assert.equal(
      promptCoreL7({ method: 'GET', host: 'example.com', port: 443, path: '/' }, 'sb'),
      'non-gui-deny'
    )
  } finally {
    if (prevAuto === undefined) delete process.env.ORCA_OPENSHELL_AUTO_APPROVE_SCOPE
    else process.env.ORCA_OPENSHELL_AUTO_APPROVE_SCOPE = prevAuto
    if (prevDisable === undefined) delete process.env.ORCA_OPENSHELL_DISABLE_POPUP
    else process.env.ORCA_OPENSHELL_DISABLE_POPUP = prevDisable
  }
})

test('L7_APPROVAL_APPLESCRIPT compiles cleanly with osacompile on macOS', { skip: process.platform !== 'darwin' }, () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'osascript-compile-'))
  const outScpt = path.join(tmpDir, 'l7-approval.scpt')
  try {
    execFileSync('osacompile', ['-o', outScpt, '-'], {
      input: CORE_SCRIPT,
      encoding: 'utf8',
    })
    assert.ok(fs.existsSync(outScpt))
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})
