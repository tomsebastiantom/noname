import {
  NOTIFICATION_EMAIL_CONTENT_TYPE,
  welcomeNotificationTemplate,
} from "@noname/notification-defaults";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase, type Database } from "../../../drizzle";
import { createCursorCodec } from "../../../kernel/http/pagination";
import { createNotificationTemplatesEnsurerForDb } from "../../../routes/tenant-provisioning";
import { createPostgresDocumentStorage } from "../../documents/adapters/postgres";
import { createDocumentsService } from "../../documents/service";
import { loadPublishedNotificationEmail } from "../../notifications/email-template";

const TEST_CURSOR_CODEC = createCursorCodec({
  keys: [{ version: "test", secret: "nt".repeat(32) }],
});

/**
 * D-034 against a real Postgres + the real documents/notifications services:
 * - real `site_locale` settings write enables fr-CA;
 * - two concurrent ensurers are serialized by the real advisory lock and create exactly one live welcome;
 * - a preview clone with the same template key is not treated as a duplicate and does not shadow the live
 *   template for the real notifications loader;
 * - the rerun is a no-op and the content type exists.
 *
 * Skipped unless DATABASE_URL points at a migrated scratch/dev database. Run:
 *   DATABASE_URL=... pnpm vitest run packages/server/src/domains/tenant-registry/provisioning/notification-templates.integration.test.ts
 */
const databaseUrl = process.env.DATABASE_URL;

describe.skipIf(!databaseUrl)("notification template defaults against a real database", () => {
  let db: Database;
  let storage: ReturnType<typeof createPostgresDocumentStorage>;
  let docs: ReturnType<typeof createDocumentsService>;
  const orgIds: string[] = [];

  beforeAll(() => {
    db = createDatabase(databaseUrl as string);
    storage = createPostgresDocumentStorage(db);
    docs = createDocumentsService(storage, undefined, {
      // The test injects the same fixed-key codec shape the pagination tests use; production reads
      // PAGINATION_CURSOR_KEYS lazily. This keeps the DB test runnable with only DATABASE_URL.
      cursorCodec: TEST_CURSOR_CODEC,
    });
  });

  afterAll(async () => {
    for (const orgId of orgIds) {
      await db.execute(sql`delete from content_admin_entries where org_id = ${orgId}`);
      await db.execute(sql`delete from document_publications where org_id = ${orgId}`);
      await db.execute(sql`delete from document_versions where org_id = ${orgId}`);
      await db.execute(sql`delete from outbox_events where org_id = ${orgId}`);
      await db.execute(sql`delete from documents where org_id = ${orgId}`);
      await db.execute(sql`delete from document_types where org_id = ${orgId}`);
    }
    await db.$client.end({ timeout: 5 });
  });

  it("provisions one live welcome after real site_locale, ignores preview clones, and reruns as a no-op", async () => {
    const orgId = `org-notif-${runSuffix()}`;
    orgIds.push(orgId);
    await docs.siteLocales.initialize(orgId, { defaultLocale: "fr-CA" });

    // A preview clone is published by the preview changeset flow. Its template_key matches welcome, but it
    // is not the live tenant template and must not count as a duplicate nor shadow the live loader.
    await storage.createDocument({
      orgId,
      type: NOTIFICATION_EMAIL_CONTENT_TYPE,
      key: "preview-welcome-copy",
      environment: "preview",
      status: "published",
      data: { ...welcomeNotificationTemplate, subject: "Preview copy" },
    });

    const ensure = createNotificationTemplatesEnsurerForDb(db, {
      cursorCodec: TEST_CURSOR_CODEC,
    });

    const reports = await Promise.all([ensure(orgId), ensure(orgId)]);

    expect(reports.map((report) => report.welcome).sort()).toEqual(["created", "present"]);
    expect(reports.every((report) => report.missing.length === 0)).toBe(true);
    expect(reports.every((report) => report.conflicts.length === 0)).toBe(true);
    expect(await docs.contentTypes.get(orgId, NOTIFICATION_EMAIL_CONTENT_TYPE)).not.toBeNull();

    const liveWelcomes = async () =>
      (await docs.content.findByType(orgId, NOTIFICATION_EMAIL_CONTENT_TYPE)).filter(
        (row) =>
          row.environment === "live" &&
          String(row.data.template_key ?? "")
            .trim()
            .toLowerCase() === "welcome",
      );
    expect(await liveWelcomes()).toHaveLength(1);
    expect((await liveWelcomes())[0]?.status).toBe("published");

    // The real notifications loader resolves the live copy, not the preview clone and not a missing template.
    const loaded = await loadPublishedNotificationEmail(docs.content, orgId, "welcome", "fr-CA");
    expect(loaded).toMatchObject({ templateKey: "welcome", subject: "Welcome" });

    const again = await ensure(orgId);
    expect(again).toMatchObject({ welcome: "present", missing: [], conflicts: [] });
    expect(await liveWelcomes()).toHaveLength(1);
  });

  it("does not deadlock when the database pool has one connection", async () => {
    const orgId = `org-notif-pool1-${runSuffix()}`;
    orgIds.push(orgId);
    const poolOne = createDatabase(databaseUrl as string, 1);
    try {
      const storage = createPostgresDocumentStorage(poolOne);
      const poolDocs = createDocumentsService(storage, undefined, {
        cursorCodec: TEST_CURSOR_CODEC,
      });
      await poolDocs.siteLocales.initialize(orgId, { defaultLocale: "en-US" });

      const ensure = createNotificationTemplatesEnsurerForDb(poolOne, {
        cursorCodec: TEST_CURSOR_CODEC,
      });
      const report = await ensure(orgId);

      expect(report).toMatchObject({ contentType: "created", welcome: "created" });
      expect((await poolDocs.contentTypes.get(orgId, NOTIFICATION_EMAIL_CONTENT_TYPE))?.name).toBe(
        NOTIFICATION_EMAIL_CONTENT_TYPE,
      );
    } finally {
      await poolOne.$client.end({ timeout: 5 });
    }
  });

  function runSuffix(): string {
    return crypto.randomUUID().slice(0, 8);
  }
});
