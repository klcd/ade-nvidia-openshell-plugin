#!/usr/bin/env node
// Coordinator-side CLI: queue a folder policy for the next agent launch in a worktree, then start
// the worker with `orca orchestration worker-start --worktree new-child --name <same name>`.
// Needs Node >= 22.18 (runs TypeScript directly).

import * as path from 'node:path'
import { parseArgs } from 'node:util'
import { type LaunchRequest, PolicyError, parseRequest, planSandbox, renderPolicy } from '../src/policy.ts'
import { listRequests, removeRequest, requestFileName, resolveGitDirs, stateHome, writeRequest } from '../src/store.ts'

const USAGE = `orca-openshell <command>

Commands:
  request --worktree <name|path> [--rw <dir>]... [--ro <dir>]... [--no-git] [--image <ref>]
      Queue a sandbox policy for the next agent launch in that worktree. --worktree is the
      --name you pass to \`orca orchestration worker-start\` (or the worktree's branch, display
      name or absolute path). --rw paths are relative to the worktree (or absolute); with no
      --rw the agent may write the whole worktree. The worktree stays readable either way.
  preview --worktree-path <abs path> [--rw <dir>]... [--ro <dir>]... [--no-git]
      Print the filesystem policy a request would produce, without queueing it.
  list            Show queued requests.
  clear [--worktree <name|path>]
                  Remove one queued request, or all of them.

Example:
  orca-openshell request --worktree api-fix --rw src/api --rw tests/api
  orca orchestration worker-start --worktree new-child --name api-fix --agent claude --spec "..."
`

function main(argv: string[]): number {
  const [command, ...rest] = argv
  const { values } = parseArgs({
    args: rest,
    options: {
      worktree: { type: 'string' },
      'worktree-path': { type: 'string' },
      rw: { type: 'string', multiple: true },
      ro: { type: 'string', multiple: true },
      'no-git': { type: 'boolean' },
      image: { type: 'string' },
      json: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' }
    },
    strict: true
  })
  const home = stateHome()

  if (!command || values.help || command === 'help') {
    process.stdout.write(USAGE)
    return command ? 0 : 1
  }

  const draft = (worktree: string): LaunchRequest =>
    parseRequest({
      version: 1,
      worktree,
      readWrite: values.rw ?? [],
      readOnly: values.ro ?? [],
      allowGit: !values['no-git'],
      ...(values.image ? { image: values.image } : {}),
      createdAt: new Date().toISOString()
    })

  switch (command) {
    case 'request': {
      if (!values.worktree) throw new PolicyError('--worktree is required')
      const worktree = path.isAbsolute(values.worktree) ? path.resolve(values.worktree) : values.worktree
      const request = draft(worktree)
      // Validate relative paths now, against a placeholder root, so mistakes surface here.
      planSandbox('/__worktree__', request, null)
      const file = writeRequest(home, request)
      if (values.json) process.stdout.write(`${JSON.stringify({ file, request })}\n`)
      else process.stdout.write(`queued ${file}\n`)
      return 0
    }
    case 'preview': {
      const root = values['worktree-path']
      if (!root || !path.isAbsolute(root)) throw new PolicyError('--worktree-path <absolute path> is required')
      const plan = planSandbox(root, draft(root), resolveGitDirs(root))
      process.stdout.write(renderPolicy(plan, ''))
      process.stdout.write(`\n# mounts\n${plan.mounts.map((m) => `#   ${m.read_only ? 'ro' : 'rw'} ${m.source}`).join('\n')}\n`)
      return 0
    }
    case 'list': {
      const all = listRequests(home)
      if (values.json) process.stdout.write(`${JSON.stringify(all)}\n`)
      else if (all.length === 0) process.stdout.write('no queued requests\n')
      else
        for (const { file, request, error } of all) {
          process.stdout.write(
            request
              ? `${request.worktree}: rw=[${request.readWrite.join(', ') || '<worktree>'}] ro=[${request.readOnly.join(', ')}] git=${request.allowGit}\n`
              : `${file}: INVALID (${error})\n`
          )
        }
      return 0
    }
    case 'clear': {
      const all = listRequests(home)
      const targets = values.worktree
        ? all.filter((r) => path.basename(r.file) === requestFileName(values.worktree as string))
        : all
      for (const t of targets) removeRequest(t.file)
      process.stdout.write(`removed ${targets.length} request(s)\n`)
      return 0
    }
    default:
      process.stderr.write(`unknown command: ${command}\n\n${USAGE}`)
      return 1
  }
}

try {
  process.exitCode = main(process.argv.slice(2))
} catch (e) {
  process.stderr.write(`orca-openshell: ${(e as Error).message}\n`)
  process.exitCode = 1
}
