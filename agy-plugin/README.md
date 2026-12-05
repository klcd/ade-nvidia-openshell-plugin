# OpenShell Bridge for Google Antigravity

Zero-leak **NVIDIA OpenShell** sandbox isolation, Landlock filesystem inspection, interactive **L7 network egress** policy management, and environment readiness diagnostics for **Google Antigravity** (Antigravity App, Antigravity CLI `agy`, and Antigravity IDE).

## Prerequisites

- **Node.js `>=18`** (bundled with Antigravity App for `"command": "node"` MCP servers)
- **OpenShell CLI (`openshell`)** with an active gateway (`openshell gateway info`)
- **Docker** daemon with OpenShell sandbox images (`openshell-base:latest`, `openshell-antigravity:latest`, `openshell-claude:latest`, `openshell-codex:latest` built via `./install.sh`)

## Install

From GitHub using the Antigravity CLI:

```sh
agy plugin install https://github.com/klcd/ade-nvidia-openshell-plugin/tree/master/agy-plugin
```

Or from a local clone of this repository:

```sh
agy plugin validate --strict ./agy-plugin
agy plugin install ./agy-plugin
agy plugin list
```

To install only for the current project instead of globally (`~/.gemini/config/plugins/`), copy `agy-plugin/` to `<workspace>/.agents/plugins/openshell-bridge/`.

## Included Components

| Component | Path | Purpose |
| --- | --- | --- |
| **MCP Server + App** | `mcp_config.json`, `scripts/mcp-server.mjs`, `ui/dashboard.html` | Exposes `openshell_dashboard` (`aux_pane` & `global` MCP App UI in Antigravity App, plain-text + `structuredContent` in `agy` CLI/IDE), `openshell_inspect`, `openshell_doctor`, `openshell_toggle_mode`, `openshell_add_l7_rule`, `openshell_remove_temp_l7_rule`, `openshell_sandbox_action`, and `openshell_test_command`. |
| **Lifecycle Hooks** | `hooks.json`, `scripts/hook-runner.mjs`, `scripts/openshell-agy-exec.mjs` | `SessionStart` injects active OpenShell mode & policy context. `PreToolUse` on `run_command` enforces `.agents/permissions/*.yaml` (`DENY` / `ASK`) and routes host commands through `openshell-antigravity:latest` when Sandbox Mode is active (with macOS interactive L7 popup & automatic retry). |
| **Skills** | `skills/openshell-dashboard/`, `skills/openshell-egress/`, `skills/openshell-doctor/` | Slash-invokable workflows (`/openshell-dashboard`, `/openshell-egress`, `/openshell-doctor`). |
| **Custom Agent** | `agents/openshell-security.md` | Security & policy auditor agent (`agy --agent openshell-security`, also enabled for subagent delegation). |
| **Workspace Rule** | `rules/AGENTS.md` | Always-on guidance respecting Landlock boundaries, credential isolation, and `[OpenShell Egress Denied by User]`. |

## Shared Orca & Claude Code State

Per-repository Sandbox/Host Mode toggles, Auto-Pause timeouts, active sandbox registry, and temporary session egress rules are shared atomically under `~/.config/orca-openshell/` (`sandbox-mode.json`, `sandbox-registry.json`, `session-egress.json`), `.agents/policies/l7-custom.json`, and `~/.agents/orca-openshell-policies/antigravity.json`.

## Validation & Tests

```sh
agy plugin validate --strict ./agy-plugin
node --test ./agy-plugin/scripts/agy-plugin.test.mjs
```
