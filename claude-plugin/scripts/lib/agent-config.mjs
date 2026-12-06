// Generated from plugin-core/ by scripts/build-plugins.ts — do not edit directly
export const DEFAULT_AGENT_CONFIG = {
  "agent": "claude",
  "sandboxPrefix": "claude",
  "fallbackPolicyJson": "claude.json",
  "fallbackPolicyYaml": [
    "default.yaml",
    "claude.yaml"
  ],
  "doctorPolicyYaml": [
    "default.yaml",
    "claude.yaml"
  ],
  "defaultSandboxImage": "openshell-claude:latest",
  "sandboxImageEnvVar": null,
  "providers": [
    "claude-code",
    "github"
  ],
  "ctrlDirName": "claude-openshell-ctrl",
  "syncMarkerPrefix": ".claude-sync",
  "cliRuleTools": [
    "Bash"
  ],
  "unlistedCommandSummary": "Unlisted command — follows Claude Code permission mode inside sandbox.",
  "defaultIncludeDoctor": false,
  "defaultSandboxEnabled": false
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
