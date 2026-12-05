# OpenShell Bridge Workspace Guidelines

- **Honor Sandbox & L7 Egress Denials**: If command execution fails with `[OpenShell Egress Denied by User]`, do not retry the denied network target or modify `.agents/policies/` without explicit user confirmation.
- **Zero-Leak Secrets**: Never inspect host credential directories (`~/.ssh`, `~/.aws`, Keychain) directly when running inside or outside an OpenShell sandbox; rely on OpenShell provider placeholders.
- **Policy Diagnostics**: Use the `openshell_dashboard`, `openshell_doctor`, `openshell_test_command`, and `openshell_add_l7_rule` MCP tools (or `/openshell-doctor`, `/openshell-egress`) to inspect or update OpenShell policies rather than guessing proxy behavior.
