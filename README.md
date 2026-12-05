# ADE NVIDIA OpenShell Plugin (`ade-nvidia-openshell-plugin`)

![OpenShell Bridge for Orca](orca-plugin/assets/cover.jpg)

Run **Claude Code**, **Google Antigravity**, and **OpenAI Codex** in disposable Linux sandboxes managed by **NVIDIA OpenShell**—both standalone and natively integrated with **Orca** (including Structured Chat Mode, Terminal Mode, L7 Egress Approval Popups, and in-sandbox worker orchestration).

## Why OpenShell Bridge? Zero-Leak Coding on Your Own Machine

When you code on your personal or work laptop in an agentic IDE like **Orca**, you want AI agents to be productive—reading code, running test suites, installing tools—**without trusting them with direct access to your computer**:

- **Zero host leakage**: Your personal files, `~/.ssh` keys, cloud credentials, browser sessions, and unrelated repositories stay completely outside the agent's reach.
- **No blind outbound traffic**: Every outbound connection is denied by default and mediated by an L7 HTTP proxy (`binary`, `host`, `port`, `method`, `path`) with interactive approval popups when an agent hits a new endpoint.
- **Zero-effort sandbox provisioning**: Ideally, you shouldn't have to care *how* or *where* the sandbox is provisioned. **NVIDIA OpenShell** handles sandbox creation, kernel isolation, credential injection, and cleanup across **local Docker/Podman/MicroVMs** or a **remote Kubernetes/K3s cluster** (`openshell gateway select`), while this plugin weaves it seamlessly into Orca.

### What NVIDIA OpenShell Is & Typical Use Cases

[NVIDIA OpenShell](https://docs.nvidia.com/openshell/latest/about/overview) (an open-source CNCF Sandbox runtime for autonomous AI agents) solves the agent capability-vs-risk tradeoff by enforcing security **outside the agent process** across a **Gateway**, trusted **Supervisor**, and **Sandbox** boundary:

- **Kernel-level isolation**: **Landlock** confines filesystem access strictly to the staged project worktree; **seccomp** and non-root execution with zero Linux capabilities block privilege escalation and intercept raw TCP/DNS calls.
- **Provider credential isolation**: Real API keys remain outside the sandbox in OpenShell Providers; agents see only opaque placeholders, and the Supervisor injects secrets solely on approved requests.
- **Formally verified policies**: OpenShell's policy prover flags risky policy changes (such as new credentialed hosts or HTTP methods) before they go live.
- **Typical OpenShell use cases**: Secure local/remote coding agents (`Claude Code`, `Codex`, `OpenCode`, `GitHub Copilot CLI`), private enterprise development routed to self-hosted inference endpoints, version-controlled compliance policies, and portable environments across laptops and K3s clusters.

![Zero-Leak Isolation Architecture](orca-plugin/assets/screenshot-architecture.jpg)

For detailed Orca orchestration architecture and usage, see [`docs/ORCA_INTEGRATION.md`](docs/ORCA_INTEGRATION.md).

The repository includes:
- A trusted Orca launch hook & policy inspector plugin in [`orca-plugin/`](orca-plugin/) (`local.openshell-bridge`) that routes terminal launches of `claude`, `antigravity`/`agy`, and `codex` into isolated OpenShell sandboxes and adds an interactive **OpenShell Policies** sidebar panel coupling allowed policies to compatible CLI commands.
- A host-side FIFO delegation broker (`orca-delegation`) that allows a sandboxed coordinator agent to securely spawn and supervise worker agents in separate OpenShell sandboxes without exposing host sockets or Orca runtime tokens.
- Dedicated Orca Landlock & network policies in [`policies/`](policies/).

```mermaid
flowchart LR
    Orca[Orca Runtime / CLI] --> Hook[orca-plugin hook]
    Hook --> Bridge[TypeScript bridge]
    Bridge -->|stage workspace & policy| OS[OpenShell Gateway]
    OS --> Box[Disposable Linux Sandbox]
    Box <-->|FIFO over OpenShell exec| Broker[Host Delegation Broker]
    Broker -->|bounded worker-start/show/read/check/send| Orca
    Box -->|conflict-safe workspace merge| Bridge
    Bridge --> Host[Host Workspace]
```

## Quick start

Requirements: Docker with a running daemon, the OpenShell CLI, Orca CLI (`1.4.248+`), Bash, Python 3, and Bun to bundle the TypeScript source. `yq` is optional for YAML policies.

From the repository root:

```sh
./install.sh
./scripts/install-orca-host.sh
orca plugin install "$(pwd)/orca-plugin" --json
export PATH="$HOME/.local/bin:$PATH"
```

1. `./install.sh` builds the four local container images (`openshell-base:latest`, `openshell-claude:latest`, `openshell-antigravity:latest`, `openshell-codex:latest`), imports OpenShell provider profiles, and installs standalone wrappers.
2. `./scripts/install-orca-host.sh` bundles and installs `agent-box` (`claude-box`, `agy-box`, `codex-box`), `orca-delegation`, `orca-delegation-shim.js`, the Orca policies under `~/.agents/orca-openshell-policies/`, and configures Orca's `agentCmdOverrides` so **both Chat Mode (`--surface chat`) and Terminal Mode (`--surface terminal`)** launch inside OpenShell sandboxes.
- `orca plugin install` activates the `agent.launch.before` hook, the **`Sandbox`** / **`Hostmode`** status bar toggle, and the **OpenShell Policies** inspector panel in Orca.

## Claude Code Plugin (`claude-plugin/`)

Install the native Claude Code plugin (`openshell-bridge`, requires Claude Code `2.1.326+`) directly from this repository's marketplace:

```text
/plugin install openshell-bridge --marketplace klcd/ade-nvidia-openshell-plugin
```

Or add from the shell:

```sh
claude plugin marketplace add klcd/ade-nvidia-openshell-plugin
claude plugin install openshell-bridge@klcd-openshell
```

See [`claude-plugin/README.md`](claude-plugin/README.md) for commands (`/openshell`, `/openshell-toggle`, `/openshell-doctor`), the 4-tab interactive control pane (`Egress`, `FS`, `Setup`, `Settings`), and native `Bash` sandbox routing with `$.ui.ask` L7 egress approval.

## Google Antigravity Plugin (`agy-plugin/`)

Install the native Antigravity plugin (`openshell-bridge`, bundling an MCP server + interactive MCP App UI, `SessionStart`/`PreToolUse` hooks, skills, `openshell-security` custom agent, and rules) in Antigravity CLI, Antigravity App, or Antigravity IDE:

```sh
agy plugin validate --strict ./agy-plugin
agy plugin install ./agy-plugin
# Or directly from GitHub:
agy plugin install https://github.com/klcd/ade-nvidia-openshell-plugin/tree/master/agy-plugin
```

See [`agy-plugin/README.md`](agy-plugin/README.md) for MCP tools (`openshell_dashboard`, `openshell_doctor`, `openshell_toggle_mode`, `openshell_add_l7_rule`, `openshell_test_command`), lifecycle hooks, skills (`/openshell-dashboard`, `/openshell-egress`, `/openshell-doctor`), and `agy --agent openshell-security`.

### OpenAI Codex Plugin (`codex-plugin/`)

A self-contained OpenAI Codex plugin (`openshell-bridge` in [`codex-plugin/`](codex-plugin/)) works alongside Codex CLI (`codex-cli >= 0.172.0`) and shares `~/.config/orca-openshell/` state with Orca, Claude Code, Antigravity, and Paseo:

```sh
# Add the local repository marketplace and install openshell-bridge
codex plugin marketplace add .
codex plugin add openshell-bridge@klcd-openshell
```

See [`codex-plugin/README.md`](codex-plugin/README.md) for Codex `SessionStart`/`PreToolUse`/`PostToolUse` hooks, stdio MCP tools (`openshell_status`, `openshell_doctor`, `openshell_toggle_mode`, `openshell_add_l7_rule`, `openshell_remove_temp_l7_rule`, `openshell_sandbox_action`, `openshell_test_command`), and skills (`openshell-status`, `openshell-egress`, `openshell-doctor`).

### Paseo Plugin (`paseo-plugin/`)

A native TypeScript Paseo plugin (`openshell-bridge` in [`paseo-plugin/`](paseo-plugin/), targeting `@getpaseo/plugin >= 0.16.2`) adds a React Native/Web **OpenShell Bridge** screen, workspace panel, command center entry, native `defineAgentTool` tools (`openshell_exec`, `openshell_inspect`, `openshell_doctor`, `openshell_toggle_mode`, `openshell_add_l7_rule`, `openshell_remove_temp_l7_rule`, `openshell_sandbox_action`, `openshell_test_command`), and `agent.create.before` / `agent.open.before` hooks:

```sh
paseo daemon config set pluginsEnabled true
paseo plugin add ./paseo-plugin
```

See [`paseo-plugin/README.md`](paseo-plugin/README.md) for RPC schemas, UI tabs, and setup details.

### Building & Extending Local Sandbox Dockerfiles

All sandbox images are built locally from [`docker/`](docker/) using a layered `FROM openshell-base:latest` hierarchy:

| Image Tag | Dockerfile | Contents |
| :--- | :--- | :--- |
| `openshell-base:latest` | [`docker/Dockerfile.base`](docker/Dockerfile.base) | `node:20-bookworm`, `build-essential`, `make`, `git`, `curl`, `ripgrep`, `jq`, `python3`/`pip`/`venv`, Go (`ARG GO_VERSION=1.26.2`), non-root `ubuntu` user, and `/home/ubuntu/.* -> /sandbox/.*` Landlock symlinks |
| `openshell-claude:latest` | [`docker/Dockerfile.claude`](docker/Dockerfile.claude) | Inherits `openshell-base:latest`, adds `@anthropic-ai/claude-code` and [`docker/combine-skills.sh`](docker/combine-skills.sh) |
| `openshell-codex:latest` | [`docker/Dockerfile.codex`](docker/Dockerfile.codex) | Inherits `openshell-base:latest`, adds `@openai/codex` |
| `openshell-antigravity:latest` | [`docker/Dockerfile.antigravity`](docker/Dockerfile.antigravity) | Inherits `openshell-base:latest`, adds the Linux `agy` / `antigravity` CLI (`arm64` / `amd64`) |

#### Rebuild all or individual images

```sh
# Recommended: rebuild all 4 images in order
./install.sh --rebuild

# Or build manually (openshell-base:latest MUST be built first)
docker build --build-arg GO_VERSION=1.26.2 -t openshell-base:latest -f docker/Dockerfile.base docker
docker build -t openshell-claude:latest -f docker/Dockerfile.claude docker
docker build -t openshell-codex:latest -f docker/Dockerfile.codex docker
docker build -t openshell-antigravity:latest -f docker/Dockerfile.antigravity docker
```

#### Extend with your own tools, languages, or packages

1. **Extend the shared base (`docker/Dockerfile.base`)** if every agent (`claude`, `codex`, `antigravity`) should get the tool (for example Rust, `uv`, `pnpm`, `bun`, `gh`, or extra `apt` libraries). Add your install steps before `USER ubuntu`, then run `./install.sh --rebuild`.
2. **Extend a single agent with an overlay `Dockerfile`** without touching tracked repo files—build from the base agent image and re-tag the result with the expected image name:

   ```dockerfile
   FROM openshell-claude:latest

   USER root
   RUN apt-get update && apt-get install -y --no-install-recommends \
       gh postgresql-client \
     && rm -rf /var/lib/apt/lists/*
   RUN curl -LsSf https://astral.sh/uv/install.sh | env UV_INSTALL_DIR=/usr/local/bin sh

   USER ubuntu
   WORKDIR /sandbox
   CMD ["bash"]
   ```

   ```sh
   docker build -t openshell-claude:latest -f Dockerfile.claude.local .
   ```

> [!IMPORTANT]
> When customizing any sandbox Dockerfile, preserve three OpenShell contracts:
> - **End with `USER ubuntu` and `WORKDIR /sandbox`**: OpenShell enforces non-root execution with zero Linux capabilities.
> - **Install binaries in `/usr/local/bin` (read-only at runtime) and keep runtime writes in `/sandbox` or `/tmp`**: Landlock blocks runtime writes outside `/sandbox`, `/tmp`, and declared agent state paths.
> - **Keep the expected tags (`openshell-base:latest`, `openshell-claude:latest`, `openshell-codex:latest`, `openshell-antigravity:latest`)**: `agent-box`, **`Setup`**, and **Sandbox Container Images** inspect those tags directly. If a newly added binary needs outbound network access, add its path and host rule in **OpenShell Policies → Egress** (and import updated images into `containerd` / your registry when targeting remote K3s).

### Standalone usage

```sh
claude-box -p "Summarize the current changes"
agy-box --prompt "Explain Landlock briefly"
codex-box app-server
```

### Orca Chat Mode, Terminal Mode & Policy Inspector

![OpenShell Policies Panel & Status Bar](orca-plugin/assets/screenshot-panel-overview.png)

See [`orca-plugin/README.md`](orca-plugin/README.md) for the complete plugin behavior reference and [`docs/ORCA_INTEGRATION.md`](docs/ORCA_INTEGRATION.md) for orchestration details:

- **1-Click Per-Worktree Sandbox Toggle (`On` ↔ `Off / Host Mode`)**: Click the **`Sandbox`** / **`Hostmode`** status bar item at the bottom of Orca (or the **Sandbox** toggle inside the **OpenShell Policies** panel) to flip sandboxing for the active git worktree (`~/.config/orca-openshell/sandbox-mode.json`), complete with synchronized switching spinners. Both Terminal Mode (`agent.launch.before`) and Chat Mode (`claude-box`, `codex-box`, `agent-box`) respect this per-worktree setting immediately, and child worktrees inherit their parent worktree's sandbox state automatically.
- **Interactive "Test in Sandbox" Evaluator & Live Runner**: Enter any command in the **OpenShell Policies** panel to evaluate it against `DENY > ASK > ALLOW` permission rules, Landlock write paths, and L7 egress rules **and execute it live** inside the active worktree's OpenShell sandbox (or on the host when `Sandbox` is `Host`), displaying exit code, duration, `stdout`, `stderr`, and 1-click L7 rule buttons if an outbound request was blocked.
- **Compact 4-Tab Inspector (`Egress`, `Filesystem`, `Setup`, `Settings`) with Opaque Hover Tooltips**:
  - **Egress**: Foldable HTTPS/L7 host cards with inner binary pills (`agy`, `claude`, `codex`, `curl`, `gh`) and HTTP `METHOD /path/**` sub-cards; hovering any inner pill or sub-card shows the container binary path, rationale, and source policy file. Includes `+ Add Egress Rule` for `Session`, `Project`, or `Global` scopes, plus **`Temporary`** badges for live child-worktree subagent policies.
  - **Filesystem**: Active tab sandbox lifecycle controls (`Pause`, `Resume`, `Delete` with automatic pre-delete workspace download/sync), Landlock filesystem mounts, credential placeholders, and allowed binaries.
  - **Setup**: Live environment readiness banner (`Re-check All` / `OpenShell Doctor`), **Sandbox Container Images** availability (`openshell-base`, `openshell-antigravity`, `openshell-claude`, `openshell-codex`) with missing-image alarms (`Sandbox ⚠️` in the status bar + top warning banner), **OpenShell CLI** & **Gateway** reachability, **Host Bridge Wrappers**, **Agent L7 Base Policies**, **Native CLI Permission Sync**, and **Session Registry** checks.
  - **Settings**: Global **Default Sandbox State** (`Off` / `On`), per-tab **Auto-Pause When Idle** timeout, coordinator delegation/orchestration status, and configuration file paths.
- **Zero Host Capabilities (`"capabilities": []`)**: `local.openshell-bridge` runs as a `trusted-worker` with zero requested Orca host capabilities (`pty`, `worktrees`, `agents`, `git`, `browser`, `storage`, `network`, and `shell` are all unrequested).
- **Chat Mode (`surface: "chat"`)**:
  - **Claude & Codex**: Runs `claude-box` / `codex-box` with `ORCA_STRUCTURED_SESSION=1` over full-duplex SSH streaming (`openshell sandbox ssh-config`), rewrites host/container paths in real time, and merges workspace changes and session transcripts back to the host at the end of every turn.
  - **Antigravity**: Routes `localharness_external` shell commands into a dedicated per-session OpenShell sandbox (`ag-safe-o-...`) via `agy-chat-sandbox.ts` with a persistent SSH `ControlMaster` channel and bidirectional delta sync.
- **Interactive L7 Egress Approval Popup (2-LLM-Turn Flow)**: When a sandboxed command hits an unapproved outbound host or HTTP method/path (`403 Forbidden` / `X-OpenShell-Policy`), `agent-box` intercepts the block on the host, displays an interactive popup modal (`Session only`, `Project`, `Global`, or `Keep Blocked`), hot-reloads the running sandbox policy via `openshell policy set`, and automatically retries the command inside the same tool call.
- **Terminal Mode (`surface: "terminal"`)**: Launching any supported agent in an Orca terminal (`orca agent launch --agent claude --surface terminal`) wraps the interactive TUI inside an OpenShell sandbox via the `local.openshell-bridge` launch hook.
- **Remote K3s / Multi-Gateway Support**: Because workspace staging (`openshell sandbox create --upload`), file sync (`openshell sandbox download`), command execution (`openshell sandbox ssh-config`), and L7 policy updates (`openshell policy set`) all run over the `openshell` gateway API and SSH tunnels rather than local Docker bind-mounts, pointing `openshell gateway select <k3s-gateway>` at a remote K3s cluster runs sandboxes remotely without code changes.

### Scoped Subagent Orchestration & Temporary Worktree Policies

A sandboxed coordinator (in either **Chat Mode** or **Terminal Mode**) can act as an Orca orchestrator and spawn isolated subagent sandboxes with **per-subagent repository file scopes** and **LLM-authored temporary OpenShell L7 policies**:

1. **Automatic Grant (Recommended)**:
   Set `ORCA_AUTO_GRANT_DELEGATION=1` in your environment or add `<project>/.agents/delegation.json`:
   ```json
   {
     "autoGrant": true,
     "agents": ["claude", "antigravity", "codex"],
     "maxWorkers": 2,
     "maxDepth": 1,
     "allowNewWorktree": true,
     "allowDynamicPolicies": true,
     "allowedEgressHosts": ["api.github.com"]
   }
   ```
2. **Manual Grant**:
   ```sh
   ~/.local/bin/orca-delegation grant \
     --terminal '<handle>' --workspace 'id:<workspace-id>' \
     --agents claude,antigravity,codex --max-workers 2 --max-depth 1
   ```

Inside the coordinator sandbox, `/sandbox/.orca-delegate/bin/orca` transparently forwards `orca orchestration` commands over the host FIFO broker (the shim fixes caller identity automatically so `--from` / `--terminal` spoofing is refused):

```sh
# Read/write file subset isolation on current or new child worktree
orca orchestration worker-start \
  --spec "Implement module" \
  --agent claude \
  --worktree new-child \
  --name feat-mod \
  --read-paths '["docs"]' \
  --write-paths '["src/feature"]' \
  --json

# Combine file subsets + LLM-authored temporary OpenShell L7 rules (YAML or JSON)
orca orchestration worker-start \
  --spec "Fetch GitHub zen and update allowed/status.txt" \
  --agent claude \
  --worktree new-child \
  --name github-worker \
  --policy-file /tmp/worker-policy.yaml \
  --json

orca orchestration worker-show --dispatch '<dispatch-id>' --json
orca orchestration worker-read --dispatch '<dispatch-id>' --source auto --json
```

How worktree-tied temporary OpenShell policies work end-to-end:
- **Pre-sandbox worktree + policy setup**: With `--worktree new-child`, the host creates the child worktree via `orca worktree create`, validates the LLM-authored policy, installs `<child-worktree>/.agents/policies/.orca-openshell-temp-<id>.json` (git-excluded via `info/exclude`) **before** starting the child OpenShell sandbox, and surfaces those rules as **`Temporary`** in the **OpenShell Policies** panel.
- **Physical read isolation & write-path enforcement**: Only `readPaths ∪ writePaths` are staged into `/sandbox` (excluded files such as `.env*`, `secret/`, and `.git` do not exist inside the child container), and `mergeWorkspace` discards any edits outside `writePaths` during host sync-back.
- **L7 HTTP & security enforcement**: Outbound requests obey the temporary OpenShell policy (for example, `GET https://api.github.com/zen` returns `200`, `POST` returns `403`, and unapproved hosts stay blocked), while the host rejects Landlock downgrades, `outbound_token_redaction` tampering, private/metadata IPs, reserved provider hosts, and nested privilege escalation (`exit 77`).
- **Automatic teardown cleanup**: Releasing/closing the worker (or rolling back a failed launch) deletes the child sandbox and removes `.orca-openshell-temp-<id>.json` and empty temporary directories automatically.

See [Scoped subagent file & temporary OpenShell policies](docs/ORCA_INTEGRATION.md#scoped-subagent-file-policies---read-paths---write-paths---policy-file) for the complete schema and security model.

## How a session works

```mermaid
sequenceDiagram
    participant User as User / Orca
    participant Bridge as TypeScript Bridge
    participant OpenShell as OpenShell Gateway
    participant Sandbox as Linux Sandbox
    User->>Bridge: Start agent command
    Bridge->>Bridge: Snapshot workspace, merge policies, stage config & shim
    Bridge->>OpenShell: Provision credentials & create sandbox with uploads
    OpenShell->>Sandbox: Enforce Landlock + network policy & start agent
    Sandbox-->>Bridge: Stream terminal I/O & FIFO delegation requests
    User->>Bridge: Exit or close terminal
    Bridge->>OpenShell: Download & 3-way merge nonconflicting workspace changes
    Bridge->>OpenShell: Delete sandbox
```

## Configuration

Policies are read from `~/.agents/policies/` (or `~/.agents/orca-openshell-policies/` for Orca launches) and merged with project-specific policies in `<project>/.agents/policies/`.

| Variable | Purpose |
| --- | --- |
| `ORCA_AUTO_GRANT_DELEGATION` | Set to `1` to automatically grant top-level Orca coordinator terminals permission to delegate workers (`depth: 0 -> 1`). |
| `ORCA_SANDBOX_WRITE_PATHS` | JSON array of existing relative file or directory paths allowed to be written, such as `'["src","README.md"]'`. Paths cannot include `.git`, escape the workspace, or traverse symlinks. |
| `ORCA_SANDBOX_EXTRA_PROVIDERS` | JSON array of additional OpenShell provider names, such as `'["github"]'`. |
| `ORCA_SANDBOX_CPU` | Optional CPU limit, for example `2` or `500m`. |
| `ORCA_SANDBOX_MEMORY` | Optional memory limit, for example `4Gi`. |
| `ORCA_SANDBOX_BOUNDARY_POLICY` | Master policy file checked by `openshell-prover` before sandbox creation; a missing tool or failed check stops the session. |

When `PASEO_AGENT_ID` is set, an omitted write-path list means no project paths are writable. The agent's private configuration area remains writable inside its sandbox. Scoped sessions sync back only the selected workspace paths.

Credentials are collected from supported host environment variables, macOS Keychain (`Claude Code-credentials-*`), and agent configuration files, then registered with OpenShell providers using profile-accepted keys. The bridge replaces known credential values in staged files with OpenShell placeholders and blocks uploads if it finds raw credentials in the workspace. See [`docs/SECURITY.md`](docs/SECURITY.md).

## Paseo

Install the native Paseo plugin for interactive Egress/Filesystem/Setup/Settings controls and native agent tools (`openshell_exec`, `openshell_inspect`, `openshell_toggle_mode`, `openshell_add_l7_rule`):

```sh
paseo daemon config set pluginsEnabled true
paseo plugin add ./paseo-plugin
```

To also force Paseo-launched CLI subprocesses through OpenShell host wrappers, set the provider command in `~/.paseo/config.json` and reload Paseo:

```json
{
  "agents": {
    "providers": {
      "claude": { "command": ["/Users/you/.local/bin/claude-box"] },
      "codex": { "command": ["/Users/you/.local/bin/codex-box"] }
    }
  }
}
```

## Testing & Verification

Verified against **Orca `1.4.259`** and **OpenShell `0.1.2`**:

```sh
# Rebuild the bundled panel UI + run TS bridge unit tests (34 tests / 8 files) + Orca plugin validation/tests/check (11 tests)
bun ./scripts/build-orca-panel.ts
(cd ts && bun test)
orca plugin validate ./orca-plugin --json
orca plugin test ./orca-plugin --json
orca plugin check ./orca-plugin --json

# Claude Code plugin validation & mod test suite
claude plugin validate ./claude-plugin --strict
claude plugin validate . --strict
claude plugin test ./claude-plugin

# Google Antigravity plugin validation & test suite
agy plugin validate --strict ./agy-plugin
node --test ./agy-plugin/scripts/agy-plugin.test.mjs

# OpenAI Codex plugin test suite & marketplace check
node --test ./codex-plugin/scripts/codex-plugin.test.mjs

# Paseo plugin typecheck & test suite
(cd paseo-plugin && npm install && npm run typecheck && npm test)

# Live OpenShell smoke tests
./scripts/smoke-bridge.sh claude
./scripts/smoke-bridge.sh antigravity
./scripts/smoke-isolation.sh claude
./scripts/smoke-delegation-transport.sh claude
./scripts/smoke-orca-worker.sh '<coordinator-handle>' '<workspace-id>' '<coordinator-sandbox-name>' claude
```

## Repository map

- `ts/src/` — TypeScript bridge, agent adapters (`claude`, `antigravity`, `codex`), FIFO delegation broker, and conflict-safe workspace merger
- `agy-plugin/` — Native Google Antigravity plugin (`openshell-bridge`) with MCP App dashboard, lifecycle hooks, skills, custom agent, and rules
- `claude-plugin/` — Native Claude Code plugin & mod (`openshell-bridge`) with `.claude-plugin/marketplace.json` marketplace manifest
- `codex-plugin/` — Native OpenAI Codex plugin (`openshell-bridge`) with `.agents/plugins/marketplace.json`, hooks, stdio MCP server, and skills
- `orca-plugin/` — Orca `agent.launch.before` worker plugin (`local.openshell-bridge`)
- `paseo-plugin/` — Native Paseo TypeScript plugin (`openshell-bridge`) with React Native/Web UI, `agent.open.before` / `agent.create.before` hooks, native agent tools, and Zod RPCs
- `scripts/` — Host installer and live smoke test suite
- `docker/` — Base and per-agent container Dockerfiles
- `profiles/` — OpenShell provider profiles (`claude-code`, `antigravity`, `codex`, `codex-orca`)
- `policies/` — Default and Orca-specific Landlock & network policies
- `docs/` — [`ORCA_INTEGRATION.md`](docs/ORCA_INTEGRATION.md), [`SECURITY.md`](docs/SECURITY.md), and [`OPENSHELL_CODEX_ORCA_INTEGRATION.md`](docs/OPENSHELL_CODEX_ORCA_INTEGRATION.md)
