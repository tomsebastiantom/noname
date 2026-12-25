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

describe("site_builder content draft when no fitting type exists (D-029)", () => {
  it("proposes layout only when no registered content type fits, and never targets an unrelated type", () => {
    const prompt = agentSystemPrompt({
      ...BASE,
      tenantVocabulary: {
        contentTypes: ["auth_provider", "page"],
        locales: ["en-US"],
        defaultLocale: "en-US",
        truncated: false,
      },
    });
    expect(prompt).toContain('label="tenant-vocabulary"');
    expect(prompt).toContain(
      "Choose the content type for the page's content from the vocabulary: pick a registered type whose name clearly describes page content (or the type the user names); never target a type named for auth, preferences, notifications, templates, or other non-page data.",
    );
    expect(prompt).toContain(
      "If no registered content type fits the page's content, propose only the layout draft and say why in your summary; never target an unrelated registered type just to produce a content draft.",
    );
    expect(prompt).toContain(
      "An empty inventory is normal for a new page: the content draft is a NEW entry (operation create), so propose it anyway with page copy, even when readContentInventory found no entries; both drafts are part of building a page.",
    );
  });
});
