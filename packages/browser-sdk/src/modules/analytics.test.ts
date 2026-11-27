import { beforeEach, describe, expect, it, vi } from "vitest";

const { sendWithRetryMock, sendBeaconMock } = vi.hoisted(() => ({
  sendWithRetryMock: vi.fn(async () => undefined),
  sendBeaconMock: vi.fn(),
}));

vi.mock("../core/lifecycle", () => ({ onUnload: () => undefined }));
vi.mock("../core/session", () => ({ touchSession: () => undefined }));
vi.mock("../core/transport", async () => {
  const actual = await vi.importActual<typeof import("../core/transport")>("../core/transport");
  return {
    ...actual,
    sendWithRetry: sendWithRetryMock,
    sendBeacon: sendBeaconMock,
  };
});

import { createAnalyticsModule } from "./analytics";

function moduleWith(preview: boolean) {
  return createAnalyticsModule(
    "http://ingest.test/api/analytics/browser",
    () => ({
      sessionId: "session-1",
      schemaId: null,
      variantId: null,
      audienceKey: null,
      audienceDefinitionVersion: null,
      bindingId: null,
      bindingVersion: null,
      decisionId: null,
      pageKey: "/",
      locale: "en-US",
      preview,
    }),
    () => ({}),
    () => null,
  );
}

function sentEvents(): Array<{ eventType: string; meta: Record<string, unknown> }> {
  return sendWithRetryMock.mock.calls.flatMap((call) => {
    const args = call as unknown as [string, string, number, Record<string, string>];
    return JSON.parse(args[1]) as Array<{ eventType: string; meta: Record<string, unknown> }>;
  });
}

function sentMeta(): Record<string, unknown> {
  const meta = sentEvents()[0]?.meta;
  if (!meta) throw new Error("no event was sent");
  return meta;
}

describe("preview event tagging (RFC-PREVIEW-002 S1)", () => {
  beforeEach(() => {
    sendWithRetryMock.mockClear();
    sendBeaconMock.mockClear();
  });

  it("tags every event with preview:true while previewing", async () => {
    const analytics = moduleWith(true);
    analytics.pageView();
    analytics.track("click", { target: "hero" });
    await analytics.flush();

    const events = sentEvents();
    expect(events.length).toBeGreaterThanOrEqual(2);
    for (const event of events) {
      expect(event.meta).toMatchObject({ preview: true });
    }
  });

  it("does not tag a normal session", async () => {
    const analytics = moduleWith(false);
    analytics.track("click");
    await analytics.flush();

    expect(sentMeta()).not.toHaveProperty("preview");
  });

  it("cannot be un-tagged by a caller-supplied preview:false", async () => {
    const analytics = moduleWith(true);
    analytics.track("click", { preview: false });
    await analytics.flush();

    expect(sentMeta()).toMatchObject({ preview: true });
  });
});
