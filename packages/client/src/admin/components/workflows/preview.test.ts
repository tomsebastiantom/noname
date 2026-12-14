import { layoutEntry } from "@noname/layout-defaults";
import { describe, expect, it } from "vitest";
import type { DraftStep } from "../../../core/workflows/model";
import { previewSend, previewSends, resolveScopePath, templateLines } from "./preview";
import type { TemplatePreviewLabels } from "./workflows-admin-labels";

const LABELS = (() => {
  const spec = layoutEntry("admin_workflows")?.spec as
    | { elements?: Record<string, { type?: unknown; props?: Record<string, unknown> }> }
    | undefined;
  const panel = Object.values(spec?.elements ?? {}).find(
    (element) => element.type === "WorkflowsAdmin",
  );
  return (panel?.props ?? {}) as unknown as TemplatePreviewLabels;
})();

const SAMPLE = {
  input: { to: "sam@example.com", email: "sam@example.com", userId: "user-42" },
  facts: { item: { email: "friend@example.com" }, repeatBuyer: { member: true } },
};

const SEND: DraftStep = {
  id: "hello",
  kind: "send",
  params: {
    trigger: "welcome",
    channel: "email",
    to: "input.email",
    userId: "input.userId",
    locale: "en-US",
    variables: { name: "there", storeName: "Yoga Store", count: 2 },
  },
};

describe("send template preview", () => {
  it("resolves the recipient and lists the variables the template receives", () => {
    const preview = previewSend(SEND, SAMPLE, LABELS);
    expect(preview).toEqual({
      stepId: "hello",
      trigger: "welcome",
      channel: "email",
      locale: "en-US",
      to: { raw: "input.email", resolved: "sam@example.com" },
      userId: "input.userId",
      variables: [
        { name: "name", value: "there", source: "step" },
        { name: "storeName", value: "Yoga Store", source: "step" },
        { name: "count", value: "2", source: "step" },
      ],
      unresolved: [],
    });
    expect(templateLines(preview!)).toEqual([
      "{{name}} = there",
      "{{storeName}} = Yoga Store",
      "{{count}} = 2",
    ]);
  });

  it("shows an unresolved dot path instead of guessing a value", () => {
    const params = SEND.params as Record<string, unknown>;
    const preview = previewSend(
      { ...SEND, params: { ...params, to: "facts.item.email" } },
      SAMPLE,
      LABELS,
    );
    expect(preview?.to).toEqual({ raw: "facts.item.email", resolved: "friend@example.com" });
    const missing = previewSend(
      { ...SEND, params: { ...params, to: "facts.nobody.email" } },
      SAMPLE,
      LABELS,
    );
    expect(missing?.to.resolved).toBeNull();
    expect(missing?.unresolved).toEqual(["to (facts.nobody.email)"]);
  });

  it("is null for a step that is not a send", () => {
    expect(
      previewSend({ id: "pause", kind: "wait", params: { days: 2 } }, SAMPLE, LABELS),
    ).toBeNull();
  });

  it("previews a send nested in a foreach, labelled with both steps", () => {
    const previews = previewSends(
      [
        {
          id: "each",
          kind: "foreach",
          params: {
            over: "facts.people",
            steps: [
              {
                id: "notify",
                kind: "send",
                params: { trigger: "welcome", to: "facts.item.email" },
              },
            ],
          },
        },
      ],
      SAMPLE,
      LABELS,
    );
    expect(previews.map((preview) => preview.stepId)).toEqual(["each/notify"]);
    expect(previews[0]?.to.resolved).toBe("friend@example.com");
  });

  it("previews every send in a draft, in order", () => {
    const previews = previewSends(
      [
        { id: "pause", kind: "wait", params: { days: 2 } },
        SEND,
        { ...SEND, id: "again", params: { trigger: "welcome" } },
      ],
      SAMPLE,
      LABELS,
    );
    expect(previews.map((preview) => preview.stepId)).toEqual(["hello", "again"]);
  });

  it("resolves only what the scope actually holds", () => {
    expect(resolveScopePath(SAMPLE, "facts.repeatBuyer.member")).toBe(true);
    expect(resolveScopePath(SAMPLE, "input.nope")).toBeUndefined();
    expect(resolveScopePath(SAMPLE, "input")).toEqual(SAMPLE.input);
  });
});
