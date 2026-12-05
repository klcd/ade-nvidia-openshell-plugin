import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  applyAgentOpenBefore,
  handleAddL7Rule,
  handleInspect,
  handleRemoveTempL7Rule,
  handleSandboxAction,
  handleTestCommand,
  handleToggleMode,
} from "./server/openshell";
import {
  detectContainerRuntime,
  getHomeDir,
  getSandboxMode,
  resolveGitWorkspaceInfo,
} from "./server/lib/bridge.mjs";
import {
  openshellAddL7RuleRpc,
  openshellInspectRpc,
  openshellRemoveTempL7RuleRpc,
  openshellSandboxActionRpc,
  openshellTestCommandRpc,
  openshellToggleModeRpc,
} from "./shared/openshell";

export default function contribute(server: PluginServerContext) {
  server.handle(openshellInspectRpc, handleInspect);
  server.handle(openshellToggleModeRpc, handleToggleMode);
  server.handle(openshellAddL7RuleRpc, handleAddL7Rule);
  server.handle(openshellRemoveTempL7RuleRpc, handleRemoveTempL7Rule);
  server.handle(openshellSandboxActionRpc, handleSandboxAction);
  server.handle(openshellTestCommandRpc, handleTestCommand);

  const unhookCreate = server.addHook("agent.create.before", async ({ request }) => {
    const cwd = request.config.cwd;
    const homeDir = getHomeDir();
    const runtime = detectContainerRuntime(cwd);
    const workspacePath = runtime.insideContainer
      ? runtime.containerProjectRoot || cwd
      : resolveGitWorkspaceInfo(cwd).projectRoot;
    const mode = runtime.insideContainer
      ? { enabled: true, idleTimeoutSeconds: 300 }
      : getSandboxMode({ workspacePath, homeDir });

    return {
      config: request.config,
      env: {
        ...(request.env ?? {}),
        OPENSHELL_WORKSPACE_PATH: workspacePath,
        OPENSHELL_SANDBOX_ENABLED: mode.enabled ? "1" : "0",
        OPENSHELL_IDLE_TIMEOUT_SEC: String(mode.idleTimeoutSeconds),
      },
      metadata: request.metadata,
    };
  });

  const unhookOpen = server.addHook("agent.open.before", async ({ request }) => {
    return applyAgentOpenBefore(request);
  });

  return () => {
    unhookCreate();
    unhookOpen();
  };
}
