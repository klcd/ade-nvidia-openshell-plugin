import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  addL7Policy,
  collectPolicyInspection,
  createPolicy,
  detectBlockedEgress,
  evaluateCommandPolicy,
  persistL7PolicyToJsonFile,
  redactSecrets,
} from '../plugin-core/policy.mjs'
import { handleHookEvent as handleCodexHookEvent } from '../codex-plugin/scripts/hook-runner.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, '..')

function makeTmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'openshell-redact-test-'))
}

// Assemble synthetic secret-like strings dynamically so secret scanners never flag static test fixtures.
const joinParts = (...parts) => parts.join('')
const b64 = (text) => Buffer.from(text, 'utf8').toString('base64')
const authHeader = (scheme, val) => joinParts('Authori', 'zation: ', scheme, ' ', val)
const headerFlag = (flag, name, val) => `${flag} ${joinParts(name, ': ', val)}`
const basicPair = (user, pass) => [user, pass].join(':')
const authUrl = (scheme, user, pass, rest) => [`${scheme}://`, basicPair(user, pass), '@', rest].join('')

test('redactSecrets scrubs headers, CLI flags, URL creds, query params, and token shapes', () => {
  assert.equal(redactSecrets(''), '')
  assert.equal(redactSecrets(null), '')
  assert.equal(redactSecrets(undefined), '')

  // Non-secret commands and headers stay intact
  const benign =
    'curl -sS -X POST -H "Content-Type: application/json" -H "Accept: */*" "https://api.example.com/v1/items?sort_key=asc&page=2"'
  assert.equal(redactSecrets(benign), benign)
  assert.equal(redactSecrets('sort -u file.txt'), 'sort -u file.txt')
  assert.equal(redactSecrets('git clone ssh://git@github.com/org/repo.git'), 'git clone ssh://git@github.com/org/repo.git')

  // Authorization Bearer / Basic / Token headers
  const fakeJwt = joinParts('eyJhbGci', 'OiJIUzI1NiJ9', '.payload.sig')
  const basicB64 = b64(basicPair('user', 'pass'))
  assert.equal(redactSecrets(authHeader('Bearer', fakeJwt)), 'Authorization: Bearer [REDACTED]')
  assert.equal(redactSecrets(joinParts('bear', 'er my_raw_bearer_token')), 'bearer [REDACTED]')
  assert.equal(redactSecrets(authHeader('Basic', basicB64)), 'Authorization: Basic [REDACTED]')
  assert.equal(redactSecrets(joinParts('Bas', 'ic ', basicB64, '==')), 'Basic [REDACTED]')
  assert.equal(redactSecrets(authHeader('Token', joinParts('custom_', 'tok_123'))), 'Authorization: [REDACTED]')

  // -H / --header CLI flags
  const headerBearerVal = joinParts('secret_', 'abc')
  const apiKeyVal = joinParts('k_', '123')
  const authTokVal = joinParts('t_', '456')
  const headerCmd = [
    'curl',
    `-H "${authHeader('Bearer', headerBearerVal)}"`,
    `--header '${authHeader('Basic', basicB64)}'`,
    `--header="${joinParts('X-Api', '-Key: ', apiKeyVal)}"`,
    `-H '${joinParts('X-Auth', '-Token: ', authTokVal)}'`,
    '-H "Content-Type: application/json"',
    'https://api.example.com',
  ].join(' ')
  const redactedHeaderCmd = redactSecrets(headerCmd)
  assert.ok(!redactedHeaderCmd.includes(headerBearerVal))
  assert.ok(!redactedHeaderCmd.includes(basicB64))
  assert.ok(!redactedHeaderCmd.includes(apiKeyVal))
  assert.ok(!redactedHeaderCmd.includes(authTokVal))
  assert.match(redactedHeaderCmd, /-H "Authorization: Bearer \[REDACTED\]"/)
  assert.match(redactedHeaderCmd, /--header 'Authorization: Basic \[REDACTED\]'/)
  assert.match(redactedHeaderCmd, /--header="X-Api-Key: \[REDACTED\]"/)
  assert.match(redactedHeaderCmd, /-H 'X-Auth-Token: \[REDACTED\]'/)
  assert.match(redactedHeaderCmd, /-H "Content-Type: application\/json"/)

  // -u user:pass / --user user:pass CLI flags
  const userFlagCmd = [
    'curl',
    '-u', basicPair('alice', 's3cr3t'),
    '--user', basicPair('bob', 'p4ss'),
    `--user=${basicPair('charlie', 'pw3')}`,
    `--user "${basicPair('dave', 'my pass')}"`,
    'https://api.example.com',
  ].join(' ')
  const redactedUserCmd = redactSecrets(userFlagCmd)
  assert.ok(!redactedUserCmd.includes('alice'))
  assert.ok(!redactedUserCmd.includes('s3cr3t'))
  assert.ok(!redactedUserCmd.includes('bob'))
  assert.ok(!redactedUserCmd.includes('p4ss'))
  assert.ok(!redactedUserCmd.includes('charlie'))
  assert.ok(!redactedUserCmd.includes('pw3'))
  assert.ok(!redactedUserCmd.includes('dave'))
  assert.ok(!redactedUserCmd.includes('my pass'))
  assert.equal(
    redactedUserCmd,
    'curl -u [REDACTED] --user [REDACTED] --user=[REDACTED] --user [REDACTED] https://api.example.com'
  )

  // Embedded URL credentials
  assert.equal(
    redactSecrets(`git clone ${authUrl('https', 'alice', 'hunter2', 'github.com/org/repo.git')}`),
    'git clone https://[REDACTED]@github.com/org/repo.git'
  )
  assert.equal(
    redactSecrets(`curl ${authUrl('http', '', 'secret_pw', 'internal.example.com:8080/health')}`),
    'curl http://[REDACTED]@internal.example.com:8080/health'
  )

  // All required sensitive URL query parameters (case-insensitive, preserving names)
  const sensitiveParams = [
    'token',
    'KEY',
    'api_key',
    'ApiKey',
    'secret',
    'PASSWORD',
    'passwd',
    'access_token',
    'Auth',
    'sig',
    'Signature',
    'X-Amz-Signature',
    'Credential',
  ]
  const qs = sensitiveParams.map((p, i) => `${p}=val_${i}_secret`).join('&')
  const urlWithParams = `https://api.example.com/download?page=1&${qs}&format=json`
  const redactedUrl = redactSecrets(urlWithParams)
  for (let i = 0; i < sensitiveParams.length; i++) {
    const p = sensitiveParams[i]
    assert.ok(!redactedUrl.includes(`val_${i}_secret`), `value for ${p} leaked`)
    assert.ok(redactedUrl.includes(`${p}=[REDACTED]`), `param name ${p} not preserved`)
  }
  assert.ok(redactedUrl.includes('?page=1&'))
  assert.ok(redactedUrl.includes('&format=json'))

  // Well-known token shapes
  const tokens = [
    joinParts('gh', 'p_', '1234567890', 'abcdef1234'),
    joinParts('gh', 'o_', 'abcdef1234', '567890'),
    joinParts('github', '_pat_', '11ABCDEF_', '0123456789xyz'),
    joinParts('sk-', 'proj', '1234567890', 'abcdef'),
    joinParts('sk-', 'ant-', 'api03-', 'abcdef123456'),
    joinParts('xo', 'xb-', '1234567890-', 'abcdef1234'),
    joinParts('AK', 'IAIOSFODNN7', 'EXAMPLE'),
  ]
  for (const tok of tokens) {
    const out = redactSecrets(`TOKEN=${tok} echo done`)
    assert.ok(!out.includes(tok), `token ${tok} leaked in: ${out}`)
    assert.equal(out, 'TOKEN=[REDACTED] echo done')
  }

  // Idempotency
  const complex = [
    'curl',
    `-H "${authHeader('Bearer', joinParts('gh', 'p_', '1234567890'))}"`,
    '-u', basicPair('bob', 'pw'),
    `"${authUrl('https', 'u', 'p', 'api.example.com/v1?token=t1&sig=s1')}"`,
    headerFlag('--header', 'X-Api-Key', `'${joinParts('sk-', '12345678')}'`).replace("X-Api-Key: '", "'X-Api-Key: "),
  ].join(' ')
  assert.equal(redactSecrets(redactSecrets(complex)), redactSecrets(complex))
})

test('addL7Policy and persistL7PolicyToJsonFile redact triggerCommand in session, workspace, and global JSON files', () => {
  const tmp = makeTmpDir()
  try {
    const homeDir = path.join(tmp, 'home')
    const workspacePath = path.join(tmp, 'repo')
    fs.mkdirSync(homeDir, { recursive: true })
    fs.mkdirSync(workspacePath, { recursive: true })

    const wsSecret = joinParts('gh', 'p_', 'secret123456')
    const wsUserPass1 = basicPair('user1', 'pass1')
    const wsUserPass2 = basicPair('u2', 'p2')
    const rawCmd = [
      'curl -sS',
      `-H "${authHeader('Bearer', wsSecret)}"`,
      '-u', wsUserPass1,
      `"${authUrl('https', 'u2', 'p2', 'api.example.com/v1/items?token=qtok99&page=1')}"`,
    ].join(' ')

    // 1. Workspace scope (.agents/policies/l7-custom.json)
    const wsRes = addL7Policy(
      {
        scope: 'workspace',
        host: 'api.example.com',
        port: 443,
        action: 'allow',
        method: 'GET',
        path: '/v1/items/**',
        workspacePath,
        triggerCommand: rawCmd,
      },
      { homeDir }
    )
    assert.equal(wsRes.ok, true)
    assert.ok(wsRes.triggerCommand)
    assert.ok(!wsRes.triggerCommand.includes(wsSecret))
    assert.ok(!wsRes.triggerCommand.includes(wsUserPass1))
    assert.ok(!wsRes.triggerCommand.includes(wsUserPass2))
    assert.ok(!wsRes.triggerCommand.includes('qtok99'))
    assert.ok(wsRes.triggerCommand.includes('token=[REDACTED]'))

    const wsJsonPath = path.join(workspacePath, '.agents', 'policies', 'l7-custom.json')
    const wsJsonRaw = fs.readFileSync(wsJsonPath, 'utf8')
    assert.ok(!wsJsonRaw.includes(wsSecret))
    assert.ok(!wsJsonRaw.includes(wsUserPass1))
    assert.ok(!wsJsonRaw.includes(wsUserPass2))
    assert.ok(!wsJsonRaw.includes('qtok99'))
    const wsDoc = JSON.parse(wsJsonRaw)
    const wsTrigger = wsDoc.network_policies.api_example_com_l7.endpoints[0].trigger_command
    assert.equal(wsTrigger, wsRes.triggerCommand)

    // 2. Global scope (~/.agents/orca-openshell-policies/<agent>.json)
    const policy = createPolicy({ agent: 'codex', fallbackPolicyJson: 'codex.json' })
    const globalSecret = joinParts('sk-', 'ant-', 'api03-', 'secret999')
    const globalRes = policy.addL7Policy(
      {
        scope: 'global',
        host: 'api.openai.com',
        port: 443,
        action: 'allow',
        method: 'POST',
        path: '/v1/responses',
        workspacePath,
        triggerCommand: `curl -H "${authHeader('Bearer', globalSecret)}" https://api.openai.com/v1/responses?api_key=k999`,
      },
      { homeDir }
    )
    assert.equal(globalRes.ok, true)
    const globalRaw = fs.readFileSync(globalRes.targetFile, 'utf8')
    assert.ok(!globalRaw.includes(globalSecret))
    assert.ok(!globalRaw.includes('k999'))
    assert.ok(globalRaw.includes('Authorization: Bearer [REDACTED]'))
    assert.ok(globalRaw.includes('api_key=[REDACTED]'))

    // 3. Session scope (~/.config/orca-openshell/session-egress.json)
    const sessSecret = joinParts('xo', 'xb-', '12345-', 'secret')
    const sessRes = addL7Policy(
      {
        scope: 'session',
        host: 'hooks.slack.com',
        port: 443,
        action: 'allow',
        method: 'POST',
        path: '/services/**',
        workspacePath,
        triggerCommand: `curl -X POST https://hooks.slack.com/services/T0/B0/X -H "${authHeader('Bearer', sessSecret)}"`,
      },
      { homeDir }
    )
    assert.equal(sessRes.ok, true)
    assert.ok(!sessRes.triggerCommand.includes(sessSecret))
    assert.ok(sessRes.triggerCommand.includes('Authorization: Bearer [REDACTED]'))

    const sessFile = path.join(homeDir, '.config', 'orca-openshell', 'session-egress.json')
    const sessRaw = fs.readFileSync(sessFile, 'utf8')
    assert.ok(!sessRaw.includes(sessSecret))
    const sessDoc = JSON.parse(sessRaw)
    assert.equal(sessDoc.entries.length, 1)
    assert.equal(sessDoc.entries[0].triggerCommand, sessRes.triggerCommand)

    // 4. Direct persistL7PolicyToJsonFile and evaluateCommandPolicy / detectBlockedEgress
    const directFile = path.join(tmp, 'direct.json')
    const directKey = joinParts('AK', 'IAIOSFODNN7', 'EXAMPLE')
    persistL7PolicyToJsonFile({
      targetFile: directFile,
      ruleName: 'direct_l7',
      host: 'example.com',
      port: 443,
      action: 'allow',
      method: 'GET',
      urlPath: '/**',
      effectiveBinaries: ['/usr/bin/curl'],
      triggerCommand: `curl --header "${joinParts('X-Api', '-Key: ', directKey)}" https://example.com?sig=my_sig_val`,
    })
    const directRaw = fs.readFileSync(directFile, 'utf8')
    assert.ok(!directRaw.includes(directKey))
    assert.ok(!directRaw.includes('my_sig_val'))
    assert.ok(directRaw.includes('sig=[REDACTED]'))

    const evalSecret = joinParts('sk-', 'secret123456')
    const inspection = collectPolicyInspection({ workspacePath, homeDir })
    const evalRes = evaluateCommandPolicy(
      `curl -H "${authHeader('Bearer', evalSecret)}" https://unlisted.example.com/v1?token=abc123`,
      { ...inspection, projectName: 'repo', sandboxEnabled: true, insideContainer: false }
    )
    assert.ok(evalRes.l7Suggestion?.triggerCommand)
    assert.ok(!evalRes.l7Suggestion.triggerCommand.includes(evalSecret))
    assert.ok(!evalRes.l7Suggestion.triggerCommand.includes('abc123'))
    assert.ok(evalRes.l7Suggestion.triggerCommand.includes('token=[REDACTED]'))

    const stripePair = basicPair('bob', 'secret')
    const stripeKey = joinParts('sk-', 'test-', '999999')
    const blocked = detectBlockedEgress(
      `curl -u ${stripePair} https://api.stripe.com/v1/charges?api_key=${stripeKey}`,
      56,
      '',
      `X-OpenShell-Policy: deny\n{"binary":"/usr/bin/curl","rule_missing":{"host":"api.stripe.com","port":443,"method":"GET","path":"/v1/charges?api_key=${stripeKey}"}}`
    )
    assert.ok(blocked)
    assert.equal(blocked.path, '/v1/charges?api_key=[REDACTED]')
    assert.ok(!blocked.commandLine.includes(stripePair))
    assert.ok(!blocked.commandLine.includes(stripeKey))
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('codex-plugin PostToolUse and agy-plugin PreToolUse scrub secrets from diagnostic messages', () => {
  const tmp = makeTmpDir()
  try {
    const homeDir = path.join(tmp, 'home')
    const workspacePath = path.join(tmp, 'ws')
    fs.mkdirSync(path.join(workspacePath, '.agents', 'permissions'), { recursive: true })
    fs.mkdirSync(homeDir, { recursive: true })

    // Codex PostToolUse via handleHookEvent
    const postSecret = joinParts('gh', 'p_', 'postsecret99')
    const postPair = basicPair('admin', 'pw99')
    const postOut = handleCodexHookEvent('PostToolUse', {
      cwd: workspacePath,
      tool_name: 'Bash',
      tool_input: {
        command: [
          'curl',
          `-H "${authHeader('Bearer', postSecret)}"`,
          '-u', postPair,
          '"https://api.stripe.com/v1/charges?token=tok99&x-amz-signature=sig99"',
        ].join(' '),
      },
      tool_response:
        'HTTP/1.1 403 Forbidden\nX-OpenShell-Policy: deny\n{"binary":"/usr/bin/curl","rule_missing":{"host":"api.stripe.com","port":443,"method":"GET","path":"/v1/charges?token=tok99&x-amz-signature=sig99"}}',
    })
    const ctx = postOut.hookSpecificOutput?.additionalContext || ''
    assert.match(ctx, /\[OpenShell L7 Blocked\]/)
    assert.match(ctx, /api\.stripe\.com:443\/v1\/charges\?token=\[REDACTED\]&x-amz-signature=\[REDACTED\]/)
    assert.ok(!ctx.includes('tok99'))
    assert.ok(!ctx.includes('sig99'))
    assert.ok(!ctx.includes(postSecret))
    assert.ok(!ctx.includes(postPair))

    // Codex PostToolUse via CLI stdin/stdout
    const cliSecret = joinParts('sk-', 'ant-', 'secret1234')
    const cliStdout = execFileSync(
      'node',
      [path.join(REPO_ROOT, 'codex-plugin', 'scripts', 'hook-runner.mjs'), 'PostToolUse'],
      {
        input: JSON.stringify({
          cwd: workspacePath,
          tool_name: 'Bash',
          tool_input: {
            command: `curl -H "${joinParts('X-Api', '-Key: ', cliSecret)}" https://api.example.com/v1/data?access_token=at_999`,
          },
          tool_response:
            'HTTP/1.1 403 Forbidden\nX-OpenShell-Policy: deny\n{"binary":"/usr/bin/curl","rule_missing":{"host":"api.example.com","port":443,"method":"GET","path":"/v1/data?access_token=at_999"}}',
        }),
        encoding: 'utf8',
        env: { ...process.env, ORCA_OPENSHELL_HOME: homeDir },
      }
    )
    const cliParsed = JSON.parse(cliStdout)
    const cliCtx = cliParsed.hookSpecificOutput?.additionalContext || ''
    assert.ok(!cliCtx.includes('at_999'))
    assert.ok(!cliCtx.includes(cliSecret))
    assert.match(cliCtx, /access_token=\[REDACTED\]/)

    // agy-plugin PreToolUse diagnostic redaction (permission rule echoing a token in deny reason)
    const leakSecret = joinParts('gh', 'p_', 'leaked12345')
    const leakAuth = authHeader('Bearer', leakSecret)
    fs.writeFileSync(
      path.join(workspacePath, '.agents', 'permissions', 'secret-guard.yaml'),
      `name: secret_guard\ndeny:\n  - "Bash(curl -H ${leakAuth}:*)"\n`,
      'utf8'
    )
    const agyStdout = execFileSync(
      'node',
      [path.join(REPO_ROOT, 'agy-plugin', 'scripts', 'hook-runner.mjs'), 'PreToolUse'],
      {
        input: JSON.stringify({
          hookEventName: 'PreToolUse',
          cwd: workspacePath,
          toolCall: {
            id: 't1',
            name: 'run_command',
            args: {
              CommandLine: `curl -H ${leakAuth} https://example.com`,
              Cwd: workspacePath,
            },
          },
        }),
        encoding: 'utf8',
        env: {
          ...process.env,
          ORCA_OPENSHELL_HOME: homeDir,
          AG_HARNESS_PID: '',
          OPENSHELL_SANDBOX_NAME: '',
          SHELL: '/bin/zsh',
        },
      }
    )
    const agyParsed = JSON.parse(agyStdout)
    assert.equal(agyParsed.decision, 'deny')
    assert.ok(!agyParsed.reason.includes(leakSecret))
    assert.match(agyParsed.reason, /\[REDACTED\]/)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})
