import fs from "node:fs";
import path from "node:path";
import {
  NOTIFICATION_EMAIL_CONTENT_TYPE,
  notificationEmailContentType,
  welcomeNotificationTemplate,
} from "@noname/notification-defaults";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase, type Database } from "../../../drizzle";
import {
  isNotificationTemplateKeyConflict,
  NOTIFICATION_EMAIL_TEMPLATE_KEY_INDEX,
  NOTIFICATION_TEMPLATE_KEY_CONFLICT_REASON,
  normalizeNotificationTemplateKey,
} from "../../../kernel/documents/notification-template-key";
import { ConflictError } from "../../../kernel/errors/domain-error";
import {
  isPostgresUniqueViolation,
  uniqueViolationConstraint,
} from "../../../kernel/errors/postgres-errors";
import { createCursorCodec } from "../../../kernel/http/pagination";
import {
  createNotificationTemplatesEnsurer,
  NOTIFICATION_TEMPLATES_LOCK_NAMESPACE,
} from "../../tenant-registry/provisioning/notification-templates";
import { documents } from "../schema";
import { createDocumentsService } from "../service";
import { createPostgresDocumentStorage } from "./postgres";

const TEST_CURSOR_CODEC = createCursorCodec({
  keys: [{ version: "test", secret: "nt".repeat(32) }],
});

/**
 * L109 against a real Postgres + the real documents service:
 * - the partial unique index rejects duplicate live non-archived template keys (raw 23505), while
 *   archived rows, preview copies, other document types, other orgs and empty keys are allowed;
 * - tenant content create/publish maps that 23505 to the typed 409 conflict;
 * - the provisioning ensurer losing its insert to a writer outside its advisory lock re-lists once
 *   and returns present/published/conflict without duplicating or throwing;
 * - the 0033 journaled backfill archives deterministic losers, preserves content, keeps the winner
 *   and is idempotent if run again.
 *
 * Skipped unless DATABASE_URL points at a migrated scratch/dev database. Run:
 *   DATABASE_URL=... pnpm vitest run packages/server/src/domains/documents/adapters/notification-template-key.integration.test.ts
 */
const databaseUrl = process.env.DATABASE_URL;

describe.skipIf(!databaseUrl)(
  "notification template key uniqueness against a real database",
  () => {
    let db: Database;
    let storage: ReturnType<typeof createPostgresDocumentStorage>;
    let docs: ReturnType<typeof createDocumentsService>;
    const orgIds: string[] = [];

    beforeAll(() => {
      db = createDatabase(databaseUrl as string);
      storage = createPostgresDocumentStorage(db);
      docs = createDocumentsService(storage, undefined, { cursorCodec: TEST_CURSOR_CODEC });
    });

    afterAll(async () => {
      for (const orgId of orgIds) {
        await db.execute(sql`delete from content_admin_entries where org_id = ${orgId}`);
        await db.execute(sql`delete from document_publications where org_id = ${orgId}`);
        await db.execute(sql`delete from document_versions where org_id = ${orgId}`);
        await db.execute(sql`delete from outbox_events where org_id = ${orgId}`);
        await db.execute(sql`delete from documents where org_id = ${orgId}`);
        await db.execute(sql`delete from content_snapshots where org_id = ${orgId}`);
        await db.execute(sql`delete from document_types where org_id = ${orgId}`);
      }
      await db.$client.end({ timeout: 5 });
    });

    function runSuffix(): string {
      return crypto.randomUUID().slice(0, 8);
    }

    function newOrg(label: string): string {
      const orgId = `org-l109-${label}-${runSuffix()}`;
      orgIds.push(orgId);
      return orgId;
    }

    async function insertNotificationRow(input: {
      orgId: string;
      data: Record<string, unknown>;
      status?: "draft" | "published" | "archived";
      environment?: "live" | "preview";
      type?: string;
      key?: string;
      revision?: number;
      snapshotId?: string;
    }): Promise<string> {
      const [row] = await db
        .insert(documents)
        .values({
          orgId: input.orgId,
          type: input.type ?? NOTIFICATION_EMAIL_CONTENT_TYPE,
          key: input.key ?? `row-${crypto.randomUUID()}`,
          environment: input.environment ?? "live",
          status: input.status ?? "draft",
          revision: input.revision ?? 1,
          data: input.data,
          snapshotId: input.snapshotId ?? null,
        })
        .returning({ id: documents.id });
      if (!row) throw new Error("insertNotificationRow returned no row");
      return row.id;
    }

    async function expectTemplateKeyUniqueViolation(run: () => Promise<unknown>): Promise<void> {
      let error: unknown;
      try {
        await run();
      } catch (cause) {
        error = cause;
      }
      expect(isPostgresUniqueViolation(error)).toBe(true);
      expect(uniqueViolationConstraint(error)).toBe(NOTIFICATION_EMAIL_TEMPLATE_KEY_INDEX);
    }

    it("enforces one live non-archived row per normalised key and allows archived/preview/other/empty rows", async () => {
      const orgA = newOrg("unique-a");
      const orgB = newOrg("unique-b");

      // draft/draft on the same normalised key (trim + lower) is rejected by the database itself.
      await insertNotificationRow({
        orgId: orgA,
        data: { template_key: "Welcome" },
        status: "draft",
      });
      await expectTemplateKeyUniqueViolation(() =>
        insertNotificationRow({
          orgId: orgA,
          data: { template_key: " welcome " },
          status: "draft",
        }),
      );
      // Legacy tab/Unicode whitespace variants are the same canonical key (JS-trim parity).
      await expectTemplateKeyUniqueViolation(() =>
        insertNotificationRow({
          orgId: orgA,
          data: { template_key: "\twelcome\u00a0" },
          status: "draft",
        }),
      );

      // published/published too: the index is not limited to drafts.
      await insertNotificationRow({
        orgId: orgB,
        data: { template_key: "welcome-published" },
        status: "published",
      });
      await expectTemplateKeyUniqueViolation(() =>
        insertNotificationRow({
          orgId: orgB,
          data: { template_key: "WELCOME-PUBLISHED" },
          status: "published",
        }),
      );

      // Archived rows are outside the index: a live row and several archived duplicates may coexist.
      await insertNotificationRow({
        orgId: orgA,
        data: { template_key: "archived-allowed" },
        status: "published",
      });
      await insertNotificationRow({
        orgId: orgA,
        data: { template_key: "archived-allowed" },
        status: "archived",
      });
      await insertNotificationRow({
        orgId: orgA,
        data: { template_key: " ARCHIVED-ALLOWED " },
        status: "archived",
      });

      // Preview copies are outside the index and cannot shadow or collide with the live template.
      await insertNotificationRow({
        orgId: orgA,
        data: { template_key: "preview-allowed" },
        status: "published",
        environment: "preview",
      });
      await insertNotificationRow({
        orgId: orgA,
        data: { template_key: "preview-allowed" },
        status: "published",
        environment: "preview",
      });
      await insertNotificationRow({
        orgId: orgA,
        data: { template_key: "preview-allowed" },
        status: "published",
      });

      // Other document types and other tenants are outside the index.
      await insertNotificationRow({
        orgId: orgA,
        type: "page",
        data: { template_key: "welcome" },
        status: "published",
      });
      await insertNotificationRow({
        orgId: orgA,
        type: "page",
        data: { template_key: "welcome" },
        status: "published",
      });
      await insertNotificationRow({
        orgId: orgB,
        data: { template_key: "welcome" },
        status: "published",
      });

      // Empty/missing/whitespace-only keys are not templates and stay unconstrained.
      await insertNotificationRow({ orgId: orgA, data: { template_key: "" }, status: "draft" });
      await insertNotificationRow({ orgId: orgA, data: { template_key: "   " }, status: "draft" });
      await insertNotificationRow({ orgId: orgA, data: { template_key: "\t" }, status: "draft" });
      await insertNotificationRow({
        orgId: orgA,
        data: { template_key: "\u00a0\u3000" },
        status: "draft",
      });
      await insertNotificationRow({ orgId: orgA, data: {}, status: "draft" });
    });

    it("maps tenant content create and publish template-key duplicates to the typed 409", async () => {
      const orgId = newOrg("typed-409");
      await docs.siteLocales.initialize(orgId, { defaultLocale: "en-US" });
      await docs.contentTypes.create(
        orgId,
        NOTIFICATION_EMAIL_CONTENT_TYPE,
        notificationEmailContentType,
      );

      const first = await docs.content.create(orgId, NOTIFICATION_EMAIL_CONTENT_TYPE, {
        ...welcomeNotificationTemplate,
      });
      expect(first.status).toBe("draft");

      let createError: unknown;
      try {
        await docs.content.create(orgId, NOTIFICATION_EMAIL_CONTENT_TYPE, {
          ...welcomeNotificationTemplate,
          template_key: " Welcome ",
        });
      } catch (cause) {
        createError = cause;
      }
      expect(createError).toBeInstanceOf(ConflictError);
      expect(createError).toMatchObject({
        code: "CONFLICT",
        httpStatus: 409,
        details: {
          reason: NOTIFICATION_TEMPLATE_KEY_CONFLICT_REASON,
          orgId,
          type: NOTIFICATION_EMAIL_CONTENT_TYPE,
        },
      });

      // Publishing an archived row re-enters the unique index. Seed an archived duplicate while the
      // live draft owns the key, then publish the archived row: the update must fail as a typed 409
      // and leave the row archived (transaction rolled back), never as a raw driver error.
      const archivedId = await insertNotificationRow({
        orgId,
        data: { ...welcomeNotificationTemplate },
        status: "archived",
        revision: 1,
      });
      let publishError: unknown;
      try {
        await docs.content.publish(orgId, NOTIFICATION_EMAIL_CONTENT_TYPE, archivedId, {
          all: true,
          expectedRevision: 1,
        });
      } catch (cause) {
        publishError = cause;
      }
      expect(publishError).toBeInstanceOf(ConflictError);
      expect(isNotificationTemplateKeyConflict(publishError)).toBe(true);
      expect(publishError).toMatchObject({
        code: "CONFLICT",
        httpStatus: 409,
        details: {
          reason: NOTIFICATION_TEMPLATE_KEY_CONFLICT_REASON,
          orgId,
          documentId: archivedId,
        },
      });
      expect((await docs.content.findById(orgId, archivedId))?.status).toBe("archived");
    });

    it("maps tenant content update and preview promotion template-key duplicates to the typed 409", async () => {
      const orgId = newOrg("typed-409-writers");
      await docs.siteLocales.initialize(orgId, { defaultLocale: "en-US" });
      await docs.contentTypes.create(
        orgId,
        NOTIFICATION_EMAIL_CONTENT_TYPE,
        notificationEmailContentType,
      );

      const welcome = await docs.content.create(orgId, NOTIFICATION_EMAIL_CONTENT_TYPE, {
        ...welcomeNotificationTemplate,
      });
      const other = await docs.content.create(orgId, NOTIFICATION_EMAIL_CONTENT_TYPE, {
        ...welcomeNotificationTemplate,
        template_key: "second-template",
        subject: "Second",
      });
      expect(welcome.status).toBe("draft");
      expect(other.data.template_key).toBe("second-template");

      // updateDocument: moving the second entry's template_key onto the live key is a typed 409
      // and leaves the existing draft data untouched (the transaction rolled back).
      let updateError: unknown;
      try {
        await docs.content.updateById(orgId, NOTIFICATION_EMAIL_CONTENT_TYPE, other.id, {
          ...welcomeNotificationTemplate,
          template_key: "welcome",
        });
      } catch (cause) {
        updateError = cause;
      }
      expect(updateError).toBeInstanceOf(ConflictError);
      expect(isNotificationTemplateKeyConflict(updateError)).toBe(true);
      expect(updateError).toMatchObject({
        code: "CONFLICT",
        httpStatus: 409,
        details: {
          reason: NOTIFICATION_TEMPLATE_KEY_CONFLICT_REASON,
          orgId,
          documentId: other.id,
          operation: "update",
        },
      });
      expect((await docs.content.findById(orgId, other.id))?.data.template_key).toBe(
        "second-template",
      );

      // promoteSnapshot: promoting a preview copy whose template_key collides with a live entry
      // inserts a new live row and hits the same index. It must be a typed 409 with the snapshot
      // context, and the snapshot/preview row must remain untouched.
      const snapshot = await storage.createSnapshot(orgId, "L109 promotion", "user-1");
      const previewId = await insertNotificationRow({
        orgId,
        data: {
          ...welcomeNotificationTemplate,
          template_key: " Welcome ",
          subject: "Preview welcome",
        },
        status: "published",
        environment: "preview",
        snapshotId: snapshot.id,
      });
      let promoteError: unknown;
      try {
        await storage.promoteSnapshot(orgId, snapshot.id);
      } catch (cause) {
        promoteError = cause;
      }
      expect(promoteError).toBeInstanceOf(ConflictError);
      expect(isNotificationTemplateKeyConflict(promoteError)).toBe(true);
      expect(promoteError).toMatchObject({
        code: "CONFLICT",
        httpStatus: 409,
        details: {
          reason: NOTIFICATION_TEMPLATE_KEY_CONFLICT_REASON,
          orgId,
          snapshotId: snapshot.id,
          operation: "promote",
        },
      });
      expect((await storage.getSnapshot(orgId, snapshot.id))?.state).toBe("open");
      expect((await storage.findDocumentById(orgId, previewId))?.environment).toBe("preview");
      const liveWelcomes = (
        await docs.content.findByType(orgId, NOTIFICATION_EMAIL_CONTENT_TYPE)
      ).filter(
        (row) =>
          row.environment === "live" &&
          normalizeNotificationTemplateKey(row.data.template_key) === "welcome",
      );
      expect(liveWelcomes).toHaveLength(1);
    });

    it("re-lists once when a concurrent tenant write wins the welcome key and publishes its draft", async () => {
      const orgId = newOrg("race");
      await docs.siteLocales.initialize(orgId, { defaultLocale: "en-US" });
      await docs.contentTypes.create(
        orgId,
        NOTIFICATION_EMAIL_CONTENT_TYPE,
        notificationEmailContentType,
      );

      let raced = false;
      // Same lock transaction as createNotificationTemplatesEnsurerForDb, but wrap content.create so a
      // tenant editor (a separate connection that does not take the provisioning lock) commits the
      // key between the ensurer's list and its insert.
      const ensure = createNotificationTemplatesEnsurer((lockedOrgId, work) =>
        db.transaction(async (tx) => {
          await tx.execute(
            sql`select pg_advisory_xact_lock(hashtext(${NOTIFICATION_TEMPLATES_LOCK_NAMESPACE}), hashtext(${lockedOrgId}))`,
          );
          const lockedStorage = createPostgresDocumentStorage(tx as unknown as Database);
          const locked = createDocumentsService(lockedStorage, undefined, {
            cursorCodec: TEST_CURSOR_CODEC,
          });
          return work({
            contentTypes: locked.contentTypes,
            content: {
              listEntriesPage: locked.content.listEntriesPage,
              publish: locked.content.publish,
              async create(o, t, d) {
                if (!raced) {
                  raced = true;
                  await docs.content.create(o, t, {
                    ...welcomeNotificationTemplate,
                    subject: "Tenant draft wins",
                  });
                }
                return locked.content.create(o, t, d);
              },
            },
          });
        }),
      );

      const report = await ensure(orgId);

      expect(raced).toBe(true);
      expect(report).toMatchObject({
        contentType: "present",
        welcome: "published",
        missing: [],
        conflicts: [],
      });
      const liveWelcomes = (
        await docs.content.findByType(orgId, NOTIFICATION_EMAIL_CONTENT_TYPE)
      ).filter(
        (row) =>
          row.environment === "live" &&
          normalizeNotificationTemplateKey(row.data.template_key) === "welcome",
      );
      expect(liveWelcomes).toHaveLength(1);
      expect(liveWelcomes[0]).toMatchObject({
        status: "published",
        data: { subject: "Tenant draft wins" },
      });
    });

    it("archives duplicate live template rows deterministically and stays idempotent when rerun", async () => {
      const migrationSql = fs.readFileSync(
        path.join(
          process.cwd(),
          "packages/server/drizzle/0033_notification_template_live_key_unique.sql",
        ),
        "utf8",
      );
      const migrationStatements = migrationSql
        .split("--> statement-breakpoint")
        .map((statement) => statement.trim())
        .filter((statement) =>
          statement
            .split("\n")
            .some((line) => !line.trimStart().startsWith("--") && line.trim().length > 0),
        );
      expect(migrationStatements).toHaveLength(2);

      const orgA = "org-l109-migration-a";
      const orgB = "org-l109-migration-b";
      const ids = {
        a1: "00000000-0000-4000-8000-000000000001",
        a2: "00000000-0000-4000-8000-000000000002",
        a3: "00000000-0000-4000-8000-000000000003",
        a4: "00000000-0000-4000-8000-000000000004",
        a5: "00000000-0000-4000-8000-000000000005",
        a6: "00000000-0000-4000-8000-000000000006",
        a7: "00000000-0000-4000-8000-000000000007",
        a8: "00000000-0000-4000-8000-000000000008",
        a9: "00000000-0000-4000-8000-000000000009",
        b1: "00000000-0000-4000-8000-000000000011",
        b2: "00000000-0000-4000-8000-000000000012",
        c1: "00000000-0000-4000-8000-000000000021",
      };
      const expectedData = {
        a1: { template_key: "welcome", subject: "old published" },
        a2: { template_key: "welcome", subject: "newest published" },
        a3: { template_key: " Welcome ", subject: "newer draft but not published" },
        a4: { template_key: "welcome", subject: "already archived" },
        a5: { template_key: "welcome", subject: "preview copy" },
        a6: { template_key: "welcome", subject: "other document type" },
        a7: { template_key: "", subject: "empty key" },
        a8: { template_key: "\twelcome", subject: "legacy tab variant" },
        a9: { template_key: "\t", subject: "whitespace-only key" },
        b1: { template_key: "agent_invite", subject: "older draft" },
        b2: { template_key: "agent_invite", subject: "newer draft" },
        c1: { template_key: "welcome", subject: "other org" },
      };
      const expectedById: Record<string, Record<string, unknown>> = {
        [ids.a1]: expectedData.a1,
        [ids.a2]: expectedData.a2,
        [ids.a3]: expectedData.a3,
        [ids.a4]: expectedData.a4,
        [ids.a5]: expectedData.a5,
        [ids.a6]: expectedData.a6,
        [ids.a7]: expectedData.a7,
        [ids.a8]: expectedData.a8,
        [ids.a9]: expectedData.a9,
        [ids.b1]: expectedData.b1,
        [ids.b2]: expectedData.b2,
        [ids.c1]: expectedData.c1,
      };

      await db.transaction(async (tx) => {
        await tx.execute(sql`
        create temp table documents (
          id uuid primary key,
          org_id text not null,
          type text not null,
          environment text not null,
          status text not null,
          revision integer not null,
          data jsonb not null,
          created_at timestamptz not null default now(),
          updated_at timestamptz not null default now()
        ) on commit drop
      `);
        await tx.execute(sql`
        create temp table content_admin_entries (
          document_id uuid primary key,
          org_id text not null,
          status text not null,
          updated_at timestamptz not null
        ) on commit drop
      `);
        await tx.execute(sql`set local search_path to pg_temp`);

        const seed = async (
          id: string,
          orgId: string,
          data: Record<string, unknown>,
          options: {
            status: string;
            revision: number;
            updatedAt: string;
            type?: string;
            environment?: string;
          },
        ): Promise<void> => {
          await tx.execute(sql`
          insert into documents
            (id, org_id, type, environment, status, revision, data, created_at, updated_at)
          values
            (${id}::uuid, ${orgId}, ${options.type ?? "notification_email"},
             ${options.environment ?? "live"}, ${options.status}, ${options.revision},
             ${JSON.stringify(data)}::text::jsonb, ${options.updatedAt}::timestamptz,
             ${options.updatedAt}::timestamptz)
        `);
          await tx.execute(sql`
          insert into content_admin_entries (document_id, org_id, status, updated_at)
          values (${id}::uuid, ${orgId}, ${options.status}, ${options.updatedAt}::timestamptz)
        `);
        };

        await seed(ids.a1, orgA, expectedData.a1, {
          status: "published",
          revision: 2,
          updatedAt: "2026-02-01T00:00:00Z",
        });
        await seed(ids.a2, orgA, expectedData.a2, {
          status: "published",
          revision: 2,
          updatedAt: "2026-03-01T00:00:00Z",
        });
        await seed(ids.a3, orgA, expectedData.a3, {
          status: "draft",
          revision: 9,
          updatedAt: "2026-04-01T00:00:00Z",
        });
        await seed(ids.a4, orgA, expectedData.a4, {
          status: "archived",
          revision: 9,
          updatedAt: "2026-05-01T00:00:00Z",
        });
        await seed(ids.a5, orgA, expectedData.a5, {
          status: "published",
          revision: 9,
          updatedAt: "2026-06-01T00:00:00Z",
          environment: "preview",
        });
        await seed(ids.a6, orgA, expectedData.a6, {
          status: "draft",
          revision: 9,
          updatedAt: "2026-06-02T00:00:00Z",
          type: "page",
        });
        await seed(ids.a7, orgA, expectedData.a7, {
          status: "draft",
          revision: 1,
          updatedAt: "2026-01-01T00:00:00Z",
        });
        await seed(ids.a8, orgA, expectedData.a8, {
          status: "published",
          revision: 1,
          updatedAt: "2026-01-15T00:00:00Z",
        });
        await seed(ids.a9, orgA, expectedData.a9, {
          status: "draft",
          revision: 1,
          updatedAt: "2026-01-02T00:00:00Z",
        });
        await seed(ids.b1, orgA, expectedData.b1, {
          status: "draft",
          revision: 3,
          updatedAt: "2026-01-01T00:00:00Z",
        });
        await seed(ids.b2, orgA, expectedData.b2, {
          status: "draft",
          revision: 4,
          updatedAt: "2026-01-01T00:00:00Z",
        });
        await seed(ids.c1, orgB, expectedData.c1, {
          status: "published",
          revision: 1,
          updatedAt: "2026-01-01T00:00:00Z",
        });

        const runBackfill = async (): Promise<void> => {
          for (const statement of migrationStatements) {
            await tx.execute(sql.raw(statement));
          }
        };
        const snapshot = async (): Promise<unknown> => {
          const rows = await tx.execute(sql`
          select id, org_id, type, environment, status, revision, data, updated_at
          from pg_temp.documents
          order by id
        `);
          const projections = await tx.execute(sql`
          select document_id, status, updated_at
          from pg_temp.content_admin_entries
          order by document_id
        `);
          return { rows, projections };
        };

        const beforeBackfill = await snapshot();
        await runBackfill();
        const afterFirst = await snapshot();

        // Winner and statuses: published beats draft; newest revision/updated_at breaks ties within
        // the same publication state; key matching is on lower(btrim(...)); every other row is untouched.
        const rows = (afterFirst as { rows: Array<Record<string, unknown>> }).rows;
        const statusById = new Map(rows.map((row) => [String(row.id), String(row.status)]));
        expect(statusById.get(ids.a1)).toBe("archived");
        expect(statusById.get(ids.a2)).toBe("published");
        expect(statusById.get(ids.a3)).toBe("archived");
        expect(statusById.get(ids.a4)).toBe("archived");
        expect(statusById.get(ids.a5)).toBe("published");
        expect(statusById.get(ids.a6)).toBe("draft");
        expect(statusById.get(ids.a7)).toBe("draft");
        expect(statusById.get(ids.a8)).toBe("archived");
        expect(statusById.get(ids.a9)).toBe("draft");
        expect(statusById.get(ids.b1)).toBe("archived");
        expect(statusById.get(ids.b2)).toBe("draft");
        expect(statusById.get(ids.c1)).toBe("published");

        // Archiving is reversible and preserves content/revision: no row or data was lost.
        expect(rows).toHaveLength(12);
        for (const row of rows) {
          expect(row.data).toEqual(expectedById[String(row.id)]);
        }
        expect(rows.find((row) => String(row.id) === ids.a1)).toMatchObject({ revision: 2 });

        // The admin projection follows the archived rows; the already-archived row keeps its timestamp.
        const projections = (afterFirst as { projections: Array<Record<string, unknown>> })
          .projections;
        const projectionById = new Map(projections.map((row) => [String(row.document_id), row]));
        const documentById = new Map(rows.map((row) => [String(row.id), row]));
        expect(projectionById.get(ids.a1)?.status).toBe("archived");
        expect(projectionById.get(ids.a3)?.status).toBe("archived");
        expect(projectionById.get(ids.b1)?.status).toBe("archived");
        expect(projectionById.get(ids.a2)?.status).toBe("published");
        expect(projectionById.get(ids.b2)?.status).toBe("draft");
        // The projection's updated_at follows the archived document's new timestamp.
        expect(projectionById.get(ids.a1)?.updated_at).toEqual(
          documentById.get(ids.a1)?.updated_at,
        );
        // The already-archived row is not touched by the backfill at all.
        const priorProjections = (beforeBackfill as { projections: Array<Record<string, unknown>> })
          .projections;
        expect(projectionById.get(ids.a4)).toEqual(
          priorProjections.find((row) => String(row.document_id) === ids.a4),
        );
        expect(projectionById.get(ids.a5)?.status).toBe("published");
        expect(projectionById.get(ids.a6)?.status).toBe("draft");
        expect(projectionById.get(ids.a8)?.status).toBe("archived");
        expect(projectionById.get(ids.a9)?.status).toBe("draft");
        expect(projectionById.get(ids.c1)?.status).toBe("published");

        // Running the backfill again (e.g. an operator re-applying the SQL) changes nothing.
        await runBackfill();
        expect(await snapshot()).toEqual(afterFirst);
      });
    });
  },
);
