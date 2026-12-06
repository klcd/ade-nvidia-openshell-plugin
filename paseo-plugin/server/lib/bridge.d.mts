import type {
  BlockedEgress,
  InspectionReport,
  evalResultSchema,
  execResultSchema,
  doctorResultSchema,
} from "../../shared/openshell";
import type { z } from "zod";

type EvalResult = z.output<typeof evalResultSchema>;
type ExecResult = z.output<typeof execResultSchema>;
type DoctorResult = z.output<typeof doctorResultSchema>;

export function getHomeDir(): string;
export function normalizeWorktreePath(p?: string): string;
export function resolveGitWorkspaceInfo(cwd?: string): {
  projectRoot: string;
  mainWorktreeRoot: string | null;
};

export function getSandboxMode(options?: {
  workspacePath?: string;
  fallbackDefault?: boolean;
  homeDir?: string;
}): {
  enabled: boolean;
  inheritedFrom: string | null;
  updatedAt: string | null;
  defaultEnabled: boolean;
  idleTimeoutSeconds: number;
};

export function setSandboxMode(
  enabled: boolean,
  options?: { workspacePath?: string; homeDir?: string },
): boolean;

export function setDefaultSandboxEnabled(
  enabled: boolean,
  homeDir?: string,
): boolean;

export function setSandboxIdleTimeoutSeconds(
  seconds: number,
  options?: { workspacePath?: string; homeDir?: string },
): number;

export function removeSessionEgressRule(
  filter: { workspacePath?: string; host: string; port?: number; sandboxName?: string },
  homeDir?: string,
): boolean;

export function evaluateCommandPolicy(
  command: string,
  report: InspectionReport,
): EvalResult;

export function detectBlockedEgress(
  commandLine: string,
  exitCode: number,
  stdoutText?: string,
  stderrText?: string,
): BlockedEgress | null;

export function addL7Policy(
  req: {
    scope: "session" | "workspace" | "global";
    host: string;
    port?: number;
    action?: "allow" | "deny";
    method?: string;
    path?: string;
    binary?: string;
    sandboxName?: string;
    workspacePath?: string;
    triggerCommand?: string;
  },
  ctx: {
    openshellBin?: string;
    env?: Record<string, string | undefined>;
    activeSandboxes?: Array<{ name: string; phase: string }>;
    homeDir?: string;
  },
): {
  ok: boolean;
  scope: "session" | "workspace" | "global";
  targetFile?: string;
  appliedSandboxes?: string[];
  message: string;
};

export function getAugmentedEnv(homeDir?: string): Record<string, string | undefined>;
export function resolveBinary(name: string, homeDir?: string): string;
export function detectContainerRuntime(cwd?: string): {
  insideContainer: boolean;
  sandboxName: string | null;
  containerProjectRoot: string | null;
};

export function runDoctorChecks(options?: {
  homeDir?: string;
  cwd?: string;
  cleanup?: boolean;
}): Promise<DoctorResult>;

export function inspectFullEnvironment(options?: {
  cwd?: string;
  fallbackDefault?: boolean;
  includeDoctor?: boolean;
}): Promise<InspectionReport>;

export function performSandboxAction(options: {
  action: "pause" | "resume" | "delete";
  sandboxName: string;
  homeDir?: string;
}): Promise<{ ok: boolean; message: string }>;

export function execCommandInSandbox(options: {
  command: string;
  cwd?: string;
  timeoutMs?: number;
  sandboxImage?: string;
  homeDir?: string;
  signal?: AbortSignal;
}): Promise<ExecResult>;

export function runTestCommand(options: {
  command: string;
  cwd?: string;
  mode?: "auto" | "sandbox" | "host";
  sandboxImage?: string;
  homeDir?: string;
  signal?: AbortSignal;
}): Promise<ExecResult>;
