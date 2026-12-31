/**
 * D-044 real-Postgres proof for `applyModelFetch`.
 *
 * The mocked unit test pins that the adapter issues one write statement; this file is the only
 * place the actual metadata-only UPDATE (`jsonb_to_recordset` keys, merge rules, retry) is
 * executed against Postgres. It never inserts rows and never flips availability. Skipped unless
 * `DATABASE_URL` points at a migrated database:
 *
 *   DATABASE_URL=postgres://... pnpm vitest run packages/server/src/domains/llm/adapters/postgres-apply.integration.test.ts
 */
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase, type Database } from "../../../drizzle";
import type { LlmProviderRecord } from "../entity";
import { llmProviders } from "../schema";
import { createPostgresLlmStorage } from "./postgres";

const databaseUrl = process.env.DATABASE_URL;

describe.skipIf(!databaseUrl)("LLM Postgres applyModelFetch (D-044 real DB)", () => {
  let db: Database;
  let storage: ReturnType<typeof createPostgresLlmStorage>;
  const PROVIDER_ID = randomUUID();
  const OTHER_PROVIDER_ID = randomUUID();
  const OTHER_PROVIDER_NAME = `apply-other-${randomUUID()}`;
  const T0 = new Date("2026-12-23T10:00:00.000Z");
  const T1 = new Date("2026-12-23T11:00:00.000Z");
  const T2 = new Date("2026-12-23T12:00:00.000Z");

  function providerRecord(id: string, name: string): LlmProviderRecord {
    return {
      id,
      scope: "platform",
      orgId: null,
      name,
      kind: "openai_compatible",
      baseUrl: "https://api.openai.com/v1",
      status: "active",
      capabilities: {},
      createdBy: "integration",
      createdAt: T0,
      updatedAt: T0,
    };
  }

  async function seedModel(
    providerId: string,
    modelId: string,
    source: "fetched" | "manual",
    metadata: Record<string, unknown> = {},
  ): Promise<void> {
    await storage.upsertModel({
      providerId,
      modelId,
      displayName: `seed-${modelId}`,
      source,
      available: true,
      lastSeenAt: T0,
      metadata,
      at: T0,
    });
  }

  beforeAll(async () => {
    db = createDatabase(databaseUrl as string);
    storage = createPostgresLlmStorage(db);
    await storage.insertProvider(providerRecord(PROVIDER_ID, `apply-main-${randomUUID()}`));
    await storage.insertProvider(providerRecord(OTHER_PROVIDER_ID, OTHER_PROVIDER_NAME));
    await seedModel(PROVIDER_ID, "gpt-a", "fetched", { fromSeed: true, keep: 1 });
    await seedModel(PROVIDER_ID, "gpt-gone", "fetched", { fromSeed: true });
    await seedModel(PROVIDER_ID, "gpt-manual", "manual", { manual: true });
    await seedModel(OTHER_PROVIDER_ID, "other-model", "fetched", { other: true });
  });

  afterAll(async () => {
    await db.delete(llmProviders).where(eq(llmProviders.id, PROVIDER_ID));
    await db.delete(llmProviders).where(eq(llmProviders.id, OTHER_PROVIDER_ID));
    await db.$client.end({ timeout: 5 });
  });

  it("updates metadata of existing fetched rows only: never inserts, never marks unavailable, leaves manual rows", async () => {
    const applied = await storage.applyModelFetch(
      PROVIDER_ID,
      [
        { modelId: "gpt-a", displayName: "GPT A refreshed", metadata: { keep: 2, added: true } },
        { modelId: "gpt-new", displayName: "GPT New", metadata: { fresh: true } },
      ],
      T1,
    );
    const byId = new Map(applied.models.map((entry) => [entry.modelId, entry]));
    expect(byId.get("gpt-a")).toMatchObject({
      displayName: "GPT A refreshed",
      source: "fetched",
      available: true,
      metadata: { fromSeed: true, keep: 2, added: true },
      lastSeenAt: T1,
      updatedAt: T1,
    });
    // A vanished model is not marked unavailable; a new listing model is not inserted.
    expect(byId.get("gpt-gone")).toMatchObject({
      source: "fetched",
      available: true,
      lastSeenAt: T0,
    });
    expect(byId.has("gpt-new")).toBe(false);
    // Manual rows are never touched (metadata, display name, lastSeen stay).
    expect(byId.get("gpt-manual")).toMatchObject({
      source: "manual",
      available: true,
      displayName: "seed-gpt-manual",
      metadata: { manual: true },
      lastSeenAt: T0,
    });
    // Another provider's rows are untouched.
    const other = await storage.listModels({ providerId: OTHER_PROVIDER_ID });
    expect(other).toHaveLength(1);
    expect(other[0]).toMatchObject({ modelId: "other-model", available: true });
  });

  it("retrying the same listing converges with no metadata drift", async () => {
    const retried = await storage.applyModelFetch(
      PROVIDER_ID,
      [
        { modelId: "gpt-a", displayName: "GPT A refreshed", metadata: { keep: 2, added: true } },
        { modelId: "gpt-new", displayName: "GPT New", metadata: { fresh: true } },
      ],
      T2,
    );
    const byId = new Map(retried.models.map((entry) => [entry.modelId, entry]));
    expect(byId.get("gpt-a")).toMatchObject({
      available: true,
      lastSeenAt: T2,
      metadata: { fromSeed: true, keep: 2, added: true },
    });
    expect(byId.get("gpt-gone")).toMatchObject({ available: true, lastSeenAt: T0 });
    expect(byId.get("gpt-manual")).toMatchObject({
      source: "manual",
      available: true,
      lastSeenAt: T0,
    });
    expect(byId.has("gpt-new")).toBe(false);
  });

  it("D-039 imports fetched rows without re-enabling disabled rows or touching manual rows", async () => {
    await seedModel(PROVIDER_ID, "gpt-new", "fetched", { fresh: true });
    await storage.setModelAvailable(PROVIDER_ID, "gpt-new", false, T2);
    const imported = await storage.importFetchedModels(
      PROVIDER_ID,
      [
        { modelId: "gpt-a", displayName: "GPT A imported", metadata: { imported: true } },
        { modelId: "gpt-new" },
        { modelId: "gpt-manual", displayName: "Must not rename" },
        { modelId: "gpt-imported", displayName: "Imported" },
      ],
      T2,
    );
    const byId = new Map(imported.map((entry) => [entry.modelId, entry]));
    expect(byId.get("gpt-imported")).toMatchObject({
      source: "fetched",
      available: true,
      displayName: "Imported",
      lastSeenAt: T2,
    });
    expect(byId.get("gpt-a")).toMatchObject({
      source: "fetched",
      available: true,
      displayName: "GPT A imported",
      metadata: { fromSeed: true, keep: 2, added: true, imported: true },
      lastSeenAt: T2,
    });
    // An admin-disabled fetched row is never re-enabled by an import.
    expect(byId.get("gpt-new")).toMatchObject({
      source: "fetched",
      available: false,
      lastSeenAt: T2,
    });
    // Manual rows keep source, display name, metadata and availability.
    expect(byId.get("gpt-manual")).toMatchObject({
      source: "manual",
      available: true,
      displayName: "seed-gpt-manual",
      metadata: { manual: true },
    });
  });
});
