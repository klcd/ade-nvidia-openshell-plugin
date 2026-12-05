import type { PluginTheme } from "@getpaseo/plugin";
import type {
  PluginScreenProps,
  PluginWorkspacePanelProps,
  WorkspaceRef,
} from "@getpaseo/plugin/client";
import { useRpc, useWorkspace, useWorkspaces } from "@getpaseo/plugin/client";
import { ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import {
  openshellAddL7RuleRpc,
  openshellInspectRpc,
  openshellRemoveTempL7RuleRpc,
  openshellSandboxActionRpc,
  openshellTestCommandRpc,
  openshellToggleModeRpc,
} from "../shared/openshell";
import {
  EgressTab,
  FilesystemTab,
  SettingsTestTab,
  SetupTab,
  StatusPill,
} from "./openshell-tabs";

type TabId = "egress" | "filesystem" | "setup" | "settings";

function WorkspaceChip({
  workspaceRef,
  selectedCwd,
  onSelect,
  theme,
}: {
  workspaceRef: WorkspaceRef;
  selectedCwd: string | undefined;
  onSelect: (directory: string) => void;
  theme: PluginTheme;
}) {
  const ws = useWorkspace(workspaceRef);
  if (!ws) return null;
  const active = selectedCwd === ws.directory;
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => onSelect(ws.directory)}
      style={{
        paddingHorizontal: 10,
        paddingVertical: 5,
        borderRadius: 999,
        backgroundColor: active ? theme.colors.accent : theme.colors.surface2,
        borderWidth: 1,
        borderColor: active ? theme.colors.accent : theme.colors.border,
      }}
    >
      <Text
        style={{
          fontSize: 12,
          fontWeight: "600",
          color: active ? theme.colors.accentForeground : theme.colors.foreground,
        }}
      >
        {ws.name}
      </Text>
    </Pressable>
  );
}

function OpenShellDashboard({
  theme,
  compact,
  fixedCwd,
}: {
  theme: PluginTheme;
  compact: boolean;
  fixedCwd?: string;
}) {
  const toast = useToast();
  const workspaceRefs = useWorkspaces();
  const [selectedCwd, setSelectedCwd] = useState<string | undefined>(fixedCwd);
  const [manualCwdInput, setManualCwdInput] = useState(fixedCwd ?? "");
  const [activeTab, setActiveTab] = useState<TabId>("egress");

  const effectiveCwd = fixedCwd ?? selectedCwd;

  const inspectRpc = useRpc(openshellInspectRpc);
  const toggleRpc = useRpc(openshellToggleModeRpc);
  const addL7Rpc = useRpc(openshellAddL7RuleRpc);
  const removeTempL7Rpc = useRpc(openshellRemoveTempL7RuleRpc);
  const sandboxActionRpc = useRpc(openshellSandboxActionRpc);
  const testCommandRpc = useRpc(openshellTestCommandRpc);

  const inspectQuery = useQuery({
    queryKey: ["openshell", "inspect", effectiveCwd ?? "__default__"],
    queryFn: () => inspectRpc({ cwd: effectiveCwd, includeDoctor: true }),
  });

  const refreshWithReport = async () => {
    await inspectQuery.refetch();
  };

  const toggleMutation = useMutation({
    mutationFn: toggleRpc,
    onSuccess: async (res) => {
      toast.show(res.message, { variant: "success" });
      await refreshWithReport();
    },
    onError: (err) => toast.error(String(err)),
  });

  const addL7Mutation = useMutation({
    mutationFn: addL7Rpc,
    onSuccess: async (res) => {
      toast.show(res.message, { variant: res.ok ? "success" : "error" });
      await refreshWithReport();
    },
    onError: (err) => toast.error(String(err)),
  });

  const removeTempMutation = useMutation({
    mutationFn: removeTempL7Rpc,
    onSuccess: async () => {
      toast.show("Temporary L7 rule updated.", { variant: "info" });
      await refreshWithReport();
    },
    onError: (err) => toast.error(String(err)),
  });

  const sandboxMutation = useMutation({
    mutationFn: sandboxActionRpc,
    onSuccess: async (res) => {
      toast.show(res.message, { variant: res.ok ? "success" : "error" });
      await refreshWithReport();
    },
    onError: (err) => toast.error(String(err)),
  });

  const testMutation = useMutation({
    mutationFn: testCommandRpc,
    onError: (err) => toast.error(String(err)),
  });

  const busy =
    inspectQuery.isFetching ||
    toggleMutation.isPending ||
    addL7Mutation.isPending ||
    removeTempMutation.isPending ||
    sandboxMutation.isPending ||
    testMutation.isPending;

  const report = inspectQuery.data;

  const modeTone = report?.insideContainer
    ? "success"
    : report?.sandboxEnabled
      ? "success"
      : "warning";
  const modeLabel = report?.insideContainer
    ? `CONTAINER (${report.containerSandboxName || "/sandbox"})`
    : report?.sandboxEnabled
      ? "SANDBOX MODE"
      : "HOST MODE";

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.colors.surface0 }}
      contentContainerStyle={{
        padding: compact ? 14 : 20,
        gap: 16,
        maxWidth: 960,
        width: "100%",
        alignSelf: "center",
      }}
    >
      <View
        style={{
          backgroundColor: theme.colors.surface1,
          borderColor: theme.colors.border,
          borderWidth: 1,
          borderRadius: 10,
          padding: 14,
          gap: 12,
        }}
      >
        <View
          style={{
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 10,
            flexWrap: "wrap",
          }}
        >
          <View style={{ gap: 4 }}>
            <Text style={{ fontSize: 18, fontWeight: "700", color: theme.colors.foreground }}>
              OpenShell Bridge {report ? `- ${report.projectName}` : ""}
            </Text>
            <Text style={{ fontSize: 12, color: theme.colors.foregroundMuted }}>
              {report?.workspacePath || effectiveCwd || "Default server workspace"}
            </Text>
          </View>

          <View style={{ flexDirection: "row", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            {report ? <StatusPill label={modeLabel} tone={modeTone} theme={theme} /> : null}
            {report && !report.insideContainer ? (
              <Pressable
                accessibilityRole="button"
                disabled={busy}
                onPress={() =>
                  toggleMutation.mutate({
                    cwd: effectiveCwd,
                    enabled: !report.sandboxEnabled,
                  })
                }
                style={{
                  backgroundColor: theme.colors.accent,
                  paddingHorizontal: 12,
                  paddingVertical: 7,
                  borderRadius: 6,
                }}
              >
                <Text
                  style={{
                    color: theme.colors.accentForeground,
                    fontWeight: "600",
                    fontSize: 12,
                  }}
                >
                  {report.sandboxEnabled ? "Switch to Host Mode" : "Enable Sandbox Mode"}
                </Text>
              </Pressable>
            ) : null}
            <Pressable
              accessibilityRole="button"
              disabled={busy}
              onPress={() => {
                void inspectQuery.refetch();
              }}
              style={{
                backgroundColor: theme.colors.surface2,
                borderColor: theme.colors.border,
                borderWidth: 1,
                paddingHorizontal: 10,
                paddingVertical: 7,
                borderRadius: 6,
              }}
            >
              <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "600" }}>
                Refresh
              </Text>
            </Pressable>
          </View>
        </View>

        {!fixedCwd ? (
          <View style={{ gap: 8 }}>
            {workspaceRefs.length > 0 ? (
              <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                <Text style={{ fontSize: 12, color: theme.colors.foregroundMuted }}>Workspace:</Text>
                {workspaceRefs.map((ref) => (
                  <WorkspaceChip
                    key={ref.key}
                    workspaceRef={ref}
                    selectedCwd={selectedCwd}
                    onSelect={(dir) => {
                      setSelectedCwd(dir);
                      setManualCwdInput(dir);
                    }}
                    theme={theme}
                  />
                ))}
              </View>
            ) : null}

            <View style={{ flexDirection: "row", gap: 8 }}>
              <TextInput
                value={manualCwdInput}
                onChangeText={setManualCwdInput}
                placeholder="Optional workspace path override..."
                placeholderTextColor={theme.colors.foregroundMuted}
                autoCapitalize="none"
                style={{
                  flex: 1,
                  backgroundColor: theme.colors.surface0,
                  borderColor: theme.colors.border,
                  borderWidth: 1,
                  borderRadius: 6,
                  paddingHorizontal: 10,
                  paddingVertical: 6,
                  color: theme.colors.foreground,
                  fontSize: 12,
                }}
              />
              <Pressable
                accessibilityRole="button"
                onPress={() => setSelectedCwd(manualCwdInput.trim() || undefined)}
                style={{
                  backgroundColor: theme.colors.surface2,
                  borderColor: theme.colors.border,
                  borderWidth: 1,
                  paddingHorizontal: 10,
                  paddingVertical: 6,
                  borderRadius: 6,
                  justifyContent: "center",
                }}
              >
                <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "600" }}>
                  Inspect Path
                </Text>
              </Pressable>
            </View>
          </View>
        ) : null}

        <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
          {(
            [
              { id: "egress", label: "Egress" },
              { id: "filesystem", label: "Filesystem" },
              { id: "setup", label: "Setup" },
              { id: "settings", label: "Settings & Test" },
            ] as const
          ).map((tab) => {
            const active = activeTab === tab.id;
            return (
              <Pressable
                key={tab.id}
                accessibilityRole="tab"
                onPress={() => setActiveTab(tab.id)}
                style={{
                  paddingHorizontal: 12,
                  paddingVertical: 7,
                  borderRadius: 6,
                  backgroundColor: active ? theme.colors.accent : theme.colors.surface2,
                  borderWidth: 1,
                  borderColor: active ? theme.colors.accent : theme.colors.border,
                }}
              >
                <Text
                  style={{
                    fontSize: 12,
                    fontWeight: "600",
                    color: active ? theme.colors.accentForeground : theme.colors.foreground,
                  }}
                >
                  {tab.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      {inspectQuery.isLoading ? (
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>
          Inspecting OpenShell workspace state...
        </Text>
      ) : inspectQuery.error ? (
        <Text style={{ color: theme.colors.statusDanger, fontSize: 13 }}>
          Failed to inspect OpenShell state: {String(inspectQuery.error)}
        </Text>
      ) : report ? (
        <>
          {activeTab === "egress" ? (
            <EgressTab
              report={report}
              theme={theme}
              busy={busy}
              onAddRule={(rule) =>
                addL7Mutation.mutate({
                  cwd: effectiveCwd,
                  ...rule,
                })
              }
              onRemoveTempRule={(host, port, sandboxName) =>
                removeTempMutation.mutate({
                  cwd: effectiveCwd,
                  host,
                  port,
                  sandboxName,
                })
              }
            />
          ) : null}

          {activeTab === "filesystem" ? (
            <FilesystemTab
              report={report}
              theme={theme}
              busy={busy}
              onSandboxAction={(action, sandboxName) =>
                sandboxMutation.mutate({
                  cwd: effectiveCwd,
                  action,
                  sandboxName,
                })
              }
            />
          ) : null}

          {activeTab === "setup" ? <SetupTab report={report} theme={theme} /> : null}

          {activeTab === "settings" ? (
            <SettingsTestTab
              report={report}
              theme={theme}
              busy={busy}
              lastTest={testMutation.data ?? null}
              onToggleSettings={(patch) =>
                toggleMutation.mutate({
                  cwd: effectiveCwd,
                  ...patch,
                })
              }
              onTestCommand={(command, execute) =>
                testMutation.mutate({
                  cwd: effectiveCwd,
                  command,
                  execute,
                })
              }
              onApproveBlockedEgress={(blocked, scope, triggerCommand) =>
                addL7Mutation.mutate({
                  cwd: effectiveCwd,
                  scope,
                  host: blocked.host,
                  port: blocked.port,
                  action: "allow",
                  method: blocked.method,
                  path: blocked.path,
                  binary: blocked.binary || "*",
                  triggerCommand,
                })
              }
            />
          ) : null}
        </>
      ) : null}
    </ScrollView>
  );
}

export function OpenShellScreen({ theme, layout, params }: PluginScreenProps) {
  return (
    <OpenShellDashboard
      theme={theme}
      compact={layout.compact}
      fixedCwd={params.cwd || undefined}
    />
  );
}

export function OpenShellWorkspacePanel({
  theme,
  layout,
  workspaceId,
}: PluginWorkspacePanelProps) {
  const ws = useWorkspace(workspaceId);
  return (
    <OpenShellDashboard
      theme={theme}
      compact={layout.compact}
      fixedCwd={ws?.directory}
    />
  );
}
