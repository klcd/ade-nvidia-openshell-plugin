# OpenShell Bridge for Claude Code

Zero-leak NVIDIA OpenShell sandbox isolation, Landlock filesystem inspection, interactive L7 network egress approval, and live environment readiness for Claude Code (`>= 2.1.326`).

## Install

Add the marketplace and install in Claude Code:

```text
/plugin install openshell-bridge --marketplace klcd/ade-nvidia-openshell-plugin
```

Or from your terminal:

```bash
claude plugin marketplace add klcd/ade-nvidia-openshell-plugin
claude plugin install openshell-bridge@klcd-openshell
```

For local plugin development:

```bash
claude --plugin-dir ./claude-plugin
```

## Features

- **Above-Prompt Status Strip**: Shows current runtime mode (`SANDBOX`, `HOSTMODE`, or `CONTAINER`), repository/sandbox status, missing-image alerts, and an `Open` action.
- **4-Tab Control Pane (`/openshell`)**:
  - **1:Egress** — Inspect L7 HTTP rules (`Session`, Project `.agents/policies/l7-custom.json`, Global `~/.agents/orca-openshell-policies/claude.json`), add temporary or project rules, and remove temporary rules.
  - **2:FS** — View Landlock RW/RO paths and manage workspace OpenShell sandboxes (`Pause`, `Resume`, `Delete`).
  - **3:Setup** — Doctor readiness check for OpenShell CLI, Gateway health, the 4 sandbox Docker images (`openshell-base:latest`, `openshell-claude:latest`, `openshell-antigravity:latest`, `openshell-codex:latest`), host wrappers, and baseline policies.
  - **4:Settings** — Toggle per-repository Sandbox Mode, Global Default, Auto-Pause idle timeout, and run the interactive **Test in Sandbox** command evaluator and runner.
- **Sandboxed `Bash` Execution & Native L7 Approval**: When host-side Sandbox Mode is enabled for the repository, allowed `Bash` calls execute inside the workspace's `openshell-claude:latest` container with delta file sync. Blocked outbound requests prompt natively via Claude Code's confirmation dialog (`Allow Temporarily (Session)`, `Allow (Project)`, `Allow (Global)`, `Keep Blocked`), hot-reload the sandbox policy via `openshell policy update`, and automatically retry.
- **Shared Orca Compatibility**: Reads and updates `~/.config/orca-openshell/sandbox-mode.json`, `sandbox-registry.json`, `session-egress.json`, and `.agents/policies/` atomically alongside Orca.

## Commands & Skills

- `/openshell [status|on|off|doctor|egress|fs|setup|settings|test <cmd>]` — Open the control pane or run subcommands.
- `/openshell-toggle` — Toggle Sandbox Mode vs Host Mode for the current repository.
- `/openshell-doctor` — Run environment & Docker image readiness checks.
- `/openshell-bridge:openshell-egress`, `/openshell-bridge:openshell-setup` — Agent skills for L7/Landlock and setup diagnostics.

## Validation & Tests

```bash
claude plugin validate ./claude-plugin --strict
claude plugin test ./claude-plugin
```
