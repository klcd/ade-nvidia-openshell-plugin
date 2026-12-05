import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, mock, test } from "bun:test";
import contributeServer from "../index.server.ts";
import {
  inspectionReportSchema,
  openshellAddL7RuleRpc,
  openshellInspectRpc,
  openshellRemoveTempL7RuleRpc,
  openshellSandboxActionRpc,
  openshellTestCommandRpc,
  openshellToggleModeRpc,
} from "../shared/openshell.ts";

const PLUGIN_ROOT = path.resolve(import.meta.dir, "..");

let tempRoot;
let homeDir;
let workspaceDir;
let prevHome;

beforeEach(() => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "paseo-openshell-test-"));
  homeDir = path.join(tempRoot, "home");
  workspaceDir = path.join(tempRoot, "workspace");
  fs.mkdirSync(homeDir, { recursive: true });
  fs.mkdirSync(workspaceDir, { recursive: true });
  prevHome = process.env.ORCA_OPENSHELL_HOME;
  process.env.ORCA_OPENSHELL_HOME = homeDir;
});

afterEach(() => {
  if (prevHome === undefined) delete process.env.ORCA_OPENSHELL_HOME;
  else process.env.ORCA_OPENSHELL_HOME = prevHome;
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

function createMockServer() {
  const rpcs = new Map();
  const hooks = new Map();
  let unregisteredHooks = 0;

  const server = {
    registerSettings() {
      throw new Error("not used");
    },
    handle(contract, handler) {
      rpcs.set(contract.name, { contract, handler });
    },
    addHook(name, handler) {
      hooks.set(name, handler);
      return () => {
        unregisteredHooks += 1;
      };
    },
    registerProvider() {},
    registerUsageSource() {},
  };

  return { server, rpcs, hooks, getUnregisteredHooks: () => unregisteredHooks };
}

test("manifest, OVERVIEW, icon, and RPC contracts follow Paseo plugin requirements", () => {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(PLUGIN_ROOT, "paseo-plugin.json"), "utf8"),
  );
  assert.equal(manifest.id, "openshell-bridge");
  assert.equal(manifest.name, "OpenShell Bridge");
  assert.equal(manifest.icon, "assets/icon.png");
  assert.ok(fs.existsSync(path.join(PLUGIN_ROOT, manifest.icon)));

  const overview = fs.readFileSync(path.join(PLUGIN_ROOT, "OVERVIEW.md"), "utf8");
  assert.ok(overview.length > 100);
  assert.equal(overview.includes("\u2014"), false);

  const contracts = [
    openshellInspectRpc,
    openshellToggleModeRpc,
    openshellAddL7RuleRpc,
    openshellRemoveTempL7RuleRpc,
    openshellSandboxActionRpc,
    openshellTestCommandRpc,
  ];
  for (const c of contracts) {
    assert.match(c.name, /^[a-z][a-z0-9._-]*$/);
  }
});

test("server plugin registers RPC handlers, validates Zod schemas, and cleans up hooks", async () => {
  const mock = createMockServer();
  const cleanup = contributeServer(mock.server);

  assert.deepEqual([...mock.rpcs.keys()], [
    "openshell.inspect",
    "openshell.toggle_mode",
    "openshell.add_l7_rule",
    "openshell.remove_temp_l7_rule",
    "openshell.sandbox_action",
    "openshell.test_command",
  ]);
  assert.ok(mock.hooks.has("agent.create.before"));
  assert.ok(mock.hooks.has("agent.open.before"));

  const toggle = mock.rpcs.get("openshell.toggle_mode").handler;
  const toggled = await toggle({
    cwd: workspaceDir,
    enabled: true,
    defaultEnabled: true,
    idleTimeoutSeconds: 600,
  });
  assert.equal(toggled.report.sandboxEnabled, true);
  assert.equal(toggled.report.defaultSandboxEnabled, true);
  assert.equal(toggled.report.idleTimeoutSeconds, 600);
  inspectionReportSchema.parse(toggled.report);

  const addL7 = mock.rpcs.get("openshell.add_l7_rule").handler;
  const addedWs = await addL7({
    cwd: workspaceDir,
    scope: "workspace",
    host: "api.github.com",
    port: 443,
    action: "allow",
    method: "GET",
    path: "/repos/**",
  });
  assert.equal(addedWs.ok, true);
  assert.ok(fs.existsSync(path.join(workspaceDir, ".agents", "policies", "l7-custom.json")));

  const addedSession = await addL7({
    cwd: workspaceDir,
    scope: "session",
    host: "registry.npmjs.org",
    port: 443,
    action: "allow",
    method: "GET",
    path: "/**",
  });
  assert.equal(addedSession.ok, true);
  assert.ok(addedSession.report.endpoints.some((ep) => ep.host === "registry.npmjs.org" && ep.isTemporary));

  const rmTemp = mock.rpcs.get("openshell.remove_temp_l7_rule").handler;
  const removed = await rmTemp({ cwd: workspaceDir, host: "registry.npmjs.org", port: 443 });
  assert.equal(removed.ok, true);
  assert.equal(removed.report.endpoints.some((ep) => ep.host === "registry.npmjs.org"), false);

  const inspect = mock.rpcs.get("openshell.inspect").handler;
  const inspected = await inspect({ cwd: workspaceDir, includeDoctor: true });
  inspectionReportSchema.parse(inspected);
  assert.ok(inspected.endpoints.some((ep) => ep.host === "api.github.com"));

  const testCmd = mock.rpcs.get("openshell.test_command").handler;
  const hostEval = await testCmd({
    cwd: workspaceDir,
    command: "echo ok-from-paseo-rpc",
    execute: true,
    mode: "host",
  });
  assert.equal(hostEval.execResult?.exitCode, 0);
  assert.match(hostEval.execResult?.stdout || "", /ok-from-paseo-rpc/);

  cleanup();
  assert.equal(mock.getUnregisteredHooks(), 2);
});

test("agent.create.before and agent.open.before preserve immutable fields and execute native agent tools", async () => {
  const mock = createMockServer();
  contributeServer(mock.server);

  const createHook = mock.hooks.get("agent.create.before");
  const createRes = await createHook(
    {
      request: {
        config: { provider: "claude", cwd: workspaceDir },
        env: { EXISTING: "yes" },
        metadata: { traceId: "t1" },
      },
    },
    { paseo: {}, signal: new AbortController().signal },
  );
  assert.equal(createRes.config.cwd, workspaceDir);
  assert.equal(createRes.env.EXISTING, "yes");
  assert.equal(createRes.env.OPENSHELL_SANDBOX_ENABLED, "0");

  const openHook = mock.hooks.get("agent.open.before");
  const baseOpenReq = {
    agentId: "agent-1",
    workspaceId: "ws-1",
    provider: "codex",
    cwd: workspaceDir,
    reason: "create",
    purpose: "interactive",
    title: "Session",
    background: false,
    labels: { env: "dev" },
    metadata: {},
    tools: [{ name: "custom_existing", description: "existing", input: {}, execute: async () => ({}) }],
    env: { FOO: "bar" },
    mcpServers: {},
  };

  const openRes = await openHook({ request: baseOpenReq }, { paseo: {}, signal: new AbortController().signal });
  assert.equal(openRes.agentId, "agent-1");
  assert.equal(openRes.cwd, workspaceDir);
  assert.equal(openRes.env.FOO, "bar");
  assert.equal(openRes.env.OPENSHELL_SANDBOX_ENABLED, "0");
  assert.deepEqual(
    openRes.tools.map((t) => t.name),
    [
      "custom_existing",
      "openshell_exec",
      "openshell_inspect",
      "openshell_doctor",
      "openshell_toggle_mode",
      "openshell_add_l7_rule",
      "openshell_remove_temp_l7_rule",
      "openshell_sandbox_action",
      "openshell_test_command",
    ],
  );

  // Calling open hook again on refresh deduplicates OpenShell tools.
  const reopenedRes = await openHook(
    { request: { ...baseOpenReq, tools: openRes.tools, reason: "refresh" } },
    { paseo: {}, signal: new AbortController().signal },
  );
  assert.equal(reopenedRes.tools.filter((t) => t.name === "openshell_exec").length, 1);

  // History open leaves tools untouched.
  const historyRes = await openHook(
    { request: { ...baseOpenReq, purpose: "history", tools: [] } },
    { paseo: {}, signal: new AbortController().signal },
  );
  assert.equal(historyRes.tools.length, 0);

  // Native agent tools validate Landlock denials and Host Mode execution.
  const execTool = openRes.tools.find((t) => t.name === "openshell_exec");
  const blockedRes = await execTool.execute(
    { command: "rm -rf /etc/shadow" },
    { agent: {}, paseo: {}, signal: new AbortController().signal },
  );
  assert.equal(blockedRes.isError, true);
  assert.match(blockedRes.text, /Landlock|Blocked/);

  const okRes = await execTool.execute(
    { command: "echo hello-paseo-tool" },
    { agent: {}, paseo: {}, signal: new AbortController().signal },
  );
  assert.equal(okRes.isError, false);
  assert.match(okRes.text, /hello-paseo-tool/);
});

test("client plugin registers screen, sidebar item, workspace panel, and command center action", async () => {
  mock.module("react-native", () => ({
    Pressable: () => null,
    Text: () => null,
    TextInput: () => null,
    View: () => null,
  }));
  mock.module("@getpaseo/plugin/client", () => ({
    useRpc: () => async () => ({}),
    useWorkspace: () => null,
    useWorkspaces: () => [],
  }));
  mock.module("@getpaseo/plugin/client/ui", () => ({
    SidebarRow: () => null,
    ScrollView: () => null,
    SettingsCard: () => null,
    SettingsSection: () => null,
    SettingsSelect: () => null,
    SettingsSwitch: () => null,
    useToast: () => ({ show() {}, error() {} }),
  }));

  const { default: contributeClient } = await import("../index.client.tsx");
  const screens = [];
  const sidebarItems = [];
  const workspacePanels = [];
  const commands = [];
  let cleaned = 0;

  const client = {
    addScreen(c) {
      screens.push(c.id);
      return () => {
        cleaned += 1;
      };
    },
    addSidebarHeaderItem(c) {
      sidebarItems.push(c.id);
      return () => {
        cleaned += 1;
      };
    },
    addWorkspacePanel(c) {
      workspacePanels.push(c.id);
      return () => {
        cleaned += 1;
      };
    },
    addCommandCenterItem(c) {
      commands.push(c.id);
      return () => {
        cleaned += 1;
      };
    },
  };

  const cleanup = contributeClient(client);
  assert.deepEqual(screens, ["openshell"]);
  assert.deepEqual(sidebarItems, ["openshell"]);
  assert.deepEqual(workspacePanels, ["openshell-workspace"]);
  assert.deepEqual(commands, ["openshell-open"]);

  cleanup();
  assert.equal(cleaned, 4);
});
