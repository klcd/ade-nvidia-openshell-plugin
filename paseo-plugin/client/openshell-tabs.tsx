import type { PluginTheme } from "@getpaseo/plugin";
import {
  SettingsCard,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import type {
  BlockedEgress,
  InspectionReport,
  evalResultSchema,
  execResultSchema,
} from "../shared/openshell";
import type { z } from "zod";

type EvalResult = z.output<typeof evalResultSchema>;
type ExecResult = z.output<typeof execResultSchema>;

export interface L7RuleInput {
  scope: "session" | "workspace" | "global";
  host: string;
  port: number;
  action: "allow" | "deny";
  method: string;
  path: string;
  triggerCommand?: string;
}

export function StatusPill({
  label,
  tone,
  theme,
}: {
  label: string;
  tone: "success" | "warning" | "danger" | "neutral";
  theme: PluginTheme;
}) {
  const colorMap = {
    success: theme.colors.statusSuccess,
    warning: theme.colors.statusWarning,
    danger: theme.colors.statusDanger,
    neutral: theme.colors.foregroundMuted,
  };
  const fg = colorMap[tone];
  return (
    <View
      style={{
        borderWidth: 1,
        borderColor: fg,
        borderRadius: 999,
        paddingHorizontal: 8,
        paddingVertical: 2,
        backgroundColor: theme.colors.surface2,
      }}
    >
      <Text style={{ fontSize: 11, fontWeight: "600", color: fg }}>{label}</Text>
    </View>
  );
}

export function EgressTab({
  report,
  theme,
  busy,
  onAddRule,
  onRemoveTempRule,
}: {
  report: InspectionReport;
  theme: PluginTheme;
  busy: boolean;
  onAddRule: (rule: L7RuleInput) => void;
  onRemoveTempRule: (host: string, port: number, sandboxName?: string) => void;
}) {
  const [host, setHost] = useState("");
  const [portText, setPortText] = useState("443");
  const [method, setMethod] = useState("GET");
  const [pathPattern, setPathPattern] = useState("/**");
  const [scope, setScope] = useState<"session" | "workspace" | "global">("session");
  const [action, setAction] = useState<"allow" | "deny">("allow");

  const cardStyle = {
    backgroundColor: theme.colors.surface1,
    borderColor: theme.colors.border,
    borderWidth: 1,
    borderRadius: 8,
    padding: 12,
    gap: 8,
  } as const;

  const inputStyle = {
    backgroundColor: theme.colors.surface0,
    borderColor: theme.colors.border,
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 10,
    paddingVertical: 8,
    color: theme.colors.foreground,
    fontSize: 13,
  } as const;

  const submitRule = () => {
    const cleanHost = host.trim();
    if (!cleanHost) return;
    const parsedPort = Number.parseInt(portText.trim(), 10);
    onAddRule({
      scope,
      host: cleanHost,
      port: Number.isFinite(parsedPort) && parsedPort > 0 ? parsedPort : 443,
      action,
      method: method.trim().toUpperCase() || "GET",
      path: pathPattern.trim() || "/**",
    });
    setHost("");
  };

  return (
    <View style={{ gap: 16 }}>
      <SettingsSection title="Add L7 Egress Rule">
        <View style={cardStyle}>
          <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
            <View style={{ flex: 2, minWidth: 180, gap: 4 }}>
              <Text style={{ fontSize: 12, color: theme.colors.foregroundMuted }}>Host</Text>
              <TextInput
                value={host}
                onChangeText={setHost}
                placeholder="api.github.com"
                placeholderTextColor={theme.colors.foregroundMuted}
                autoCapitalize="none"
                style={inputStyle}
              />
            </View>
            <View style={{ width: 84, gap: 4 }}>
              <Text style={{ fontSize: 12, color: theme.colors.foregroundMuted }}>Port</Text>
              <TextInput
                value={portText}
                onChangeText={setPortText}
                placeholder="443"
                placeholderTextColor={theme.colors.foregroundMuted}
                style={inputStyle}
              />
            </View>
            <View style={{ width: 92, gap: 4 }}>
              <Text style={{ fontSize: 12, color: theme.colors.foregroundMuted }}>Method</Text>
              <TextInput
                value={method}
                onChangeText={setMethod}
                placeholder="GET"
                placeholderTextColor={theme.colors.foregroundMuted}
                autoCapitalize="characters"
                style={inputStyle}
              />
            </View>
            <View style={{ flex: 1, minWidth: 130, gap: 4 }}>
              <Text style={{ fontSize: 12, color: theme.colors.foregroundMuted }}>Path</Text>
              <TextInput
                value={pathPattern}
                onChangeText={setPathPattern}
                placeholder="/**"
                placeholderTextColor={theme.colors.foregroundMuted}
                autoCapitalize="none"
                style={inputStyle}
              />
            </View>
          </View>

          <SettingsCard>
            <SettingsSelect
              label="Persistence Scope"
              hint="Session rules tag as Temporary; workspace writes .agents/policies/l7-custom.json"
              value={scope}
              options={[
                { label: "Session (Temporary)", value: "session" },
                { label: "Workspace (.agents/policies/l7-custom.json)", value: "workspace" },
                { label: "Global (paseo.json)", value: "global" },
              ]}
              onValueChange={(value) => {
                if (value === "session" || value === "workspace" || value === "global") {
                  setScope(value);
                }
              }}
            />
            <SettingsSelect
              label="Rule Decision"
              value={action}
              options={[
                { label: "Allow", value: "allow" },
                { label: "Deny", value: "deny" },
              ]}
              onValueChange={(value) => {
                if (value === "allow" || value === "deny") {
                  setAction(value);
                }
              }}
            />
          </SettingsCard>

          <Pressable
            accessibilityRole="button"
            disabled={busy || !host.trim()}
            onPress={submitRule}
            style={{
              alignSelf: "flex-start",
              backgroundColor:
                busy || !host.trim() ? theme.colors.surface2 : theme.colors.accent,
              paddingHorizontal: 14,
              paddingVertical: 8,
              borderRadius: 6,
            }}
          >
            <Text
              style={{
                color:
                  busy || !host.trim()
                    ? theme.colors.foregroundMuted
                    : theme.colors.accentForeground,
                fontWeight: "600",
                fontSize: 13,
              }}
            >
              Apply L7 Rule
            </Text>
          </Pressable>
        </View>
      </SettingsSection>

      <SettingsSection title={`Allowed / Filtered Endpoints (${report.endpoints.length})`}>
        {report.endpoints.length === 0 ? (
          <View style={cardStyle}>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>
              No L7 HTTP endpoints found in workspace, session, or global policy files.
            </Text>
          </View>
        ) : (
          <View style={{ gap: 8 }}>
            {report.endpoints.map((ep, idx) => (
              <View key={`${ep.host}:${ep.port}:${ep.policyName}:${idx}`} style={cardStyle}>
                <View
                  style={{
                    flexDirection: "row",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 8,
                    flexWrap: "wrap",
                  }}
                >
                  <Text style={{ color: theme.colors.foreground, fontWeight: "600", fontSize: 14 }}>
                    {ep.host}:{ep.port} ({ep.protocol})
                  </Text>
                  <View style={{ flexDirection: "row", gap: 6, alignItems: "center" }}>
                    <StatusPill label={ep.source} tone={ep.isTemporary ? "warning" : "neutral"} theme={theme} />
                    {ep.isTemporary ? (
                      <Pressable
                        accessibilityRole="button"
                        disabled={busy}
                        onPress={() => onRemoveTempRule(ep.host, ep.port, ep.sandboxName)}
                        style={{
                          paddingHorizontal: 8,
                          paddingVertical: 4,
                          borderRadius: 4,
                          borderWidth: 1,
                          borderColor: theme.colors.statusDanger,
                        }}
                      >
                        <Text style={{ color: theme.colors.statusDanger, fontSize: 11, fontWeight: "600" }}>
                          Revoke
                        </Text>
                      </Pressable>
                    ) : null}
                  </View>
                </View>

                <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
                  Policy: {ep.policyName} | Access: {ep.access} | Binaries:{" "}
                  {ep.binaries.length > 0 ? ep.binaries.join(", ") : "*"}
                </Text>

                {ep.l7Rules.length > 0 ? (
                  <View style={{ gap: 4 }}>
                    {ep.l7Rules.map((rule, rIdx) => (
                      <Text
                        key={`${rule.action}:${rule.method}:${rule.path}:${rIdx}`}
                        style={{
                          fontSize: 12,
                          color:
                            rule.action === "deny"
                              ? theme.colors.statusDanger
                              : theme.colors.statusSuccess,
                        }}
                      >
                        {rule.action.toUpperCase()} {rule.method} {rule.path}
                      </Text>
                    ))}
                  </View>
                ) : null}
              </View>
            ))}
          </View>
        )}
      </SettingsSection>
    </View>
  );
}

export function FilesystemTab({
  report,
  theme,
  busy,
  onSandboxAction,
}: {
  report: InspectionReport;
  theme: PluginTheme;
  busy: boolean;
  onSandboxAction: (action: "pause" | "resume" | "delete", sandboxName: string) => void;
}) {
  const cardStyle = {
    backgroundColor: theme.colors.surface1,
    borderColor: theme.colors.border,
    borderWidth: 1,
    borderRadius: 8,
    padding: 12,
    gap: 8,
  } as const;

  return (
    <View style={{ gap: 16 }}>
      <SettingsSection title="Landlock Filesystem Boundaries">
        <View style={cardStyle}>
          <View style={{ flexDirection: "row", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <StatusPill label={`Landlock: ${report.landlock}`} tone="success" theme={theme} />
            <StatusPill
              label={report.includeWorkdir ? "Workdir Included RW" : "Workdir Explicit Only"}
              tone={report.includeWorkdir ? "success" : "warning"}
              theme={theme}
            />
          </View>
          <Text style={{ color: theme.colors.foreground, fontSize: 13 }}>
            Default RW: /sandbox/{report.projectName} and /tmp
          </Text>
          {report.readWrite.length > 0 ? (
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
              Extra Read/Write: {report.readWrite.join(", ")}
            </Text>
          ) : null}
          {report.readOnly.length > 0 ? (
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
              Read-Only: {report.readOnly.join(", ")}
            </Text>
          ) : null}
          {report.policyFiles.length > 0 ? (
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
              Policy Files: {report.policyFiles.join(" | ")}
            </Text>
          ) : null}
        </View>
      </SettingsSection>

      <SettingsSection title={`Active Workspace Sandboxes (${report.activeSandboxes.length})`}>
        {report.activeSandboxes.length === 0 ? (
          <View style={cardStyle}>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>
              No active or paused OpenShell sandbox matched for {report.projectName}.
            </Text>
          </View>
        ) : (
          <View style={{ gap: 8 }}>
            {report.activeSandboxes.map((sb) => {
              const isPaused = sb.phase.toLowerCase() === "paused";
              return (
                <View key={sb.name} style={cardStyle}>
                  <View
                    style={{
                      flexDirection: "row",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: 8,
                      flexWrap: "wrap",
                    }}
                  >
                    <Text style={{ color: theme.colors.foreground, fontWeight: "600", fontSize: 14 }}>
                      {sb.name}
                    </Text>
                    <StatusPill
                      label={sb.phase}
                      tone={isPaused ? "warning" : "success"}
                      theme={theme}
                    />
                  </View>
                  <View style={{ flexDirection: "row", gap: 8 }}>
                    <Pressable
                      accessibilityRole="button"
                      disabled={busy}
                      onPress={() => onSandboxAction(isPaused ? "resume" : "pause", sb.name)}
                      style={{
                        paddingHorizontal: 10,
                        paddingVertical: 6,
                        borderRadius: 6,
                        backgroundColor: theme.colors.surface2,
                        borderWidth: 1,
                        borderColor: theme.colors.border,
                      }}
                    >
                      <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "600" }}>
                        {isPaused ? "Resume" : "Pause"}
                      </Text>
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      disabled={busy}
                      onPress={() => onSandboxAction("delete", sb.name)}
                      style={{
                        paddingHorizontal: 10,
                        paddingVertical: 6,
                        borderRadius: 6,
                        borderWidth: 1,
                        borderColor: theme.colors.statusDanger,
                      }}
                    >
                      <Text style={{ color: theme.colors.statusDanger, fontSize: 12, fontWeight: "600" }}>
                        Delete
                      </Text>
                    </Pressable>
                  </View>
                </View>
              );
            })}
          </View>
        )}
      </SettingsSection>

      <SettingsSection title={`CLI Permission Rules (${report.cliRules.length})`}>
        {report.cliRules.length === 0 ? (
          <View style={cardStyle}>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>
              No .agents/permissions/*.yaml rules loaded.
            </Text>
          </View>
        ) : (
          <View style={cardStyle}>
            {report.cliRules.map((rule, idx) => (
              <View
                key={`${rule.sourceFile}:${rule.raw}:${idx}`}
                style={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: 8,
                }}
              >
                <Text style={{ color: theme.colors.foreground, fontSize: 12, flex: 1 }}>
                  {rule.raw}
                </Text>
                <StatusPill
                  label={`${rule.action.toUpperCase()} (${rule.scope})`}
                  tone={
                    rule.action === "deny"
                      ? "danger"
                      : rule.action === "ask"
                        ? "warning"
                        : "success"
                  }
                  theme={theme}
                />
              </View>
            ))}
          </View>
        )}
      </SettingsSection>
    </View>
  );
}

export function SetupTab({
  report,
  theme,
}: {
  report: InspectionReport;
  theme: PluginTheme;
}) {
  const cardStyle = {
    backgroundColor: theme.colors.surface1,
    borderColor: theme.colors.border,
    borderWidth: 1,
    borderRadius: 8,
    padding: 12,
    gap: 8,
  } as const;

  const checks = report.doctor?.checks ?? [];
  const images = report.images?.images ?? [];

  return (
    <View style={{ gap: 16 }}>
      <SettingsSection title="OpenShell Doctor Diagnostics">
        {checks.length === 0 ? (
          <View style={cardStyle}>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>
              Click Refresh to run host CLI, gateway, and Docker diagnostics.
            </Text>
          </View>
        ) : (
          <View style={{ gap: 8 }}>
            {checks.map((c) => (
              <View key={c.id} style={cardStyle}>
                <View
                  style={{
                    flexDirection: "row",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 8,
                  }}
                >
                  <Text style={{ color: theme.colors.foreground, fontWeight: "600", fontSize: 13 }}>
                    {c.label}
                  </Text>
                  <StatusPill
                    label={c.status.toUpperCase()}
                    tone={
                      c.status === "pass"
                        ? "success"
                        : c.status === "warn"
                          ? "warning"
                          : "danger"
                    }
                    theme={theme}
                  />
                </View>
                <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{c.detail}</Text>
              </View>
            ))}
          </View>
        )}
      </SettingsSection>

      <SettingsSection title="Required Sandbox Docker Images">
        {images.length === 0 ? (
          <View style={cardStyle}>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>
              {report.images?.error || "Docker image inventory not collected yet."}
            </Text>
          </View>
        ) : (
          <View style={{ gap: 8 }}>
            {images.map((img) => (
              <View key={img.name} style={cardStyle}>
                <View
                  style={{
                    flexDirection: "row",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 8,
                  }}
                >
                  <Text style={{ color: theme.colors.foreground, fontWeight: "600", fontSize: 13 }}>
                    {img.name}
                  </Text>
                  <StatusPill
                    label={img.present ? "READY" : "MISSING"}
                    tone={img.present ? "success" : "danger"}
                    theme={theme}
                  />
                </View>
                <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{img.role}</Text>
              </View>
            ))}
          </View>
        )}
      </SettingsSection>
    </View>
  );
}

export function SettingsTestTab({
  report,
  theme,
  busy,
  lastTest,
  onToggleSettings,
  onTestCommand,
  onApproveBlockedEgress,
}: {
  report: InspectionReport;
  theme: PluginTheme;
  busy: boolean;
  lastTest: { evalResult: EvalResult; execResult: ExecResult | null } | null;
  onToggleSettings: (patch: {
    enabled?: boolean;
    defaultEnabled?: boolean;
    idleTimeoutSeconds?: number;
  }) => void;
  onTestCommand: (command: string, execute: boolean) => void;
  onApproveBlockedEgress: (
    blocked: BlockedEgress,
    scope: "session" | "workspace" | "global",
    triggerCommand: string,
  ) => void;
}) {
  const [command, setCommand] = useState("git status -sb");

  const cardStyle = {
    backgroundColor: theme.colors.surface1,
    borderColor: theme.colors.border,
    borderWidth: 1,
    borderRadius: 8,
    padding: 12,
    gap: 10,
  } as const;

  const inputStyle = {
    backgroundColor: theme.colors.surface0,
    borderColor: theme.colors.border,
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 10,
    paddingVertical: 8,
    color: theme.colors.foreground,
    fontSize: 13,
  } as const;

  return (
    <View style={{ gap: 16 }}>
      <SettingsSection title="Shared OpenShell Defaults">
        <SettingsCard>
          <SettingsSwitch
            label="Workspace Sandbox Mode"
            hint={
              report.sandboxInheritedFrom
                ? `Inherited from ${report.sandboxInheritedFrom}`
                : "Synced via ~/.config/orca-openshell/sandbox-mode.json"
            }
            disabled={busy || report.insideContainer}
            value={report.sandboxEnabled}
            onValueChange={(enabled) => onToggleSettings({ enabled })}
          />
          <SettingsSwitch
            label="Global Default Sandbox Mode"
            hint="Default for new workspaces without an explicit per-worktree setting"
            disabled={busy}
            value={report.defaultSandboxEnabled}
            onValueChange={(defaultEnabled) => onToggleSettings({ defaultEnabled })}
          />
          <SettingsSelect
            label="Auto-Pause Idle Timeout"
            disabled={busy}
            value={String(report.idleTimeoutSeconds)}
            options={[
              { label: "1 minute (60s)", value: "60" },
              { label: "5 minutes (300s)", value: "300" },
              { label: "15 minutes (900s)", value: "900" },
              { label: "30 minutes (1800s)", value: "1800" },
              { label: "60 minutes (3600s)", value: "3600" },
            ]}
            onValueChange={(val) =>
              onToggleSettings({ idleTimeoutSeconds: Number.parseInt(val, 10) || 300 })
            }
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Policy Evaluator & Sandbox Command Runner">
        <View style={cardStyle}>
          <TextInput
            value={command}
            onChangeText={setCommand}
            placeholder="curl -sI https://api.github.com"
            placeholderTextColor={theme.colors.foregroundMuted}
            autoCapitalize="none"
            style={inputStyle}
          />
          <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
            <Pressable
              accessibilityRole="button"
              disabled={busy || !command.trim()}
              onPress={() => onTestCommand(command.trim(), false)}
              style={{
                paddingHorizontal: 12,
                paddingVertical: 8,
                borderRadius: 6,
                backgroundColor: theme.colors.surface2,
                borderWidth: 1,
                borderColor: theme.colors.border,
              }}
            >
              <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "600" }}>
                Evaluate Policy (Dry-Run)
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              disabled={busy || !command.trim()}
              onPress={() => onTestCommand(command.trim(), true)}
              style={{
                paddingHorizontal: 12,
                paddingVertical: 8,
                borderRadius: 6,
                backgroundColor: theme.colors.accent,
              }}
            >
              <Text
                style={{
                  color: theme.colors.accentForeground,
                  fontSize: 12,
                  fontWeight: "600",
                }}
              >
                {report.sandboxEnabled ? "Execute in Sandbox" : "Execute on Host"}
              </Text>
            </Pressable>
          </View>

          {lastTest ? (
            <View
              style={{
                marginTop: 4,
                paddingTop: 10,
                borderTopWidth: 1,
                borderTopColor: theme.colors.border,
                gap: 8,
              }}
            >
              <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
                <StatusPill
                  label={lastTest.evalResult.verdict.toUpperCase()}
                  tone={
                    lastTest.evalResult.verdict === "deny"
                      ? "danger"
                      : lastTest.evalResult.verdict === "ask"
                        ? "warning"
                        : "success"
                  }
                  theme={theme}
                />
                <Text style={{ color: theme.colors.foreground, fontSize: 12, flex: 1 }}>
                  {lastTest.evalResult.summary}
                </Text>
              </View>

              {lastTest.evalResult.sandboxChecks.map((check, idx) => (
                <Text
                  key={`${check.layer}:${idx}`}
                  style={{
                    fontSize: 12,
                    color:
                      check.status === "block"
                        ? theme.colors.statusDanger
                        : check.status === "warn"
                          ? theme.colors.statusWarning
                          : theme.colors.foregroundMuted,
                  }}
                >
                  [{check.status.toUpperCase()}] {check.layer}: {check.detail}
                </Text>
              ))}

              {lastTest.execResult ? (
                <View style={{ gap: 6 }}>
                  <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "600" }}>
                    Exit {lastTest.execResult.exitCode} ({lastTest.execResult.sandboxName})
                  </Text>
                  {lastTest.execResult.stdout.trim() ? (
                    <Text
                      selectable
                      style={{
                        color: theme.colors.foreground,
                        backgroundColor: theme.colors.surface0,
                        padding: 8,
                        borderRadius: 6,
                        fontSize: 12,
                      }}
                    >
                      {lastTest.execResult.stdout.trim()}
                    </Text>
                  ) : null}
                  {lastTest.execResult.stderr.trim() ? (
                    <Text
                      selectable
                      style={{
                        color: theme.colors.statusDanger,
                        backgroundColor: theme.colors.surface0,
                        padding: 8,
                        borderRadius: 6,
                        fontSize: 12,
                      }}
                    >
                      {lastTest.execResult.stderr.trim()}
                    </Text>
                  ) : null}

                  {lastTest.execResult.blockedEgress ? (
                    <View style={{ gap: 6 }}>
                      <Text style={{ color: theme.colors.statusWarning, fontSize: 12, fontWeight: "600" }}>
                        Blocked Egress: {lastTest.execResult.blockedEgress.method} https://
                        {lastTest.execResult.blockedEgress.host}:
                        {lastTest.execResult.blockedEgress.port}
                        {lastTest.execResult.blockedEgress.path}
                      </Text>
                      <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
                        {(["session", "workspace", "global"] as const).map((sc) => (
                          <Pressable
                            key={sc}
                            accessibilityRole="button"
                            disabled={busy}
                            onPress={() => {
                              if (lastTest.execResult?.blockedEgress) {
                                onApproveBlockedEgress(
                                  lastTest.execResult.blockedEgress,
                                  sc,
                                  lastTest.evalResult.command,
                                );
                              }
                            }}
                            style={{
                              paddingHorizontal: 10,
                              paddingVertical: 5,
                              borderRadius: 6,
                              backgroundColor: theme.colors.surface2,
                              borderWidth: 1,
                              borderColor: theme.colors.border,
                            }}
                          >
                            <Text style={{ color: theme.colors.foreground, fontSize: 11, fontWeight: "600" }}>
                              Allow ({sc})
                            </Text>
                          </Pressable>
                        ))}
                      </View>
                    </View>
                  ) : null}
                </View>
              ) : null}
            </View>
          ) : null}
        </View>
      </SettingsSection>
    </View>
  );
}
