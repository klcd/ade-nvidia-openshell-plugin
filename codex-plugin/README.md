# OpenShell Bridge — OpenAI Codex Plugin

Self-contained NVIDIA OpenShell plugin for **OpenAI Codex** (`codex-cli >= 0.172.0`).

It shares persistent workspace state (`~/.config/orca-openshell/`) and policy files (`~/.agents/orca-openshell-policies/codex.json`, `~/.agents/policies/`, `.agents/policies/`) across **Orca**, **Claude Code**, **Google Antigravity**, **OpenAI Codex**, and **Paseo**.

## Installation

### From this repository marketplace

From the repository root:

```bash
codex plugin marketplace add .
codex plugin list
codex plugin add openshell-bridge@klcd-openshell
```

Or copy/symlink `codex-plugin/` and add it from a local marketplace entry in `~/.codex/plugins/` or `<repo>/.agents/plugins/marketplace.json`.

> [!NOTE]
> Enable Codex hooks in `~/.codex/config.toml` (`[features] codex_hooks = true`) if you want `SessionStart`, `PreToolUse`, and `PostToolUse` hooks to execute automatically.

## Features

| Surface | Details |
| :--- | :--- |
| **Manifest** | `plugin.json` + `.codex-plugin/plugin.json` fallback overlay + `mcp.json` / `.mcp.json` |
| **Marketplace** | Repo marketplace in `.agents/plugins/marketplace.json` (`klcd-openshell`) |
| **Hooks** | `SessionStart` context banner, `PreToolUse` `Bash` Landlock/CLI gate & sandbox wrapper, `PostToolUse` L7 block diagnostic |
| **MCP Server** | Stdio JSON-RPC 2.0 server (`openshell_status`, `openshell_doctor`, `openshell_toggle_mode`, `openshell_add_l7_rule`, `openshell_remove_temp_l7_rule`, `openshell_sandbox_action`, `openshell_test_command`) |
| **Skills** | `openshell-status`, `openshell-egress`, `openshell-doctor` |
| **Sandbox Image** | `openshell-codex:latest` (`codex-<slug>-<hash>`) with delta workspace sync & Auto-Pause |

## Verification

```bash
node --test ./codex-plugin/scripts/codex-plugin.test.mjs
```
