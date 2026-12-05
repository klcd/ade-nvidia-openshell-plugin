import type {
  PluginClientContext,
  PluginSidebarItemProps,
} from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import {
  OpenShellScreen,
  OpenShellWorkspacePanel,
} from "./client/openshell-screen";

function OpenShellSidebarItem({
  currentScreen,
  openScreen,
}: PluginSidebarItemProps) {
  return (
    <SidebarRow
      icon="ShieldCheck"
      active={currentScreen?.screenId === "openshell"}
      onPress={() => openScreen({ screenId: "openshell" })}
    />
  );
}

export default function contribute(client: PluginClientContext) {
  const unregScreen = client.addScreen({
    id: "openshell",
    title: "OpenShell Bridge",
    Component: OpenShellScreen,
  });

  const unregSidebar = client.addSidebarHeaderItem({
    id: "openshell",
    title: "OpenShell",
    Component: OpenShellSidebarItem,
  });

  const unregWorkspacePanel = client.addWorkspacePanel({
    id: "openshell-workspace",
    title: "OpenShell",
    icon: "ShieldCheck",
    locations: ["workspace"],
    Component: OpenShellWorkspacePanel,
  });

  const unregCommand = client.addCommandCenterItem({
    id: "openshell-open",
    title: "Open OpenShell Bridge",
    icon: "ShieldCheck",
    context: "global",
    keywords: ["openshell", "sandbox", "egress", "landlock", "doctor"],
    onSelect: (ctx) => {
      ctx.openScreen({ screenId: "openshell" });
    },
  });

  return () => {
    unregScreen();
    unregSidebar();
    unregWorkspacePanel();
    unregCommand();
  };
}
