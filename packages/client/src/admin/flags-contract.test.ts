import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { listFlags } from "./flags";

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
  targeting: [],
  status: "active",
  schemaId: null,
  variantId: null,
  createdAt: "2026-11-29T12:00:00.000Z",
  updatedAt: "2026-11-29T12:00:00.000Z",
};

describe("listFlags parses the contract", () => {
  it("returns rows with the contract's status/type", async () => {
    respond({ data: [row] });

    await expect(listFlags()).resolves.toEqual([row]);
  });

  it("rejects a row missing status instead of rendering an empty cell", async () => {
    const { status: _status, ...withoutStatus } = row;
    respond({ data: [withoutStatus] });

    await expect(listFlags()).rejects.toThrow(/did not match its contract.*status/);
  });
});
