#!/usr/bin/env tsx
/**
 * Verifies the comms outbox against a real database: the settle window, the set-once marker, and that a replayed delivery is offered exactly once.
 *
 * Why a script rather than a test: `insertDelivery` always stamps `created_at`, so the window cannot be exercised through the port, and a gated test skipped in this
 * environment instead of proving anything (SRV-CM-03). A script that an operator runs deliberately is honest evidence; a test that never runs is not.
 *
 * Usage: `DATABASE_URL=postgres://… pnpm --dir packages/server verify:comms-outbox`
 *
 * It writes rows under a unique org id and deletes them again, so it is safe to run against a dev database.
 */
import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { createDatabase } from "../src/drizzle";
import { createNotificationsStorage } from "../src/domains/notifications/adapters/postgres";
import { commsDeliveries } from "../src/domains/notifications/schema";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is required");
  process.exit(2);
}

const orgId = `verify-outbox-${randomUUID()}`;
const db = createDatabase(url);
const storage = createNotificationsStorage(db);

const insert = (id: string) =>
  storage.insertDelivery({
    id,
    orgId,
    userId: null,
    channel: "email",
    provider: "resend",
    toAddress: "verify@example.test",
    subject: "verify",
    status: "queued",
    trigger: null,
    templateId: null,
    idempotencyKey: null,
    contactId: null,
    purpose: null,
    bodyHtml: null,
    bodyText: "verify",
  } as never);

const aged = randomUUID();
const fresh = randomUUID();
let failures = 0;

function check(label: string, actual: unknown, expected: unknown) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${ok ? "PASS" : "FAIL"} ${label} — actual ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
  if (!ok) failures += 1;
}

try {
  await insert(aged);
  await insert(fresh);
  // The port stamps created_at, so the backlog age is written directly, which is what time passing does in production.
  await db.execute(sql`update comms_deliveries set created_at = now() - interval '10 minutes' where id = ${aged}`);

  const cutoff = new Date(Date.now() - 60_000);
  const due = await storage.listUnqueuedDeliveries(cutoff, 100);
  const ids = due.map((row) => row.id);

  check("aged row is offered to the relay", ids.includes(aged), true);
  check("fresh row is held back by the settle window", ids.includes(fresh), false);
  check("offered rows carry the org the relay needs", due.find((row) => row.id === aged)?.orgId, orgId);

  check("first mark confirms the add", await storage.markDeliveryQueued(aged), true);
  check("second mark reports that it did not", await storage.markDeliveryQueued(aged), false);

  const after = (await storage.listUnqueuedDeliveries(cutoff, 100)).map((row) => row.id);
  check("a marked row is no longer offered", after.includes(aged), false);
} finally {
  await db.delete(commsDeliveries).where(and(eq(commsDeliveries.orgId, orgId)));
  await db.$client.end({ timeout: 5 });
}

console.log(failures === 0 ? "comms outbox verified" : `${failures} check(s) failed`);
process.exit(failures === 0 ? 0 : 1);
