import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const l7RuleSchema = z.object({
  action: z.enum(["allow", "deny"]),
  method: z.string(),
  path: z.string(),
});

export const endpointSchema = z.object({
  policyName: z.string(),
  source: z.string(),
  sourcePath: z.string().optional(),
  isTemporary: z.boolean().optional(),
  sandboxName: z.string().optional(),
  host: z.string(),
  port: z.number(),
  protocol: z.string(),
  access: z.string(),
  enforcement: z.string(),
  binaries: z.array(z.string()),
  l7Rules: z.array(l7RuleSchema),
});

export const cliRuleSchema = z.object({
  raw: z.string(),
  tool: z.string(),
  pattern: z.string(),
  action: z.enum(["allow", "ask", "deny"]),
  scope: z.string(),
  groupName: z.string(),
  groupDescription: z.string().optional(),
  sourceFile: z.string(),
});

export const activeSandboxSchema = z.object({
  name: z.string(),
  phase: z.string(),
  agent: z.string().optional(),
  projectName: z.string().optional(),
  workspacePath: z.string().optional(),
});

export const doctorCheckSchema = z.object({
  id: z.string(),
  label: z.string(),
  status: z.enum(["pass", "warn", "fail"]),
  detail: z.string(),
});

export const dockerImageSchema = z.object({
  name: z.string(),
  role: z.string(),
  present: z.boolean(),
});

export const dockerImagesSummarySchema = z.object({
  dockerAvailable: z.boolean(),
  error: z.string().optional(),
  images: z.array(dockerImageSchema),
  missingImages: z.array(z.string()),
  allPresent: z.boolean(),
});

export const doctorResultSchema = z.object({
  ok: z.boolean(),
  insideContainer: z.boolean(),
  checks: z.array(doctorCheckSchema),
  images: dockerImagesSummarySchema.optional(),
});

export const inspectionReportSchema = z.object({
  insideContainer: z.boolean(),
  containerSandboxName: z.string().nullable(),
  workspacePath: z.string(),
  projectName: z.string(),
  sandboxEnabled: z.boolean(),
  defaultSandboxEnabled: z.boolean(),
  sandboxInheritedFrom: z.string().nullable(),
  idleTimeoutSeconds: z.number(),
  activeSandboxes: z.array(activeSandboxSchema),
  allSandboxesCount: z.number(),
  landlock: z.string(),
  includeWorkdir: z.boolean(),
  readOnly: z.array(z.string()),
  readWrite: z.array(z.string()),
  endpoints: z.array(endpointSchema),
  cliRules: z.array(cliRuleSchema),
  policyFiles: z.array(z.string()),
  images: dockerImagesSummarySchema.nullable(),
  doctor: doctorResultSchema.nullable(),
});

export const blockedEgressSchema = z.object({
  host: z.string(),
  port: z.number(),
  method: z.string(),
  path: z.string(),
  binary: z.string().optional(),
});

export const sandboxCheckSchema = z.object({
  layer: z.string(),
  status: z.enum(["pass", "warn", "block"]),
  detail: z.string(),
});

export const evalResultSchema = z.object({
  command: z.string(),
  verdict: z.enum(["allow", "ask", "deny"]),
  summary: z.string(),
  matchedRules: z.array(cliRuleSchema),
  sandboxChecks: z.array(sandboxCheckSchema),
  l7Suggestion: z
    .object({
      ruleName: z.string(),
      host: z.string(),
      port: z.number(),
      action: z.enum(["allow", "deny"]),
      method: z.string(),
      path: z.string(),
      binary: z.string(),
      triggerCommand: z.string(),
    })
    .optional(),
});

export const execResultSchema = z.object({
  sandboxName: z.string(),
  workspacePath: z.string().optional(),
  containerCwd: z.string().optional(),
  exitCode: z.number(),
  stdout: z.string(),
  stderr: z.string(),
  durationMs: z.number().optional(),
  blockedEgress: blockedEgressSchema.nullable(),
});

export const openshellInspectRpc = defineRpc({
  name: "openshell.inspect",
  input: z.object({
    cwd: z.string().optional(),
    includeDoctor: z.boolean().optional(),
  }),
  output: inspectionReportSchema,
});

export const openshellToggleModeRpc = defineRpc({
  name: "openshell.toggle_mode",
  input: z.object({
    cwd: z.string().optional(),
    enabled: z.boolean().optional(),
    defaultEnabled: z.boolean().optional(),
    idleTimeoutSeconds: z.number().int().min(60).max(3600).optional(),
  }),
  output: z.object({
    message: z.string(),
    report: inspectionReportSchema,
  }),
});

export const openshellAddL7RuleRpc = defineRpc({
  name: "openshell.add_l7_rule",
  input: z.object({
    cwd: z.string().optional(),
    scope: z.enum(["session", "workspace", "global"]),
    host: z.string(),
    port: z.number().int().min(1).max(65535).optional(),
    action: z.enum(["allow", "deny"]).optional(),
    method: z.string().optional(),
    path: z.string().optional(),
    binary: z.string().optional(),
    sandboxName: z.string().optional(),
    triggerCommand: z.string().optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    scope: z.enum(["session", "workspace", "global"]),
    targetFile: z.string().optional(),
    appliedSandboxes: z.array(z.string()).optional(),
    message: z.string(),
    report: inspectionReportSchema,
  }),
});

export const openshellRemoveTempL7RuleRpc = defineRpc({
  name: "openshell.remove_temp_l7_rule",
  input: z.object({
    cwd: z.string().optional(),
    host: z.string(),
    port: z.number().int().min(1).max(65535).optional(),
    sandboxName: z.string().optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    report: inspectionReportSchema,
  }),
});

export const openshellSandboxActionRpc = defineRpc({
  name: "openshell.sandbox_action",
  input: z.object({
    cwd: z.string().optional(),
    action: z.enum(["pause", "resume", "delete"]),
    sandboxName: z.string(),
  }),
  output: z.object({
    ok: z.boolean(),
    message: z.string(),
    report: inspectionReportSchema,
  }),
});

export const openshellTestCommandRpc = defineRpc({
  name: "openshell.test_command",
  input: z.object({
    cwd: z.string().optional(),
    command: z.string(),
    execute: z.boolean().optional(),
    mode: z.enum(["auto", "sandbox", "host"]).optional(),
  }),
  output: z.object({
    evalResult: evalResultSchema,
    execResult: execResultSchema.nullable(),
    report: inspectionReportSchema,
  }),
});

export type InspectionReport = z.output<typeof inspectionReportSchema>;
export type EndpointItem = z.output<typeof endpointSchema>;
export type BlockedEgress = z.output<typeof blockedEgressSchema>;
