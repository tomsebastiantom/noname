import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startAgentWorker } from "./agent/worker";
import { startAnalyticsWorker } from "./analytics/worker";
import { startCommsWorker } from "./notifications/worker";
import { startCatalogBuildWorker } from "./tenant/worker";
import { startWebhookOutboundWorker } from "./webhooks/outbound-worker";

describe("background workers respect RUN_WORKERS=false", () => {
  beforeEach(() => {
    process.env.RUN_WORKERS = "false";
  });

  afterEach(() => {
    delete process.env.RUN_WORKERS;
  });

  it("startAgentWorker returns null", () => {
    // The deps are required by type (F2 review: a worker with no stop check must not compile); RUN_WORKERS=false
    // still returns null before any of them is used.
    expect(
      startAgentWorker(
        {} as never,
        {} as never,
        { killSwitch: {} as never, drafts: {} as never },
        null,
      ),
    ).toBeNull();
  });

  it("startWebhookOutboundWorker returns null", () => {
    expect(
      startWebhookOutboundWorker({
        storage: {} as never,
        secrets: {} as never,
        errorSink: null,
      }),
    ).toBeNull();
  });

  it("startCommsWorker returns null on both lanes", () => {
    const deps = { storage: {} as never, secrets: {} as never, errorSink: null };
    expect(startCommsWorker(deps, "tx")).toBeNull();
    expect(startCommsWorker(deps, "bulk")).toBeNull();
  });

  it("startCatalogBuildWorker returns null", () => {
    expect(
      startCatalogBuildWorker({} as never, {} as never, undefined, undefined, null),
    ).toBeNull();
  });

  it("startAnalyticsWorker returns null", () => {
    expect(startAnalyticsWorker({} as never, null)).toBeNull();
  });
});
