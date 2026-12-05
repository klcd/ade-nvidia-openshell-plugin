---
name: openshell-setup
description: Check NVIDIA OpenShell CLI, gateway connectivity, required Docker sandbox images, Landlock policies, and sandbox status for the current workspace.
---

# OpenShell Doctor & Environment Readiness

Use this workflow when diagnosing OpenShell connectivity, missing Docker sandbox images, or filesystem policy blocks:

1. **Quick Diagnostics**:
   - Run `/openshell-doctor` (or `/openshell status`) for a summary of OpenShell CLI, Gateway reachability, Docker images (`openshell-base:latest`, `openshell-antigravity:latest`, `openshell-claude:latest`, `openshell-codex:latest`), host wrappers (`~/.local/bin/`), and global policies.
   - Run `/openshell setup` to open the Setup tab in the interactive pane.
   - Run `/openshell fs` to inspect Landlock RW/RO paths and pause, resume, or delete sandboxes mapped to this repository.
   - Run `/openshell test <command>` to evaluate a command against Landlock/L7/`.agents/permissions/*.yaml` rules and test it inside the sandbox.

2. **Shared State Compatibility**:
   - Per-worktree Sandbox/Host Mode state is stored atomically in `~/.config/orca-openshell/sandbox-mode.json` and is shared across Claude Code and Orca.
