import { visualEditorShellLabels as labels } from "@noname/layout-defaults";
import { describe, expect, it } from "vitest";
import { agentLiveStatusText } from "./AgentPanel";

const base = {
  labels,
  agentName: "Site builder",
  agentInPresence: false,
  agentTaskRunning: false,
  collabError: null,
  collabUnavailable: false,
  collabConnected: false,
};

describe("agent live-status copy", () => {
  it("does not tell a user with collaboration disabled to refresh to reconnect", () => {
    expect(agentLiveStatusText({ ...base, collabEnabled: false })).toBe(
      labels.collabUnavailableLabel,
    );
    expect(agentLiveStatusText({ ...base, collabEnabled: true, collabUnavailable: true })).toBe(
      labels.collabUnavailableLabel,
    );
  });

  it("keeps the reconnect hint only for an enabled, transiently disconnected collaboration", () => {
    expect(agentLiveStatusText({ ...base, collabEnabled: true })).toBe(
      labels.agentCanvasOfflineHint,
    );
  });
});
