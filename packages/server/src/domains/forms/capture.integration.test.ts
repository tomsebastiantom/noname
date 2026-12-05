/**
 * The capture slice against a real Postgres: the migration, the drizzle adapters and the two guarantees the unit
 * tests can only fake.
 *
 * Skipped unless `DATABASE_URL` points at a live database with `db:migrate` applied — the repo's unit tests never
 * touch a database, so this is the only test that proves `form_upload_tickets` exists as declared and that the
 * conditional updates behave under SQL rather than under a Map.
 *
 * Run (after `pnpm --filter @noname/server db:migrate`):
 *   DATABASE_URL=postgres://noname:noname_dev@127.0.0.1:5432/app \
 *     pnpm vitest run packages/server/src/domains/forms/capture.integration.test.ts
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase, type Database } from "../../drizzle";
import { createPostgresFormSubmissionsRepository } from "./adapters/postgres";
import { createPostgresFormUploadTicketRepository } from "./adapters/postgres-uploads";

const databaseUrl = process.env.DATABASE_URL;
const ORG = `e2e-forms-capture-${randomUUID()}`;

describe.skipIf(!databaseUrl)("form capture against a real database", () => {
  let db: Database;
  let tickets: ReturnType<typeof createPostgresFormUploadTicketRepository>;
  let submissions: ReturnType<typeof createPostgresFormSubmissionsRepository>;

  beforeAll(() => {
    db = createDatabase(databaseUrl as string);
    tickets = createPostgresFormUploadTicketRepository(db);
    submissions = createPostgresFormSubmissionsRepository(db);
  });

  afterAll(async () => {
    // The org id is unique per run, so a cleanup failure cannot poison another run.
    await db.execute(`delete from form_upload_tickets where org_id = '${ORG}'`);
    await db.execute(`delete from form_submissions where org_id = '${ORG}'`);
  });

  it("spends an upload ticket exactly once, under SQL", async () => {
    const id = randomUUID();
    const objectKey = `forms/${ORG}/${randomUUID()}/${id}`;
    await tickets.create({
      id,
      orgId: ORG,
      formId: randomUUID(),
      formVersion: 1,
      fieldKey: "cv",
      objectKey,
      fileName: "cv.png",
      maxBytes: 1024,
      declaredMime: "image/png",
      declaredBytes: 64,
      allowedMimes: ["image/png"],
      expiresAt: new Date(Date.now() + 60_000),
    });

    const first = await tickets.spend(ORG, objectKey, {
      sizeBytes: 64,
      contentHash: "a".repeat(64),
      assetId: randomUUID(),
    });
    expect(first?.status).toBe("spent");

    // The second finalize must lose: this is the single-use guarantee, expressed as a conditional update.
    const second = await tickets.spend(ORG, objectKey, {
      sizeBytes: 64,
      contentHash: "b".repeat(64),
      assetId: randomUUID(),
    });
    expect(second).toBeNull();

    const byAsset = await tickets.findByAssetId(ORG, first?.assetId ?? "");
    expect(byAsset?.objectKey).toBe(objectKey);
    // Another tenant cannot look the ticket up, and cannot sign anything for it.
    expect(await tickets.findByKey("org-other", objectKey)).toBeNull();
  });

  it("completes a partial in place and never pulls a submitted row back", async () => {
    const formId = randomUUID();
    const saved = await submissions.savePartial({
      orgId: ORG,
      formId,
      formVersion: 1,
      status: "partial",
      data: { email: "ada@example.com" },
      meta: { lastStep: 2 },
      clientKey: "client-1",
      retentionUntil: new Date(Date.now() + 30 * 86_400_000),
    });
    expect(saved.status).toBe("partial");

    const completed = await submissions.complete({
      orgId: ORG,
      formId,
      formVersion: 1,
      status: "submitted",
      data: { email: "ada@example.com", name: "Ada" },
      clientKey: "client-1",
      submittedAt: new Date(),
      retentionUntil: new Date(Date.now() + 365 * 86_400_000),
    });
    // Same row, not a second one.
    expect(completed.id).toBe(saved.id);
    expect(completed.status).toBe("submitted");
    expect(completed.submittedAt).toBeInstanceOf(Date);
    expect(completed.data.name).toBe("Ada");

    // A stale tab that saves afterwards must not un-submit it.
    const stale = await submissions.savePartial({
      orgId: ORG,
      formId,
      formVersion: 1,
      status: "partial",
      data: { email: "ada@example.com" },
      clientKey: "client-1",
    });
    expect(stale.id).toBe(saved.id);
    expect(stale.status).toBe("submitted");

    // An idempotent replay of the submit returns the stored row unchanged.
    const replay = await submissions.complete({
      orgId: ORG,
      formId,
      formVersion: 1,
      status: "submitted",
      data: { email: "other@example.com" },
      clientKey: "client-1",
    });
    expect(replay.data.email).toBe("ada@example.com");
  });

  it("confirms a double opt-in once and settles a payment idempotently", async () => {
    const formId = randomUUID();
    const row = await submissions.complete({
      orgId: ORG,
      formId,
      formVersion: 1,
      status: "awaiting_payment",
      data: { email: "pay@example.com" },
      clientKey: "client-pay",
      payment: {
        provider: "stripe",
        checkoutId: "cs_integration",
        amountMinor: 2500,
        currency: "USD",
        state: "awaiting_payment",
        paidAt: null,
      },
    });

    const confirmed = await submissions.markConfirmed(ORG, row.id, new Date());
    expect(confirmed?.confirmedAt).toBeInstanceOf(Date);
    // Second confirmation is a no-op, which is how the capability reports "already confirmed".
    expect(await submissions.markConfirmed(ORG, row.id, new Date())).toBeNull();

    const found = await submissions.findByCheckoutId(ORG, "cs_integration");
    expect(found?.id).toBe(row.id);

    const settled = await submissions.settlePayment(ORG, row.id, {
      state: "paid",
      provider: "stripe",
      checkoutId: "cs_integration",
      paidAt: new Date(),
    });
    expect(settled?.status).toBe("paid");
    expect(settled?.payment?.amountMinor).toBe(2500);
    expect(settled?.payment?.state).toBe("paid");
  });
});
