export const DEFAULT_AGENT_CONFIG = {
  agent: 'openshell',
  sandboxPrefix: 'openshell',
  fallbackPolicyJson: 'default.json',
  fallbackPolicyYaml: ['default.yaml'],
  doctorPolicyYaml: ['default.yaml'],
  defaultSandboxImage: 'openshell-base:latest',
  sandboxImageEnvVar: null,
  providers: ['github'],
  ctrlDirName: 'openshell-ctrl',
  syncMarkerPrefix: '.openshell-sync',
  cliRuleTools: ['Bash', 'run_command', 'Shell'],
  unlistedCommandSummary: 'Unlisted command — follows agent permission policy inside sandbox.',
  defaultIncludeDoctor: true,
  defaultSandboxEnabled: false,
  execScriptName: 'openshell-exec',
  mcp: {
    statusToolName: 'openshell_status',
    statusToolDescription:
      'Inspect OpenShell sandbox mode (Sandbox Mode vs Host Mode), active sandboxes, Landlock filesystem rules, L7 egress rules, and Docker/gateway readiness.',
    includeInspectTool: false,
    hasDashboardResource: false,
    doctorDescription:
      'Check OpenShell CLI, gateway connectivity, required Docker sandbox images, host wrappers, and baseline policies.',
    addL7Description:
      'Add an L7 HTTP egress allow/deny rule for OpenShell (session temporary, workspace .agents/policies/l7-custom.json, or global ~/.agents/orca-openshell-policies/default.json) and hot-apply to ready sandboxes.',
    toggleEnabledDescription: 'Enable (true) or disable (false) Sandbox Mode for this workspace.',
    toggleDefaultDescription: 'Optional global default Sandbox Mode across workspaces.',
    toggleIdleDescription: 'Optional Auto-Pause idle timeout in seconds (0 disables).',
  },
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
