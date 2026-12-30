import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  archiveFlag,
  countFlags,
  previewFlag,
  getFlag,
  listFlagEvaluations,
  listFlags,
  updateFlag,
} from "./flags";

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

function respond(body: unknown, status = 200) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify(body), { status })),
  );
}

const row = {
  id: "flag-1",
  orgId: "org-1",
  key: "checkout.new",
  type: "boolean",
  description: "New checkout",
  defaultValue: true,
  offValue: false,
  targeting: [],
  status: "active",
  schemaId: null,
  variantId: null,
  createdAt: "2026-11-29T12:00:00.000Z",
  updatedAt: "2026-11-29T12:00:00.000Z",
};

describe("listFlags parses the contract", () => {
  it("returns rows with the contract's status/type", async () => {
    respond({ data: { items: [row], nextCursor: "next-flags" } });

    await expect(listFlags()).resolves.toEqual({ items: [row], nextCursor: "next-flags" });
  });

  it("rejects a row missing status instead of rendering an empty cell", async () => {
    const { status: _status, ...withoutStatus } = row;
    respond({ data: { items: [withoutStatus], nextCursor: null } });

    await expect(listFlags()).rejects.toThrow(/did not match its contract.*status/);
  });

  it("encodes limit and cursor through the shared page URL builder", async () => {
    const fetchMock = vi.fn(
      async (..._args: unknown[]) =>
        new Response(JSON.stringify({ data: { items: [row], nextCursor: null } }), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await listFlags({ limit: 25, cursor: "pc1.k1.opaque" });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const url = String(fetchMock.mock.calls[0]?.[0]);
    expect(url).toContain("/api/flags?");
    expect(url).toContain("limit=25");
    expect(url).toContain("cursor=pc1.k1.opaque");
  });
});

describe("flag list filters and count", () => {
  it("normalizes and sends typed filters to the list endpoint", async () => {
    const fetchMock = vi.fn(
      async (..._args: unknown[]) =>
        new Response(JSON.stringify({ data: { items: [row], nextCursor: null } }), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await listFlags({ limit: 50 }, { q: "  checkout  ", status: "active", type: "boolean" });

    const url = String(fetchMock.mock.calls[0]?.[0]);
    expect(url).toContain("/api/flags?");
    expect(url).toContain("q=checkout");
    expect(url).toContain("status=active");
    expect(url).toContain("type=boolean");
  });

  it("parses the exact count for the same filters without page fields", async () => {
    const fetchMock = vi.fn(
      async (..._args: unknown[]) =>
        new Response(JSON.stringify({ data: { total: 1000 } }), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(countFlags({ q: " checkout ", status: "active", type: "boolean" })).resolves.toBe(
      1000,
    );
    const url = String(fetchMock.mock.calls[0]?.[0]);
    expect(url).toContain("/api/flags/count?");
    expect(url).toContain("q=checkout");
    expect(url).toContain("status=active");
    expect(url).toContain("type=boolean");
    expect(url).not.toContain("limit=");
    expect(url).not.toContain("cursor=");
  });
});

describe("flag detail data functions use the contract descriptors", () => {
  it("reads one flag by id", async () => {
    const fetchMock = vi.fn(
      async (..._args: unknown[]) => new Response(JSON.stringify({ data: row }), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(getFlag(row.id)).resolves.toEqual(row);
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe("/api/flags/flag-1");
    expect((fetchMock.mock.calls[0]?.[1] as RequestInit).method).toBeUndefined();
  });

  it("PUTs the complete intended flag update and parses the returned row", async () => {
    const updated = {
      ...row,
      description: "Promoted checkout",
      defaultValue: true,
      targeting: [
        { priority: 0, condition: { type: "audience", key: "recent_buyer" }, value: true },
        { priority: 1, condition: { type: "always" }, value: false },
      ],
      variantId: "00000000-0000-4000-8000-000000000001",
    };
    const fetchMock = vi.fn(
      async (..._args: unknown[]) =>
        new Response(JSON.stringify({ data: updated }), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const input = {
      description: "Promoted checkout",
      defaultValue: true,
      targeting: updated.targeting,
      variantId: updated.variantId,
    };
    await expect(updateFlag(row.id, input)).resolves.toEqual(updated);
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe("/api/flags/flag-1");
    expect(init.method).toBe("PUT");
    expect(JSON.parse(String(init.body))).toEqual(input);
  });

  it("DELETEs to archive and parses the archived flag", async () => {
    const archived = { ...row, status: "archived" };
    const fetchMock = vi.fn(
      async (..._args: unknown[]) =>
        new Response(JSON.stringify({ data: archived }), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(archiveFlag(row.id)).resolves.toEqual(archived);
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe("/api/flags/flag-1");
    expect((fetchMock.mock.calls[0]?.[1] as RequestInit).method).toBe("DELETE");
  });

  it("POSTs the write-free preview endpoint for one subject", async () => {
    const result = {
      flagKey: row.key,
      flagId: row.id,
      value: true,
      matchedRule: 0,
      reason: "targeting_rule_0",
    };
    const fetchMock = vi.fn(
      async (..._args: unknown[]) =>
        new Response(
          JSON.stringify({
            data: { evaluation: result, evaluatedRevision: 2, status: "active", wouldServe: true },
          }),
          { status: 200 },
        ),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      previewFlag(row.id, { subject: { kind: "account", key: "user-1" } }),
    ).resolves.toMatchObject({ evaluation: result, evaluatedRevision: 2, wouldServe: true });
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe("/api/flags/flag-1/preview");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({
      subject: { kind: "account", key: "user-1" },
    });
  });

  it("pages one flag's evaluation history through the shared cursor URL", async () => {
    const record = {
      id: "eval-1",
      flagId: row.id,
      orgId: row.orgId,
      subjectKind: "account",
      value: true,
      matchedRule: 0,
      reason: "targeting_rule_0",
      schemaId: null,
      variantId: null,
      flagRevision: 2,
      evaluatedAt: "2026-11-29T12:05:00.000Z",
    };
    const fetchMock = vi.fn(
      async (..._args: unknown[]) =>
        new Response(JSON.stringify({ data: { items: [record], nextCursor: "next-history" } }), {
          status: 200,
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      listFlagEvaluations(row.id, { limit: 10, cursor: "pc1.k1.opaque" }),
    ).resolves.toEqual({
      items: [record],
      nextCursor: "next-history",
    });
    const url = String(fetchMock.mock.calls[0]?.[0]);
    expect(url).toContain("/api/flags/flag-1/evaluations?");
    expect(url).toContain("limit=10");
    expect(url).toContain("cursor=pc1.k1.opaque");
  });
});
