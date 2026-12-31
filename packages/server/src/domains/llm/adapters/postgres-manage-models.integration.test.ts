/**
 * Real-Postgres proof for `manageModels` (Manage models): one transaction that inserts the selected
 * new rows and flips availability of existing rows, never deletes, never touches unselected rows'
 * availability, and is idempotent on retry. Skipped unless `DATABASE_URL` points at a migrated DB.
 */
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase, type Database } from "../../../drizzle";
import type { LlmProviderRecord } from "../entity";
import { llmProviders } from "../schema";
import { createPostgresLlmStorage } from "./postgres";

const databaseUrl = process.env.DATABASE_URL;

describe.skipIf(!databaseUrl)("LLM Postgres manageModels (real DB)", () => {
  let db: Database;
  let storage: ReturnType<typeof createPostgresLlmStorage>;
  const PROVIDER_ID = randomUUID();
  const T0 = new Date("2026-12-20T10:00:00.000Z");
  const T1 = new Date("2026-12-23T10:00:00.000Z");
  const T2 = new Date("2026-12-23T11:00:00.000Z");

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
    modelId: string,
    source: "fetched" | "manual",
    available: boolean,
  ): Promise<void> {
    await storage.upsertModel({
      providerId: PROVIDER_ID,
      modelId,
      displayName: `seed-${modelId}`,
      source,
      available,
      lastSeenAt: T0,
      metadata: {},
      at: T0,
    });
  }

  beforeAll(async () => {
    db = createDatabase(databaseUrl as string);
    storage = createPostgresLlmStorage(db);
    await storage.insertProvider(providerRecord(PROVIDER_ID, `manage-main-${randomUUID()}`));
    await seedModel("gpt-a", "fetched", true);
    await seedModel("gpt-b", "fetched", true);
    await seedModel("gpt-off", "fetched", false);
    await seedModel("gpt-manual", "manual", true);
  });

  afterAll(async () => {
    await db.delete(llmProviders).where(eq(llmProviders.id, PROVIDER_ID));
    await db.$client.end({ timeout: 5 });
  });

  it("inserts selected new rows, enables and disables existing rows, never deletes", async () => {
    const rows = await storage.manageModels(
      PROVIDER_ID,
      {
        insert: [
          { modelId: "gpt-new", displayName: "New", source: "fetched", available: true },
          { modelId: "gpt-manual-2", displayName: "Manual 2", source: "manual", available: true },
        ],
        setAvailability: [
          { modelId: "gpt-a", available: false },
          { modelId: "gpt-b", available: true },
          { modelId: "gpt-off", available: true },
          { modelId: "gpt-manual", available: false },
        ],
      },
      T1,
    );
    const byId = new Map(rows.map((row) => [row.modelId, row]));
    expect(byId.get("gpt-a")).toMatchObject({ available: false, source: "fetched" });
    expect(byId.get("gpt-b")).toMatchObject({ available: true, source: "fetched" });
    expect(byId.get("gpt-off")).toMatchObject({ available: true, source: "fetched" });
    expect(byId.get("gpt-manual")).toMatchObject({
      available: false,
      source: "manual",
      displayName: "seed-gpt-manual",
    });
    expect(byId.get("gpt-new")).toMatchObject({
      available: true,
      source: "fetched",
      displayName: "New",
      lastSeenAt: T1,
    });
    expect(byId.get("gpt-manual-2")).toMatchObject({
      available: true,
      source: "manual",
      displayName: "Manual 2",
      lastSeenAt: null,
    });
    expect(rows).toHaveLength(6);
  });

  it("is idempotent on retry and disables without deleting", async () => {
    const retried = await storage.manageModels(
      PROVIDER_ID,
      {
        insert: [
          { modelId: "gpt-new", displayName: "New", source: "fetched", available: true },
          { modelId: "gpt-manual-2", displayName: "Manual 2", source: "manual", available: true },
        ],
        setAvailability: [{ modelId: "gpt-new", available: false }],
      },
      T2,
    );
    expect(retried).toHaveLength(6);
    const byId = new Map(retried.map((row) => [row.modelId, row]));
    expect(byId.get("gpt-new")).toMatchObject({ available: false, source: "fetched" });
    expect(byId.get("gpt-manual-2")).toMatchObject({ available: true, source: "manual" });
    expect(byId.has("gpt-a")).toBe(true);
  });
});
