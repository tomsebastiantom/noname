import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { activateAudienceVersion, listAudiences } from "../data/audiences";

/**
 * Client-side audience parse (CON-03).
 *
 * The client read path was migrated to `apiFetchDataParsed` one round earlier, so these cases pass on the parent commit too —
 * they pin the parse (shape), they do not prove a fix. The parent-failing evidence for this round is the server-side write body
 * (`definitions-routes.test.ts`, "rejects an activity type that is not a string"). Stated here rather than implied, per §48.
 */
function respondWith(data: unknown, status = 200) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify({ data }), { status })),
  );
}

const DEFINITION = {
  id: "aud-1",
  orgId: "org-1",
  key: "recent_buyer",
  status: "active",
  activeVersion: 1,
  createdAt: "2026-11-30T10:00:00.000Z",
  updatedAt: "2026-11-30T10:00:00.000Z",
  versions: [
    {
      orgId: "org-1",
      audienceKey: "recent_buyer",
      version: 1,
      activityType: "order",
      activityVersion: 1,
      condition: { any: [{ field: "orderCount", operator: "gte", value: 1 }] },
      action: "assign",
      expiry: { afterMs: 86_400_000 },
      status: "active",
      createdBy: "user-1",
      createdAt: "2026-11-30T10:00:00.000Z",
      activatedAt: null,
    },
  ],
};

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

describe("listAudiences parses its contract", () => {
  it("returns parsed definitions", async () => {
    respondWith({ items: [DEFINITION], nextCursor: "next-audiences" });

    await expect(listAudiences()).resolves.toEqual({
      items: [DEFINITION],
      nextCursor: "next-audiences",
    });
  });

  it("rejects a definition whose status the server does not declare", async () => {
    respondWith({ items: [{ ...DEFINITION, status: "paused" }], nextCursor: null });

    await expect(listAudiences()).rejects.toThrow(/status/);
  });

  it("rejects a drifted nested condition instead of rendering it", async () => {
    respondWith({
      items: [
        {
          ...DEFINITION,
          versions: [
            {
              ...DEFINITION.versions[0],
              condition: { any: [{ field: "orderCount", operator: "gteOrMore", value: 1 }] },
            },
          ],
        },
      ],
      nextCursor: null,
    });

    // zod reports the union path (`0.versions.0.condition`) rather than the leaf operator, so assert the path the boundary
    // actually renders.
    await expect(listAudiences()).rejects.toThrow(/versions\.0\.condition/);
  });

  it("encodes the page cursor instead of an offset", async () => {
    const fetchMock = vi.fn(async (..._args: unknown[]) =>
      new Response(JSON.stringify({ data: { items: [DEFINITION], nextCursor: null } }), {
        status: 200,
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await listAudiences({ limit: 25, cursor: "pc1.k1.opaque" });

    const url = String(fetchMock.mock.calls[0]?.[0]);
    expect(url).toContain("limit=25");
    expect(url).toContain("cursor=pc1.k1.opaque");
    expect(url).not.toContain("offset=");
  });
});

describe("activateAudienceVersion parses its contract", () => {
  it("rejects a version whose status the server does not declare", async () => {
    // Parent behaviour: `apiFetchData` cast this and returned `{status:"paused"}` to the caller.
    respondWith({ ...DEFINITION.versions[0], status: "paused" });

    await expect(activateAudienceVersion("recent_buyer", 1)).rejects.toThrow(/status/);
  });

  it("resolves a well-formed version", async () => {
    respondWith({ ...DEFINITION.versions[0], status: "active" });

    await expect(activateAudienceVersion("recent_buyer", 1)).resolves.toMatchObject({
      status: "active",
    });
  });
});
