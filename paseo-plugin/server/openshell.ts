import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import {
  type AgentToolDefinition,
  type PluginHookResult,
  type PluginSessionOpenRequest,
  defineAgentTool,
} from "@getpaseo/plugin/server";
import { z } from "zod";
import {
  type InspectionReport,
  openshellAddL7RuleRpc,
  openshellInspectRpc,
  openshellRemoveTempL7RuleRpc,
  openshellSandboxActionRpc,
  openshellTestCommandRpc,
  openshellToggleModeRpc,
} from "../shared/openshell";
import {
  addL7Policy,
  detectContainerRuntime,
  evaluateCommandPolicy,
  execCommandInSandbox,
  getAugmentedEnv,
  getHomeDir,
  getSandboxMode,
  inspectFullEnvironment,
  performSandboxAction,
  removeSessionEgressRule,
  resolveBinary,
  resolveGitWorkspaceInfo,
  runDoctorChecks,
  runTestCommand,
  setDefaultSandboxEnabled,
  setSandboxIdleTimeoutSeconds,
  setSandboxMode,
} from "./lib/bridge.mjs";

function formatReportSummary(report: InspectionReport): string {
  if (report.insideContainer) {
    return [
      `OpenShell Bridge (${report.projectName}) - Mode: CONTAINER (${report.containerSandboxName || "/sandbox"})`,
      `Workspace: ${report.workspacePath} | Landlock: ${report.landlock}`,
      `Endpoints: ${report.endpoints.length} allowed`,
    ].join("\n");
  }
  const checks = report.doctor?.checks ?? [];
  const lines = [
    `OpenShell Bridge (${report.projectName}) - Mode: ${report.sandboxEnabled ? "SANDBOX" : "HOSTMODE"}`,
    `Workspace: ${report.workspacePath} | Landlock: ${report.landlock} | Endpoints: ${report.endpoints.length}`,
    ...checks.map((c) => `[${c.status.toUpperCase()}] ${c.label}: ${c.detail}`),
  ];
  if (report.activeSandboxes.length > 0) {
    lines.push(
      `Active sandboxes: ${report.activeSandboxes.map((s) => `${s.name} (${s.phase})`).join(", ")}`,
    );
  }
  return lines.join("\n");
}

function resolveWorkspacePath(cwd?: string): string {
  const effectiveCwd = cwd || ".";
  const runtime = detectContainerRuntime(effectiveCwd);
  return runtime.insideContainer
    ? runtime.containerProjectRoot || effectiveCwd
    : resolveGitWorkspaceInfo(effectiveCwd).projectRoot;
}

function projectBasename(p: string): string {
  const cleaned = p.replace(/[/\\]+$/, "");
  const parts = cleaned.split(/[/\\]/).filter(Boolean);
  return parts[parts.length - 1] || "workspace";
}

export async function handleInspect(
  input: RpcInput<typeof openshellInspectRpc>,
): Promise<RpcOutput<typeof openshellInspectRpc>> {
  return inspectFullEnvironment({
    cwd: input.cwd,
    includeDoctor: input.includeDoctor !== false,
  });
}

export async function handleToggleMode(
  input: RpcInput<typeof openshellToggleModeRpc>,
): Promise<RpcOutput<typeof openshellToggleModeRpc>> {
  const homeDir = getHomeDir();
  const workspacePath = resolveWorkspacePath(input.cwd);
  const messages: string[] = [];

  if (typeof input.defaultEnabled === "boolean") {
    const val = setDefaultSandboxEnabled(input.defaultEnabled, homeDir);
    messages.push(`Global default: ${val ? "ON" : "OFF"}`);
  }
  if (typeof input.idleTimeoutSeconds === "number") {
    const sec = setSandboxIdleTimeoutSeconds(input.idleTimeoutSeconds, {
      workspacePath,
      homeDir,
    });
    messages.push(`Auto-Pause: ${sec}s`);
  }
  if (
    typeof input.enabled === "boolean" ||
    (input.defaultEnabled === undefined && input.idleTimeoutSeconds === undefined)
  ) {
    const current = getSandboxMode({ workspacePath, homeDir });
    const nextVal = typeof input.enabled === "boolean" ? input.enabled : !current.enabled;
    setSandboxMode(nextVal, { workspacePath, homeDir });
    messages.push(
      `Workspace (${projectBasename(workspacePath)}): ${nextVal ? "SANDBOX" : "HOSTMODE"}`,
    );
  }

  const report = await inspectFullEnvironment({
    cwd: input.cwd,
    includeDoctor: false,
  });
  return {
    message: messages.join(" | ") || "Updated OpenShell settings.",
    report,
  };
}

export async function handleAddL7Rule(
  input: RpcInput<typeof openshellAddL7RuleRpc>,
): Promise<RpcOutput<typeof openshellAddL7RuleRpc>> {
  const homeDir = getHomeDir();
  const env = getAugmentedEnv(homeDir);
  const openshellBin = resolveBinary("openshell", homeDir);
  const before = await inspectFullEnvironment({
    cwd: input.cwd,
    includeDoctor: false,
  });

  const res = addL7Policy(
    {
      scope: input.scope,
      host: input.host,
      port: input.port,
      action: input.action,
      method: input.method,
      path: input.path,
      binary: input.binary,
      sandboxName: input.sandboxName,
      workspacePath: before.workspacePath,
      triggerCommand: input.triggerCommand,
    },
    {
      openshellBin,
      env,
      activeSandboxes: before.activeSandboxes,
      homeDir,
    },
  );

  const report = await inspectFullEnvironment({
    cwd: input.cwd,
    includeDoctor: false,
  });
  return { ...res, report };
}

export async function handleRemoveTempL7Rule(
  input: RpcInput<typeof openshellRemoveTempL7RuleRpc>,
): Promise<RpcOutput<typeof openshellRemoveTempL7RuleRpc>> {
  const homeDir = getHomeDir();
  const workspacePath = resolveWorkspacePath(input.cwd);
  const ok = removeSessionEgressRule(
    {
      workspacePath,
      host: input.host,
      port: input.port,
      sandboxName: input.sandboxName,
    },
    homeDir,
  );
  const report = await inspectFullEnvironment({
    cwd: input.cwd,
    includeDoctor: false,
  });
  return { ok, report };
}

export async function handleSandboxAction(
  input: RpcInput<typeof openshellSandboxActionRpc>,
): Promise<RpcOutput<typeof openshellSandboxActionRpc>> {
  const homeDir = getHomeDir();
  const res = await performSandboxAction({
    action: input.action,
    sandboxName: input.sandboxName,
    homeDir,
  });
  const report = await inspectFullEnvironment({
    cwd: input.cwd,
    includeDoctor: false,
  });
  return { ...res, report };
}

async function executeTestCommand(
  input: RpcInput<typeof openshellTestCommandRpc>,
  signal?: AbortSignal,
): Promise<RpcOutput<typeof openshellTestCommandRpc>> {
  const report = await inspectFullEnvironment({
    cwd: input.cwd,
    includeDoctor: false,
  });
  const evalResult = evaluateCommandPolicy(input.command, report);
  let execResult = null;
  if (input.execute && evalResult.verdict !== "deny") {
    const mode =
      input.mode ?? (report.sandboxEnabled || report.insideContainer ? "sandbox" : "host");
    execResult = await runTestCommand({
      command: input.command,
      cwd: input.cwd,
      mode,
      signal,
    });
  }
  return { evalResult, execResult, report };
}

export async function handleTestCommand(
  input: RpcInput<typeof openshellTestCommandRpc>,
): Promise<RpcOutput<typeof openshellTestCommandRpc>> {
  return executeTestCommand(input);
}

export function createOpenShellAgentTools(defaultCwd: string): AgentToolDefinition[] {
  return [
    defineAgentTool({
      name: "openshell_exec",
      title: "Run Command in OpenShell Sandbox",
      description:
        "Evaluate a shell command against OpenShell CLI, Landlock, and L7 policies, then run it in the workspace OpenShell sandbox (or host when Host Mode is active).",
      input: z.object({
        command: z.string().describe("Shell command to evaluate and execute."),
        cwd: z.string().optional().describe("Working directory inside the workspace."),
        mode: z.enum(["auto", "sandbox", "host"]).optional(),
      }),
      async execute(args, context) {
        const effectiveCwd = args.cwd || defaultCwd;
        const report = await inspectFullEnvironment({
          cwd: effectiveCwd,
          includeDoctor: false,
        });
        const evalResult = evaluateCommandPolicy(args.command, report);
        if (evalResult.verdict === "deny") {
          return {
            isError: true,
            text: `Blocked by OpenShell policy: ${evalResult.summary}`,
            structuredContent: { evalResult, execResult: null },
          };
        }

        const effectiveMode =
          args.mode && args.mode !== "auto"
            ? args.mode
            : report.sandboxEnabled && !report.insideContainer
              ? "sandbox"
              : report.insideContainer
                ? "sandbox"
                : "host";

        const execResult =
          effectiveMode === "sandbox" && !report.insideContainer
            ? await execCommandInSandbox({
                command: args.command,
                cwd: effectiveCwd,
                homeDir: getHomeDir(),
                signal: context?.signal,
              })
            : await runTestCommand({
                command: args.command,
                cwd: effectiveCwd,
                mode: effectiveMode,
                signal: context?.signal,
              });

        const parts = [
          `Sandbox: ${execResult.sandboxName} | Exit: ${execResult.exitCode}`,
        ];
        if (execResult.stdout.trim()) parts.push(`stdout:\n${execResult.stdout.trim()}`);
        if (execResult.stderr.trim()) parts.push(`stderr:\n${execResult.stderr.trim()}`);
        if (execResult.blockedEgress) {
          const b = execResult.blockedEgress;
          parts.push(
            `[OpenShell L7 Blocked] ${b.method} https://${b.host}:${b.port}${b.path} (${b.binary || "*"}). Ask user which scope (session, workspace, global) and call openshell_add_l7_rule before retrying.`,
          );
        }

        return {
          isError: execResult.exitCode !== 0 || Boolean(execResult.blockedEgress),
          text: parts.join("\n\n"),
          structuredContent: { evalResult, execResult },
        };
      },
    }),

    defineAgentTool({
      name: "openshell_inspect",
      title: "Inspect OpenShell Bridge",
      description:
        "Inspect Sandbox Mode vs Host Mode, active sandboxes, Landlock paths, L7 HTTP egress endpoints, and Docker/gateway readiness.",
      input: z.object({
        cwd: z.string().optional(),
        includeDoctor: z.boolean().optional(),
      }),
      async execute(args) {
        const report = await handleInspect({
          cwd: args.cwd || defaultCwd,
          includeDoctor: args.includeDoctor,
        });
        return {
          text: formatReportSummary(report),
          structuredContent: report,
        };
      },
    }),

    defineAgentTool({
      name: "openshell_doctor",
      title: "Run OpenShell Doctor",
      description:
        "Check OpenShell CLI, gateway connectivity, Docker sandbox images, wrappers, and baseline policies.",
      input: z.object({
        cwd: z.string().optional(),
      }),
      async execute(args) {
        const doctor = await runDoctorChecks({
          homeDir: getHomeDir(),
          cwd: args.cwd || defaultCwd,
        });
        const text = doctor.checks
          .map((c) => `[${c.status.toUpperCase()}] ${c.label}: ${c.detail}`)
          .join("\n");
        return {
          text: text || "Doctor checks completed.",
          structuredContent: doctor,
        };
      },
    }),

    defineAgentTool({
      name: "openshell_toggle_mode",
      title: "Toggle OpenShell Mode",
      description:
        "Toggle or set Sandbox Mode vs Host Mode, global default mode, or Auto-Pause idle timeout in ~/.config/orca-openshell/sandbox-mode.json.",
      input: z.object({
        cwd: z.string().optional(),
        enabled: z.boolean().optional(),
        defaultEnabled: z.boolean().optional(),
        idleTimeoutSeconds: z.number().int().min(60).max(3600).optional(),
      }),
      async execute(args) {
        const out = await handleToggleMode({ ...args, cwd: args.cwd || defaultCwd });
        return {
          text: out.message,
          structuredContent: out.report,
        };
      },
    }),

    defineAgentTool({
      name: "openshell_add_l7_rule",
      title: "Add OpenShell L7 Egress Rule",
      description:
        "Add a session temporary, workspace (.agents/policies/l7-custom.json), or global (~/.agents/orca-openshell-policies/paseo.json) L7 HTTP egress rule.",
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
      async execute(args) {
        const out = await handleAddL7Rule({ ...args, cwd: args.cwd || defaultCwd });
        return {
          isError: !out.ok,
          text: out.message,
          structuredContent: out,
        };
      },
    }),

    defineAgentTool({
      name: "openshell_remove_temp_l7_rule",
      title: "Remove Temporary L7 Rule",
      description:
        "Revoke a temporary session L7 egress rule from ~/.config/orca-openshell/session-egress.json.",
      input: z.object({
        cwd: z.string().optional(),
        host: z.string(),
        port: z.number().int().min(1).max(65535).optional(),
        sandboxName: z.string().optional(),
      }),
      async execute(args) {
        const out = await handleRemoveTempL7Rule({
          ...args,
          cwd: args.cwd || defaultCwd,
        });
        return {
          text: out.ok
            ? `Removed temporary L7 rule for ${args.host}.`
            : `No matching temporary L7 rule found for ${args.host}.`,
          structuredContent: out,
        };
      },
    }),

    defineAgentTool({
      name: "openshell_sandbox_action",
      title: "Manage OpenShell Sandbox",
      description: "Pause, resume, or delete an OpenShell sandbox.",
      input: z.object({
        cwd: z.string().optional(),
        action: z.enum(["pause", "resume", "delete"]),
        sandboxName: z.string(),
      }),
      async execute(args) {
        const out = await handleSandboxAction({
          ...args,
          cwd: args.cwd || defaultCwd,
        });
        return {
          isError: !out.ok,
          text: out.message,
          structuredContent: out,
        };
      },
    }),

    defineAgentTool({
      name: "openshell_test_command",
      title: "Test Command Against OpenShell Policy",
      description:
        "Dry-run or execute a shell command against CLI permissions, Landlock filesystem rules, and L7 proxy rules.",
      input: z.object({
        cwd: z.string().optional(),
        command: z.string(),
        execute: z.boolean().optional(),
        mode: z.enum(["auto", "sandbox", "host"]).optional(),
      }),
      async execute(args, context) {
        const out = await executeTestCommand(
          { ...args, cwd: args.cwd || defaultCwd },
          context?.signal,
        );
        const lines = [
          `[${out.evalResult.verdict.toUpperCase()}] ${out.evalResult.summary}`,
          ...out.evalResult.sandboxChecks.map(
            (c) => `- ${c.layer}: ${c.status} (${c.detail})`,
          ),
        ];
        if (out.execResult) {
          lines.push(
            `Execution: exit=${out.execResult.exitCode} (${out.execResult.sandboxName})`,
          );
          if (out.execResult.stdout.trim()) lines.push(`stdout:\n${out.execResult.stdout.trim()}`);
          if (out.execResult.stderr.trim()) lines.push(`stderr:\n${out.execResult.stderr.trim()}`);
        }
        return {
          text: lines.join("\n"),
          structuredContent: out,
        };
      },
    }),
  ];
}

export function applyAgentOpenBefore(
  request: PluginSessionOpenRequest,
): PluginHookResult<"agent.open.before"> {
  const homeDir = getHomeDir();
  const runtime = detectContainerRuntime(request.cwd);
  const workspacePath = runtime.insideContainer
    ? runtime.containerProjectRoot || request.cwd
    : resolveGitWorkspaceInfo(request.cwd).projectRoot;
  const mode = runtime.insideContainer
    ? { enabled: true, idleTimeoutSeconds: 300 }
    : getSandboxMode({ workspacePath, homeDir });

  const env: Record<string, string> = {
    ...request.env,
    OPENSHELL_WORKSPACE_PATH: workspacePath,
    OPENSHELL_SANDBOX_ENABLED: mode.enabled ? "1" : "0",
    OPENSHELL_IDLE_TIMEOUT_SEC: String(mode.idleTimeoutSeconds),
  };

  if (request.purpose === "history") {
    return {
      ...request,
      env,
    };
  }

  const injected = createOpenShellAgentTools(request.cwd);
  const injectedNames = new Set(injected.map((t) => t.name));
  const preservedTools = request.tools.filter((t) => !injectedNames.has(t.name));

  return {
    ...request,
    env,
    tools: [...preservedTools, ...injected],
  };
}
