OpenShell Bridge brings NVIDIA OpenShell sandbox status, Landlock filesystem inspection, L7 HTTP egress rule management, and sandboxed command execution into Paseo.

Each workspace in Paseo can switch between Host Mode and Sandbox Mode. State and custom L7 rules are stored under the shared `~/.config/orca-openshell` directory and repository `.agents/policies` files so settings carry across Paseo, Orca, Claude Code, Codex, and Antigravity.

## How it works

When an agent session opens or creates in Paseo, the server plugin injects OpenShell mode and workspace metadata environment variables into the session and attaches native agent tools (`openshell_exec`, `openshell_inspect`, `openshell_doctor`, `openshell_toggle_mode`, `openshell_add_l7_rule`, `openshell_remove_temp_l7_rule`, `openshell_sandbox_action`, and `openshell_test_command`).

Because Paseo's `agent.open.before` hook does not rewrite an agent's built-in shell spawn path, agents run sandboxed commands through the `openshell_exec` tool or by toggling commands from the OpenShell Bridge panel. Blocking responses (`403 X-OpenShell-Policy`) return structured rule details so you can grant temporary session rules, workspace `.agents/policies/l7-custom.json` rules, or global rules directly from the OpenShell screen.

## Requirements and workspace access

The plugin requires Paseo daemon `0.16.2` or newer on a host with the `openshell` CLI and Docker/Colima running for live sandboxes and doctor checks. It reads `.agents/policies` and `.agents/permissions` in the workspace and updates `~/.config/orca-openshell/sandbox-mode.json`, `~/.config/orca-openshell/session-egress.json`, and `~/.agents/orca-openshell-policies/paseo.json` on the host running the Paseo server.
