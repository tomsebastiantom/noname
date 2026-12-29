/**
 * Document lifecycle against a real Postgres. The max(timestamp) aggregate is returned as text by
 * the driver; comparing it as a Date threw a 500 on every published-content editor.
 *
 * Run with DATABASE_URL set:
 *   bun --no-env-file test packages/server/src/domains/documents/adapters/document-lifecycle.integration.test.ts
 */
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase, type Database } from "../../../drizzle";
import { documentOps, documents } from "../schema";
import { createPostgresDocumentStorage } from "./postgres";

const databaseUrl = process.env.DATABASE_URL;
const ORG = `e2e-lifecycle-${randomUUID()}`;

describe.skipIf(!databaseUrl)("document lifecycle against a real database", () => {
  let db: Database;
  let storage: ReturnType<typeof createPostgresDocumentStorage>;
  let documentId: string;

  beforeAll(async () => {
    db = createDatabase(databaseUrl as string);
    storage = createPostgresDocumentStorage(db);
    const [row] = await db
      .insert(documents)
      .values({
        orgId: ORG,
        type: "product",
        key: randomUUID(),
        status: "draft",
        data: {},
      })
      .returning({ id: documents.id });
    documentId = row!.id;
    await db.insert(documentOps).values({
      orgId: ORG,
      documentId,
      serverVersion: 1,
      operation: "publish",
      actorType: "human",
      actorId: "user-1",
    });
  });

  afterAll(async () => {
    await db.delete(documentOps).where(eq(documentOps.orgId, ORG));
    await db.delete(documents).where(eq(documents.orgId, ORG));
  });

  it("reads a publish timestamp and computes staleness without a string/Date crash", async () => {
    const lifecycle = await storage.getDocumentLifecycle(ORG, documentId, new Date());

    expect(lifecycle).not.toBeNull();
    expect(lifecycle?.owner).toBeNull();
    expect(lifecycle?.usage.count).toBe(1);
    expect(lifecycle?.usage.lastUsedAt).toBeInstanceOf(Date);
    expect(lifecycle?.stale.reasons).toContain("owner_missing");
  });
});
