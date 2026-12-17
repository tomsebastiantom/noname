import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN_STATE } from "../admin-state";
import { audienceActions, resetAudienceDefinitionsPagerForTests } from "./audiences";

/**
 * Final-delta fix: the definitions list is a summary page only. Version history is fetched for
 * the selected definition through its own cursor pager with Previous/Next history.
 */

const SUMMARY = {
  id: "aud-1",
  orgId: "org-1",
  key: "recent_buyer",
  status: "active",
  activeVersion: 1,
  createdAt: "2026-11-30T10:00:00.000Z",
  updatedAt: "2026-11-30T10:00:00.000Z",
};

function version(n: number) {
  return {
    orgId: "org-1",
    audienceKey: "recent_buyer",
    version: n,
    activityType: "order",
    activityVersion: 1,
    condition: { any: [{ field: "orderCount", operator: "gte", value: 1 }] },
    action: "assign",
    expiry: { afterMs: 86_400_000 },
    status: "draft",
    createdBy: "user-1",
    createdAt: "2026-11-30T10:00:00.000Z",
    activatedAt: null,
  };
}

function harness() {
  const state: Record<string, unknown> = {};
  return {
    state,
    setState: (path: string, value: unknown) => {
      state[path] = value;
    },
  };
}

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

let urls: string[];

function stubAudienceApi(versionPages: Array<{ items: unknown[]; nextCursor: string | null }>) {
  let versionPage = 0;
  urls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL) => {
      const url = String(input);
      urls.push(url);
      if (url.includes("/versions")) {
        const page = versionPages[versionPage] ?? { items: [], nextCursor: null };
        versionPage += 1;
        return jsonResponse({ data: page });
      }
      if (url.includes("/activity-types")) return jsonResponse({ data: [] });
      return jsonResponse({ data: { items: [SUMMARY], nextCursor: "defs-next" } });
    }),
  );
}

beforeEach(() => {
  resetAudienceDefinitionsPagerForTests();
  vi.stubGlobal("document", { cookie: "" });
  vi.stubGlobal("sessionStorage", {
    getItem: () => null,
    setItem: () => undefined,
    removeItem: () => undefined,
  });
});

afterEach(() => {
  resetAudienceDefinitionsPagerForTests();
  vi.unstubAllGlobals();
});

describe("audience definitions list and selected version history", () => {
  it("loads the definitions page as summaries with one request and no version fan-out", async () => {
    stubAudienceApi([]);
    const { state, setState } = harness();

    await audienceActions.loadAudiencesAdmin({}, setState);

    expect(urls.filter((url) => url.includes("/api/audiences/definitions"))).toEqual([
      "/api/audiences/definitions",
    ]);
    expect(urls.some((url) => url.includes("/versions"))).toBe(false);
    expect(state[ADMIN_STATE.audiences.definitions]).toEqual([SUMMARY]);
    expect((state[ADMIN_STATE.audiences.definitions] as unknown[])[0]).not.toHaveProperty(
      "versions",
    );
    expect(state[ADMIN_STATE.audiences.nextCursor]).toBe("defs-next");
  });

  it("fetches versions only when a definition is loaded and pages Next/Previous by cursor", async () => {
    stubAudienceApi([
      { items: [version(1), version(2)], nextCursor: "versions-v2" },
      { items: [version(3)], nextCursor: null },
      { items: [version(1), version(2)], nextCursor: "versions-v2" },
    ]);
    const { state, setState } = harness();

    await audienceActions.loadAudienceVersions({ audienceKey: "recent_buyer" }, setState);
    expect(state[ADMIN_STATE.audiences.versions]).toEqual([version(1), version(2)]);
    expect(state[ADMIN_STATE.audiences.versionsAudienceKey]).toBe("recent_buyer");
    expect(state[ADMIN_STATE.audiences.versionsNextCursor]).toBe("versions-v2");
    expect(urls).toEqual(["/api/audiences/definitions/recent_buyer/versions"]);

    await audienceActions.nextAudienceVersionsPage({}, setState);
    expect(urls[1]).toContain("cursor=versions-v2");
    expect(state[ADMIN_STATE.audiences.versions]).toEqual([version(3)]);
    expect(state[ADMIN_STATE.audiences.versionsNextCursor]).toBeNull();
    expect(state[ADMIN_STATE.audiences.versionsPageCursors]).toEqual([null, "versions-v2"]);

    await audienceActions.previousAudienceVersionsPage({}, setState);
    expect(urls[2]).not.toContain("cursor=");
    expect(state[ADMIN_STATE.audiences.versions]).toEqual([version(1), version(2)]);
    expect(state[ADMIN_STATE.audiences.versionsPageCursors]).toEqual([null]);
  });
});
