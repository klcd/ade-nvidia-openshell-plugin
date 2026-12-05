---
name: openshell-dashboard
description: >-
  Open the interactive OpenShell Bridge control panel (L7 egress rules, Landlock
  filesystem, readiness checks, and command tester) and summarize workspace
  sandbox status. Invoke with /openshell-dashboard when inspecting or managing
  OpenShell policies.
---

# OpenShell Bridge Dashboard

1. Call the MCP tool `openshell_dashboard` (passing the active workspace directory as `cwd` when known).
   - In the **Antigravity App**, this opens the interactive **OpenShell** MCP App panel in the side pane.
   - In **Antigravity CLI (`agy`)** and **Antigravity IDE**, it returns a concise status summary alongside full structured report fields.
2. Summarize:
   - Active runtime mode (`SANDBOX`, `HOSTMODE`, or `CONTAINER`)
   - Active sandboxes mapped to the workspace
   - Readiness issues (`openshell-gateway` / missing Docker images) if any check fails
   - Available actions (`openshell_toggle_mode`, `openshell_add_l7_rule`, `openshell_sandbox_action`, `openshell_test_command`).
