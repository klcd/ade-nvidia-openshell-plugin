---
name: openshell-egress
description: Inspect and manage NVIDIA OpenShell L7 network egress rules, interactive egress approval prompts, and sandbox isolation behavior for this workspace.
---

# OpenShell L7 Egress & Sandbox Workflow

When running commands in an OpenShell-sandboxed repository:

1. **Interactive L7 Egress Approval (Host-Side Sandbox Mode)**:
   - When Sandbox Mode is enabled (`SANDBOX`), `Bash` commands are routed into the workspace's `openshell-claude:latest` container with Landlock filesystem enforcement and L7 HTTP proxy filtering.
   - If the OpenShell L7 proxy blocks an outbound request (`403 Forbidden` / `X-OpenShell-Policy` / connection refusal), the plugin pauses the tool call and presents a native Claude Code prompt (`$.ui.ask`):
     - `Allow Temporarily (Session)` — live-updates the running sandbox via `openshell policy update` and records the session rule in `~/.config/orca-openshell/session-egress.json`.
     - `Allow (Project)` — persists the L7 rule into `<repo>/.agents/policies/l7-custom.json` and hot-reloads the running sandbox.
     - `Allow (Global)` — persists into `~/.agents/orca-openshell-policies/claude.json` and hot-reloads the sandbox.
     - `Keep Blocked` — returns `[OpenShell Egress Denied by User]` without retrying.

2. **Inside an OpenShell Container (`/sandbox/...`)**:
   - Commands execute natively inside the active container (`CONTAINER` mode in the status strip).
   - If you receive `[OpenShell Egress Denied by User]`, do not retry the denied host unless the user changes the policy via `/openshell egress`.

3. **Commands**:
   - `/openshell` or `/openshell egress` — open the interactive OpenShell Bridge control pane directly to the L7 Egress tab.
   - `/openshell-toggle` — toggle per-repository Sandbox Mode vs Host Mode (synced with Orca's `~/.config/orca-openshell/sandbox-mode.json`).
