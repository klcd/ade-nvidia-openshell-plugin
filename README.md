# OpenShell Sandbox for Orca

An Orca plugin that runs agent launches — including orchestration workers started with
`orca orchestration worker-start` — inside [NVIDIA OpenShell](https://docs.nvidia.com/openshell/latest/)
sandboxes, with a filesystem policy generated for each launch. A coordinator can confine
each worker to a specific folder or set of folders.

## How it works

```
coordinator                         Orca                               this plugin (worker)
───────────                         ────                               ────────────────────
orca-openshell request \
  --worktree api-fix --rw src/api   ──► ~/.config/orca-openshell/requests/api-fix.json
orca orchestration worker-start \
  --worktree new-child --name api-fix --agent claude ...
                                    creates worktree, then
                                    agent.launch.before ──────────────► match request to workspace
                                                                        write launches/<id>/
                                                                          policy.yaml  driver.json
                                                                          inner.sh     launch.sh
                                    ◄──────────── command = sh launches/<id>/launch.sh
                                    terminal runs:
                                    openshell sandbox create --no-keep --policy policy.yaml
                                      --driver-config-json {bind mounts} -- sh -c 'cd <wt> && exec claude ...'
```

- **Hook:** `agent.launch.before`, registered with `onError: "deny"`. If the plugin crashes or
  takes longer than 2 s, Orca refuses the launch instead of starting it unsandboxed.
- **Matching:** the hook's event carries no orchestration task id, so requests are keyed by
  worktree: the `--name` given to `worker-start`, or the branch, display name, folder name or
  absolute path. A request is *consumed* by the first launch it matches, so each request applies
  to exactly one worker.
- **Policy:** the worktree is readable, only the `--rw` folders are writable, plus the repo's git
  dir unless `--no-git` is given. It is enforced twice:
  - *Landlock* `filesystem_policy`, with `compatibility: hard_requirement`, so a sandbox that
    can't enforce it fails to start rather than running unconfined.
  - *bind mounts:* the worktree is mounted read-only, with read-write mounts for the `--rw`
    folders on top. Paths are mounted at their host location, so absolute paths in prompts still
    work.
- **Base policy:** your `basePolicyFile` (network rules, process identity, …) is appended to every
  generated policy.
- **Environment:** variables matching `forwardEnvPrefixes` (default `ORCA_`) are copied into the
  sandbox with `--env`, so the worker can still reach Orca.
- **Audit trail:** every launch leaves `~/.config/orca-openshell/launches/<id>/` behind, with the
  request, the policy and the exact command.

## Modes

| `mode` setting        | Behaviour                                                                                                       |
| --------------------- | --------------------------------------------------------------------------------------------------------------- |
| `requested` (default) | Only launches with a queued request are sandboxed; everything else passes untouched.                            |
| `all`                 | Every local agent launch is sandboxed; without a request the agent may write its whole worktree. Launches that can't be confined (remote hosts, no workspace) are refused. |

## Setup

1. **OpenShell gateway** using the Docker (or Podman/VM) driver, with bind mounts enabled. This
   lets sandboxes see host files, which is the point here, but read
   [the warning](https://docs.nvidia.com/openshell/latest/how-it-works/sandboxes/runtimes.md) first:

   ```toml
   [openshell.drivers.docker]
   allow_driver_config = true
   enable_bind_mounts = true

   [openshell.drivers.docker.resource_admission]
   enabled = false
   ```

2. **A sandbox image** that contains the agent CLIs you launch (`claude`, `codex`, …) and the
   `orca` CLI if workers must report back. Set it as the plugin's `image` setting.
3. **A base policy fragment** with `network_policies` that let the agent reach its model API (and
   Orca, see below). Set its path as `basePolicyFile`. Without network rules the agent can't talk
   to its model.
4. **Credentials** through OpenShell providers (`providers` setting), not env vars, so the agent
   can't read them.
5. **Load the plugin:**

   ```sh
   orca plugin validate . --json
   orca plugin dev watch .     # asks for approval: trusted-worker + workspace:read + settings:own
   ```

6. **Put `bin/orca-openshell.ts` on the coordinator's PATH** (needs Node ≥ 22.18).

## Coordinator usage

```sh
orca-openshell request --worktree api-fix --rw src/api --rw tests/api --ro /srv/fixtures
orca orchestration worker-start --worktree new-child --name api-fix --agent claude --spec "..."

orca-openshell list                     # queued, not yet consumed
orca-openshell preview --worktree-path /path/to/wt --rw src   # print the policy, queue nothing
orca-openshell clear [--worktree api-fix]
```

Give each confined worker its own worktree (`new-child` / `new-top-level`). Workers started with
`--worktree current` share the coordinator's workspace, so a request keyed to it would go to
whichever launch happens first there.

## Development

```sh
node --test src/            # unit tests: policy builder + hook (via test/fake-orca.ts)
orca plugin validate . --json
```

`orca plugin test` and `orca plugin types` need Orca's bundled `resources/plugins`, which the Nix
package of Orca 1.4.269 doesn't ship. That's why the hook tests use a small fake of the worker API
(`test/fake-orca.ts`) rather than `orca/testing`.

## Not verified yet

These assumptions are written down in the code; check them against a real setup:

- **`workspace.list` row shape:** the code reads `id`, `path`, `name` / `displayName` / `branch`
  and `hostId`, defensively.
- **Settings shape:** `settings.get` might return the values directly or under `values`; both are
  handled.
- **The original `command`:** Orca's command line for the agent may reference host-only paths
  (e.g. an absolute path to the agent binary, or Orca's hook wrappers) that don't exist in the
  image. Check `launches/<id>/inner.sh` after a first real launch.
- **OpenShell's foreground behaviour:** whether `openshell sandbox create --no-keep -- <cmd>`
  attaches a TTY in the foreground the way Orca's terminal expects.

## Roadmap

- **Chat launches.** Orca can start workers as chats instead of terminals (per the user's agent
  tab setting). `agent.launch.before` only hooks CLI launches in a terminal, so chat workers are
  **not sandboxed** today. For now, set the agent to open as a terminal for sandboxed work. Later,
  we want sandboxed workers to be able to launch as chats as well; this needs an Orca hook or
  launch option that covers chat sessions.
- **Orca connectivity from inside the sandbox.** The workload has no direct network. Workers that
  call `orca orchestration ...` (`ask`, `worker_done`, …) need the `orca` CLI in the image and a
  network rule to the Orca runtime (e.g. its websocket transport with `ORCA_PAIRING_CODE`).
  Forwarded `ORCA_*` variables include session tokens, which the sandboxed agent can read.
- **Orca's own agent hooks** (status, `agent.tool.*`) run via host-side wrappers. Check which still
  fire from inside the sandbox.
- **Remote hosts:** SSH and remote Orca workspaces are refused for now.
- **Session restores** aren't hooked by Orca, so a restored session runs unsandboxed.
- **Optional `agent.tool.before` guard** that refuses Claude Code file tools outside the allowed
  folders, to give the agent clearer error messages.
- **Network policy per request** (`--allow-host`), using OpenShell's live-reloadable
  `network_policies`.
