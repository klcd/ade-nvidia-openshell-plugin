---
name: openshell-egress
description: >-
  Diagnose and approve NVIDIA OpenShell L7 HTTP egress blocks or inspect active
  allowed domains and HTTP rules. Use when an outbound network command is
  blocked (403 Forbidden, X-OpenShell-Policy, or connection refusal) or when the
  user asks to allow a host.
---

# OpenShell L7 Network Egress Workflow

1. **Do Not Bypass Denied Decisions**:
   - If a command outputs `[OpenShell Egress Denied by User]`, keep the host blocked and explain the denial instead of retrying or editing policy files unilaterally.
2. **Non-GUI or Unlisted Host Blocks**:
   - If a command fails with `[OpenShell L7 Blocked]` or HTTP `403 X-OpenShell-Policy: deny`, ask the user which scope to grant (`session`, `workspace` `.agents/policies/l7-custom.json`, or `global` `~/.agents/orca-openshell-policies/antigravity.json`).
   - Once approved, call MCP tool `openshell_add_l7_rule` with `scope`, `host`, `port`, `method`, and `path`, then retry the command once.
3. **Inspection & Testing**:
   - Call `openshell_inspect` to view all active L7 endpoints (including temporary `Session` rules), or `openshell_test_command` to verify whether a command is permitted before running it.
