---
name: openshell-status
description: Inspect OpenShell Sandbox Mode vs Host Mode, active Codex sandboxes, Landlock filesystem rules, L7 network egress policies, and Docker readiness.
---

# OpenShell Status & Mode Control

Use this skill when the user asks about OpenShell sandbox status, wants to toggle between Sandbox Mode and Host Mode, or wants to inspect Landlock / L7 policies for Codex.

1. Call the MCP tool `openshell_status` (optionally with `cwd` pointing to the repository root) to gather:
   - Whether Sandbox Mode or Host Mode is active (`~/.config/orca-openshell/sandbox-mode.json`, per worktree / git main worktree inheritance / global default)
   - Active Codex sandboxes (`codex-<slug>-<hash>`) and Auto-Pause idle timeout (`300s` default)
   - Effective Landlock RW/RO paths (`/sandbox/<project>` & `/tmp` RW) and merged L7 HTTP endpoints
   - CLI permission rules (`~/.agents/policies/default.yaml`, `~/.agents/policies/codex.yaml`, `.agents/policies/*.yaml`) and Docker/gateway doctor checks
2. Present a clear structured summary of Mode, Active Sandboxes, Landlock paths, Allowed Endpoints, and Doctor checks.
3. If the user asks to enable/disable Sandbox Mode, adjust Auto-Pause timeout, or change the global default, call `openshell_toggle_mode`.
4. To pause, resume, or delete an active sandbox, call `openshell_sandbox_action`.
5. To verify how a command is evaluated and run under Landlock + L7 proxy, call `openshell_test_command`.
