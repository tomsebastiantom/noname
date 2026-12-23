import { describe, expect, it } from "vitest";
import { agentSystemPrompt } from "./agent-system";

const BASE = {
  orgId: "org-1",
  taskId: "task-1",
  agentType: "site_builder",
  tools: ["readContentInventory", "generateLayoutDraft", "generateContentDraft"],
  draftKinds: ["layout", "content"],
};

describe("agent system prompt target locale", () => {
  it("hands a run's target locale to the agent as data and tells it to use that locale", () => {
    const prompt = agentSystemPrompt({ ...BASE, targetLocale: "fr-CA" });
    expect(prompt).toContain('label="target-locale"');
    expect(prompt).toMatch(/"locale":\s*"fr-CA"/);
    expect(prompt).toMatch(/Use that locale for content drafts/);
  });

  it("adds no target-locale instruction when the run has none", () => {
    expect(agentSystemPrompt(BASE)).not.toContain('label="target-locale"');
  });
});
