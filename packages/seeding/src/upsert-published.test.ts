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
      listPage: true,
      match: (row: Row) => row.key === "show_summer_sale",
      createPath: "/api/flags",
      createBody: { key: "show_summer_sale", type: "boolean" },
      label: "show_summer_sale flag",
    });

    expect(result).toEqual({ id: "flag-1", created: true, published: false });
    expect(calls.map(([method, path]) => `${method} ${path}`)).toEqual([
      "GET /api/flags?limit=200",
      "POST /api/flags",
    ]);
  });

  it("performs the second write a created row needs before publishing", async () => {
    // The commerce layout's create path does not take contentRef; the row is not final until that second write lands.
    const { api, calls } = apiWith([], "layout-1");

    const result = await upsertPublished(api, {
      ...base,
      afterCreate: {
        path: (id) => `/api/documents/layout/${id}`,
        body: { spec: {}, contentRef: "product:1" },
      },
    });

    expect(result).toEqual({ id: "layout-1", created: true, published: true });
    expect(calls.map(([method, path]) => `${method} ${path}`)).toEqual([
      "GET /api/documents/layout?segment=default",
      "POST /api/documents/layout",
      "PUT /api/documents/layout/layout-1",
      "PUT /api/documents/layout/layout-1/publish",
    ]);
  });

  it("awaits an async body on the create path instead of sending the pending Promise", async () => {
    // The auth provider's payload uploads an icon first, so its builder is `async`. Handing the
    // pending Promise to `api()` stringified to `{}`, and the API answered "field 'name' is
    // required" — a create that could only ever work on a database where the row already existed.
    const { api, calls } = apiWith([], "new-1");

    await upsertPublished(api, {
      ...base,
      createBody: async () => {
        await Promise.resolve();
        return { name: "Google", provider_key: "google" };
      },
    });

    const create = calls.find(([method]) => method === "POST");
    expect(create?.[2]).toEqual({ name: "Google", provider_key: "google" });
  });

  it("awaits an async body on the update path", async () => {
    const { api, calls } = apiWith([{ id: "row-1", key: "home", status: "draft" }], "unused");

    await upsertPublished(api, {
      ...base,
      updatePath: (id) => `/api/documents/layout/${id}`,
      updateBody: async () => ({ spec: { async: true } }),
    });

    const update = calls.find(([method]) => method === "PUT");
    expect(update?.[2]).toEqual({ spec: { async: true } });
  });

  it("builds the payload from the matched row when the body is a function", async () => {
    // The auth provider reuses an attached icon: the body differs depending on whether a row already exists.
    const { api, calls } = apiWith([{ id: "row-1", key: "google", status: "draft" }], "unused");

    const built = vi.fn((existing: Row | undefined) => ({ reused: Boolean(existing) }));

    await upsertPublished(api, {
      ...base,
      // The matcher is what selects the row; `base` matches "home", this case matches the provider key.
      match: (row: Row) => row.key === "google",
      createBody: built,
      updatePath: (id) => `/api/documents/auth_provider/${id}`,
      updateBody: built,
    });

    expect(built).toHaveBeenCalledWith(expect.objectContaining({ id: "row-1" }));
    const update = calls.find(([method]) => method === "PUT");
    expect(update?.[2]).toEqual({ reused: true });
  });

  it("reads the standard cursor page when listPage is set", async () => {
    const api = vi.fn(async (method: string) =>
      method === "GET"
        ? {
            data: {
              items: [{ id: "row-1", key: "home", status: "published" }],
              nextCursor: null,
            },
          }
        : { data: {} },
    ) as unknown as SeederApi;

    const result = await upsertPublished(api, { ...base, listPage: true });

    expect(result).toEqual({ id: "row-1", created: false, published: false });
    expect(api).toHaveBeenCalledTimes(1);
  });

  it("follows listPage cursors until the matching row is found", async () => {
    const pages = [
      { items: [{ id: "row-1", key: "other", status: "published" }], nextCursor: "next-1" },
      { items: [{ id: "row-2", key: "home", status: "published" }], nextCursor: null },
    ];
    const api = vi.fn(async (method: string, path: string) => {
      if (method !== "GET") return { data: {} };
      const index = path.includes("cursor=next-1") ? 1 : 0;
      return { data: pages[index] };
    }) as unknown as SeederApi;

    const result = await upsertPublished(api, { ...base, listPage: true });

    expect(result).toEqual({ id: "row-2", created: false, published: false });
    expect(api).toHaveBeenCalledWith("GET", `${base.listPath}&limit=200`);
    expect(api).toHaveBeenCalledWith(
      "GET",
      `${base.listPath}&limit=200&cursor=next-1`,
    );
    expect(api).not.toHaveBeenCalledWith("POST", base.createPath, expect.anything());
  });
});
