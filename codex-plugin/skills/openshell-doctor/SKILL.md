---
name: openshell-doctor
description: Run OpenShell CLI, gateway, Docker sandbox image, wrapper, and baseline policy diagnostics for OpenAI Codex.
---

# OpenShell Doctor

Use this skill when sandbox startup fails, gateway connectivity breaks, or the user wants to verify OpenShell prerequisites for Codex.

1. Call MCP tool `openshell_doctor` for the current workspace.
2. Review every check returned (`[PASS]`, `[WARN]`, `[FAIL]`):
   - OpenShell CLI (`openshell --version`)
   - Gateway connectivity (`openshell gateway info`)
   - Required Docker images: `openshell-base:latest`, `openshell-antigravity:latest`, `openshell-claude:latest`, `openshell-codex:latest`
   - Optional host wrapper (`codex-box`)
   - Baseline policy file (`~/.agents/orca-openshell-policies/codex.json`)
   - Shared state directory (`~/.config/orca-openshell`)
3. For missing images or gateway errors, suggest concrete remediation commands from the repository root (such as `openshell gateway status` or building the `docker/*.Dockerfile` images).
