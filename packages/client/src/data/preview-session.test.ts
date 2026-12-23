import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { savePreviewSession } from "./preview-session";

describe("preview session transport", () => {
  beforeEach(() => {
    vi.stubGlobal("document", { cookie: "" });
    vi.stubGlobal("sessionStorage", {
      getItem: () => null,
      setItem: () => undefined,
      removeItem: () => undefined,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("mints the whole view context through the contract route", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit = {}) => {
        calls.push({ url, init });
        return new Response(
          JSON.stringify({ data: { active: true, expiresAt: "2026-12-22T00:00:00.000Z" } }),
          { status: 201, headers: { "content-type": "application/json" } },
        );
      }),
    );

    await savePreviewSession({
      environment: "live",
      snapshotId: null,
      audienceKey: null,
      locale: "fr-FR",
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("/api/preview/sessions");
    expect(calls[0]?.init.method).toBe("POST");
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      environment: "live",
      snapshotId: null,
      audienceKey: null,
      locale: "fr-FR",
    });
  });

  it("can carry the creator's unpublished page draft in the signed session", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit = {}) => {
        calls.push({ url, init });
        return new Response(
          JSON.stringify({ data: { active: true, expiresAt: "2026-12-22T00:00:00.000Z" } }),
          { status: 201, headers: { "content-type": "application/json" } },
        );
      }),
    );

    await savePreviewSession({
      environment: "live",
      snapshotId: null,
      audienceKey: null,
      locale: "en-US",
      pageDraft: {
        runId: "run-1",
        path: "/community-pottery-studio",
        locale: "en-US",
        layoutRef: "community-pottery-studio",
        contentRef: "product:content-1",
      },
    });

    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      environment: "live",
      snapshotId: null,
      audienceKey: null,
      locale: "en-US",
      pageDraft: {
        runId: "run-1",
        path: "/community-pottery-studio",
        locale: "en-US",
        layoutRef: "community-pottery-studio",
        contentRef: "product:content-1",
      },
    });
  });
});
