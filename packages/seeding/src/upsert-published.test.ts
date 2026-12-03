import { describe, expect, it, vi } from "vitest";
import { type SeederApi, upsertPublished } from "./upsert-published";

/**
 * SEED-05: the procedure nine helpers hand-rolled. These cases are the four outcomes the copies disagreed about — create, update-then-publish, already published,
 * and the idempotent re-run.
 */
type Row = { id: string; status?: string; key?: string };

const apiWith = (rows: Row[], created: string) => {
  const calls: Array<[string, string, unknown]> = [];
  const api = vi.fn(async (method: string, path: string, body?: unknown) => {
    calls.push([method, path, body]);
    if (method === "GET") return { data: rows };
    if (method === "POST") return { data: { id: created } };
    return { data: {} };
  }) as unknown as SeederApi;
  return { api, calls };
};

const base = {
  listPath: "/api/documents/layout?segment=default",
  match: (row: Row) => row.key === "home",
  createPath: "/api/documents/layout",
  createBody: { templateName: "home" },
  publishPath: (id: string) => `/api/documents/layout/${id}/publish`,
  label: "home layout",
};

describe("upsertPublished", () => {
  it("creates and publishes when nothing matches", async () => {
    const { api, calls } = apiWith([], "new-1");

    const result = await upsertPublished(api, base);

    expect(result).toEqual({ id: "new-1", created: true, published: true });
    expect(calls.map(([method, path]) => `${method} ${path}`)).toEqual([
      "GET /api/documents/layout?segment=default",
      "POST /api/documents/layout",
      "PUT /api/documents/layout/new-1/publish",
    ]);
  });

  it("updates the matching row and publishes it when it is a draft", async () => {
    const { api, calls } = apiWith([{ id: "row-1", key: "home", status: "draft" }], "unused");

    const result = await upsertPublished(api, {
      ...base,
      updatePath: (id) => `/api/documents/layout/${id}`,
      updateBody: { spec: {} },
    });

    expect(result).toEqual({ id: "row-1", created: false, published: true });
    expect(calls.map(([method, path]) => `${method} ${path}`)).toEqual([
      "GET /api/documents/layout?segment=default",
      "PUT /api/documents/layout/row-1",
      "PUT /api/documents/layout/row-1/publish",
    ]);
  });

  it("leaves an already published row alone", async () => {
    const { api, calls } = apiWith([{ id: "row-1", key: "home", status: "published" }], "unused");

    const result = await upsertPublished(api, base);

    expect(result).toEqual({ id: "row-1", created: false, published: false });
    // One request: the list. No write, no publish — a re-run must not touch what is live.
    expect(calls).toHaveLength(1);
  });

  it("keeps an existing row when the caller asked to skip", async () => {
    const { api, calls } = apiWith([{ id: "row-1", key: "home", status: "draft" }], "unused");

    const result = await upsertPublished(api, {
      ...base,
      skipIfExists: true,
      updatePath: (id) => `/api/documents/layout/${id}`,
      updateBody: { spec: {} },
    });

    expect(result).toEqual({ id: "row-1", created: false, published: false });
    expect(calls).toHaveLength(1);
  });

  it("creates a row with no publish step without pretending it published", async () => {
    // A feature flag is live when written; the procedure must not invent a publish call for it.
    const { api, calls } = apiWith([], "flag-1");

    const result = await upsertPublished(api, {
      listPath: "/api/flags",
      match: (row: Row) => row.key === "show_summer_sale",
      createPath: "/api/flags",
      createBody: { key: "show_summer_sale", type: "boolean" },
      label: "show_summer_sale flag",
    });

    expect(result).toEqual({ id: "flag-1", created: true, published: false });
    expect(calls.map(([method, path]) => `${method} ${path}`)).toEqual([
      "GET /api/flags",
      "POST /api/flags",
    ]);
  });
});
