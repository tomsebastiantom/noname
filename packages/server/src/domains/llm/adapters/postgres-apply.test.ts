import { describe, expect, it, vi } from "vitest";
import { createPostgresLlmStorage } from "./postgres";

/**
 * D-044: applyModelFetch is ONE data-modifying statement (CTE upsert + stale mark), so a failure
 * cannot leave a partly applied catalogue and no transaction wrapper eats the adapter budget.
 */
describe("LLM Postgres applyModelFetch (D-044)", () => {
  const NOW = new Date("2026-12-23T12:00:00.000Z");
  const row = {
    id: "m1",
    providerId: "prov-1",
    modelId: "gpt-a",
    displayName: null,
    source: "fetched",
    available: true,
    lastSeenAt: NOW,
    metadata: {},
    createdAt: NOW,
    updatedAt: NOW,
  };

  function fakeDb(rows: unknown[] = [row]) {
    const execute = vi.fn();
    const orderBy = vi.fn(async () => rows);
    const where = vi.fn(() => ({ orderBy }));
    const from = vi.fn(() => ({ where }));
    const select = vi.fn(() => ({ from }));
    return { db: { execute, select } as never, execute, select, from, where, orderBy };
  }

  it("issues one write statement; an injected failure leaves no partial rows and no read", async () => {
    const fake = fakeDb();
    fake.execute.mockRejectedValueOnce(new Error("injected apply failure"));
    const storage = createPostgresLlmStorage(fake.db);

    await expect(
      storage.applyModelFetch("prov-1", [{ modelId: "gpt-a" }, { modelId: "gpt-b" }], NOW),
    ).rejects.toThrow("injected apply failure");
    // The whole write is one statement: there is no per-row upsert loop that could have committed
    // a subset before the failure, and no read reports a partial result.
    expect(fake.execute).toHaveBeenCalledTimes(1);
    expect(fake.select).not.toHaveBeenCalled();
  });

  it("retries converge: one upsert+stale statement returns counts and the post-commit rows", async () => {
    const fake = fakeDb([row, { ...row, id: "m2", modelId: "gpt-b" }]);
    fake.execute.mockResolvedValueOnce([{ marked_unavailable: 3, upserted: 2 }]);
    const storage = createPostgresLlmStorage(fake.db);
    const applied = await storage.applyModelFetch(
      "prov-1",
      [{ modelId: "gpt-a" }, { modelId: "gpt-b" }],
      NOW,
    );
    expect(fake.execute).toHaveBeenCalledTimes(1);
    expect(fake.select).toHaveBeenCalledTimes(1);
    expect(applied.markedUnavailable).toBe(3);
    expect(applied.models.map((entry) => entry.modelId)).toEqual(["gpt-a", "gpt-b"]);
  });
});

/**
 * D-039: importFetchedModels is ONE data-modifying statement (batch upsert of fetched rows), so a
 * failed import cannot leave a subset committed and the conflict rule can never touch manual rows.
 */
describe("LLM Postgres importFetchedModels (D-039)", () => {
  const NOW = new Date("2026-12-26T12:00:00.000Z");
  const row = {
    id: "m1",
    providerId: "prov-1",
    modelId: "gpt-a",
    displayName: "GPT A",
    source: "fetched",
    available: true,
    lastSeenAt: NOW,
    metadata: {},
    createdAt: NOW,
    updatedAt: NOW,
  };

  function fakeDb(rows: unknown[] = [row]) {
    const execute = vi.fn();
    const orderBy = vi.fn(async () => rows);
    const where = vi.fn(() => ({ orderBy }));
    const from = vi.fn(() => ({ where }));
    const select = vi.fn(() => ({ from }));
    return { db: { execute, select } as never, execute, select, from, where, orderBy };
  }

  it("issues one write statement; an injected failure leaves no partial rows and no read", async () => {
    const fake = fakeDb();
    fake.execute.mockRejectedValueOnce(new Error("injected import failure"));
    const storage = createPostgresLlmStorage(fake.db);

    await expect(
      storage.importFetchedModels("prov-1", [{ modelId: "gpt-a" }, { modelId: "gpt-b" }], NOW),
    ).rejects.toThrow("injected import failure");
    expect(fake.execute).toHaveBeenCalledTimes(1);
    expect(fake.select).not.toHaveBeenCalled();
  });

  it("retries converge: one batch statement returns the post-commit provider rows", async () => {
    const fake = fakeDb([row, { ...row, id: "m2", modelId: "gpt-b" }]);
    fake.execute.mockResolvedValueOnce([{ upserted: 2 }]);
    const storage = createPostgresLlmStorage(fake.db);
    const models = await storage.importFetchedModels(
      "prov-1",
      [{ modelId: "gpt-a", displayName: "GPT A" }, { modelId: "gpt-b" }],
      NOW,
    );
    expect(fake.execute).toHaveBeenCalledTimes(1);
    expect(fake.select).toHaveBeenCalledTimes(1);
    expect(models.map((entry) => entry.modelId)).toEqual(["gpt-a", "gpt-b"]);
  });
});
