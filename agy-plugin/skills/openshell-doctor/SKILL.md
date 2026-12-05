---
name: openshell-doctor
description: >-
  Run NVIDIA OpenShell environment readiness diagnostics (CLI, gateway health,
  Docker sandbox images, host bridge wrappers, and baseline policies) or toggle
  Sandbox vs Host Mode for the current repository.
---

# OpenShell Doctor & Mode Diagnostics

1. Call MCP tool `openshell_doctor` to verify:
   - `openshell` CLI installation
   - OpenShell gateway connectivity
   - All 4 sandbox Docker images (`openshell-base:latest`, `openshell-antigravity:latest`, `openshell-claude:latest`, `openshell-codex:latest`)
   - Host wrappers in `~/.local/bin/` (`agent-box`, `agy-box`, `claude-box`, `codex-box`)
   - Baseline policy files under `~/.agents/orca-openshell-policies/` and `~/.agents/policies/`.
2. Report failing checks clearly with remediation steps (for example `./install.sh` to build missing Docker images, or starting/selecting the OpenShell gateway).
3. If the user asks to switch between Sandbox Mode and Host Mode (or adjust Auto-Pause idle timeout), call `openshell_toggle_mode`.
