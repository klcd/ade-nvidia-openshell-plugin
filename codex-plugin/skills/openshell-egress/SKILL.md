---
name: openshell-egress
description: Diagnose and approve OpenShell L7 HTTP egress blocks (403 X-OpenShell-Policy policy_denied) for Codex sessions, workspaces, or global policy.
---

# OpenShell L7 Egress Approval & Management

Use this skill when a Bash command in Codex fails with `X-OpenShell-Policy` / `policy_denied` or when the user asks to allow/deny an outbound HTTPS/HTTP endpoint or revoke a temporary rule.

1. Identify the blocked target (`host`, `port`, `method`, `path`, `binary`) from the command output or the `PostToolUse` hook advisory.
2. Explain the 3 scoping choices and ask the user which scope to apply (unless they already specified one):
   - `session`: Temporary session-only rule (live `openshell policy update` + `~/.config/orca-openshell/session-egress.json`, tagged Temporary).
   - `workspace`: Project-scoped rule written to `.agents/policies/l7-custom.json` and hot-applied to live sandboxes.
   - `global`: Global Codex rule written to `~/.agents/orca-openshell-policies/codex.json` and hot-applied.
3. Call `openshell_add_l7_rule` with `{ scope, host, port, action, method, path, triggerCommand }`.
4. To revoke a temporary session rule without editing repo files, call `openshell_remove_temp_l7_rule`.
5. Retry the previously blocked command so Codex re-runs cleanly inside the sandbox.
