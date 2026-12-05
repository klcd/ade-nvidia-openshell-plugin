# OpenShell Bridge — Paseo Plugin

Native TypeScript plugin for [Paseo](https://paseo.sh) (`@getpaseo/plugin >= 0.16.2`) providing NVIDIA OpenShell sandbox control, Landlock filesystem inspection, L7 network egress rules, Docker/gateway doctor checks, and sandboxed execution tools.

## Installation

Install directly from this repository subfolder (or add the unpacked `paseo-plugin/` directory in Paseo):

```bash
paseo daemon config set pluginsEnabled true
paseo plugin add ./paseo-plugin
```

## Features

| Surface | Details |
| :--- | :--- |
| **Client UI** | Full-screen `OpenShell Bridge` view (sidebar header button, command center entry, and Workspace Panel) with 4 tabs: **Egress**, **Filesystem**, **Setup**, **Settings & Test** |
| **Lifecycle Hooks** | `agent.create.before` & `agent.open.before` inject `OPENSHELL_*` env vars and attach 8 native `defineAgentTool` tools to interactive agent sessions |
| **Native Agent Tools** | `openshell_exec`, `openshell_inspect`, `openshell_doctor`, `openshell_toggle_mode`, `openshell_add_l7_rule`, `openshell_remove_temp_l7_rule`, `openshell_sandbox_action`, `openshell_test_command` |
| **Typed RPCs** | Zod-validated `openshell.inspect`, `openshell.toggle_mode`, `openshell.add_l7_rule`, `openshell.remove_temp_l7_rule`, `openshell.sandbox_action`, `openshell.test_command` |
| **Shared Interop** | Reads & updates `~/.config/orca-openshell/{sandbox-mode,sandbox-registry,session-egress}.json`, `.agents/policies/`, `.agents/permissions/`, and `~/.agents/orca-openshell-policies/paseo.json` |

## Development & Verification

```bash
cd paseo-plugin
npm install
npm run typecheck
npm test
```
