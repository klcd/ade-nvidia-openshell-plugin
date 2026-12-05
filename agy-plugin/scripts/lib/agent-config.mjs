// Generated from plugin-core/ by scripts/build-plugins.ts — do not edit directly
export const DEFAULT_AGENT_CONFIG = {
  "agent": "antigravity",
  "sandboxPrefix": "agy",
  "fallbackPolicyJson": [
    "antigravity.json",
    "agy.json"
  ],
  "fallbackPolicyYaml": [
    "default.yaml",
    "antigravity.yaml"
  ],
  "doctorPolicyYaml": [
    "default.yaml",
    "antigravity.yaml"
  ],
  "defaultSandboxImage": "openshell-antigravity:latest",
  "sandboxImageEnvVar": null,
  "providers": [
    "antigravity",
    "github"
  ],
  "ctrlDirName": "agy-openshell-ctrl",
  "syncMarkerPrefix": ".agy-sync",
  "cliRuleTools": [
    "Bash",
    "run_command"
  ],
  "unlistedCommandSummary": "Unlisted command — follows Antigravity command policy inside sandbox.",
  "defaultIncludeDoctor": true,
  "defaultSandboxEnabled": false,
  "execScriptName": "openshell-agy-exec",
  "mcp": {
    "statusToolName": "openshell_dashboard",
    "statusToolDescription": "Open the interactive OpenShell Bridge control panel (L7 egress rules, Landlock filesystem, Docker/gateway readiness, and command tester) and return current status.",
    "includeInspectTool": true,
    "hasDashboardResource": true,
    "doctorDescription": "Check OpenShell CLI, gateway connectivity, the 4 required Docker sandbox images, host wrappers, and baseline policies.",
    "addL7Description": "Add an OpenShell L7 network egress rule for session (Temporary), workspace (.agents/policies/l7-custom.json), or global (~/.agents/orca-openshell-policies/antigravity.json) and live-update running sandboxes.",
    "toggleEnabledDescription": "Explicit per-worktree sandbox enabled state; omit to toggle when no other field is set.",
    "toggleDefaultDescription": "Update global default for unconfigured worktrees.",
    "toggleIdleDescription": "Auto-Pause idle timeout in seconds (0 disables)."
  }
}

export const AGENT_CONFIG = DEFAULT_AGENT_CONFIG

export function normalizeAgentConfig(raw = {}) {
  const agent = raw.agent || DEFAULT_AGENT_CONFIG.agent
  const fallbackJsonList = Array.isArray(raw.fallbackPolicyJson)
    ? raw.fallbackPolicyJson.filter(Boolean)
    : [raw.fallbackPolicyJson || `${agent}.json`]
  const fallbackYamlList = Array.isArray(raw.fallbackPolicyYaml)
    ? raw.fallbackPolicyYaml.filter(Boolean)
    : [raw.fallbackPolicyYaml || `${agent}.yaml`]
  const doctorYamlList = Array.isArray(raw.doctorPolicyYaml)
    ? raw.doctorPolicyYaml.filter(Boolean)
    : fallbackYamlList

  return {
    ...DEFAULT_AGENT_CONFIG,
    ...raw,
    agent,
    sandboxPrefix: raw.sandboxPrefix || agent,
    fallbackPolicyJson: fallbackJsonList,
    primaryPolicyJson: fallbackJsonList[0] || `${agent}.json`,
    fallbackPolicyYaml: fallbackYamlList,
    doctorPolicyYaml: doctorYamlList,
    providers: Array.isArray(raw.providers) ? raw.providers : DEFAULT_AGENT_CONFIG.providers,
    cliRuleTools: Array.isArray(raw.cliRuleTools) ? raw.cliRuleTools : DEFAULT_AGENT_CONFIG.cliRuleTools,
    mcp: {
      ...DEFAULT_AGENT_CONFIG.mcp,
      ...(raw.mcp || {}),
    },
  }
}
