#!/usr/bin/env tsx
/**
 * Prove the receipt retention deletion actually deletes (SRV-CX-09).
 *
 * The decision makes retention the control, so the sweep must run and remove rows, not merely exist. This seeds **one** aged, processed receipt with drizzle's own
 * `sql` tag, runs the real sweep, and reports what it deleted — the sweep removes the row it seeded, so the database ends where it started.
 *
 * Rollback: `DELETE FROM audience_activity_receipts WHERE activity_id LIKE 'retention-proof-%'` if anything is left behind.
 */
import "dotenv/config";
import { sql } from "drizzle-orm";
import { createDatabase } from "../src/drizzle";
import { receiptRetentionDays, sweepAudienceReceipts } from "../src/domains/audiences/receipt-retention";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is required");
  process.exit(2);
}

const db = createDatabase(url);
const days = receiptRetentionDays();
const marker = `retention-proof-${Date.now()}`;
const aged = new Date(Date.now() - (days + 10) * 24 * 60 * 60 * 1000);
// Sent as ISO strings: these parameters travel straight to postgres.js, which does not accept a Date in this position.
const agedAt = aged.toISOString();
const orgId = process.env.SEED_ORG_ID ?? "398655937176469540";

await db.execute(sql`
  insert into audience_activity_receipts
    (org_id, activity_id, activity_type, activity_version, subject_user_id, occurred_at, facts, status, created_at)
  values
    (${orgId}, ${marker}, 'retention.proof', 1, 'user-retention-proof', ${agedAt}, ${JSON.stringify({ reason: "proves the sweep deletes" })}::jsonb, 'processed', ${agedAt})
`);
console.log(`seeded one processed receipt dated ${aged.toISOString().slice(0, 10)} (window: ${days} days)`);

const { deleted, cutoff } = await sweepAudienceReceipts(db, { limit: 100 });
console.log(`sweep cutoff ${cutoff.toISOString().slice(0, 10)} → deleted ${deleted} receipt(s)`);

const remaining = await db.execute<{ n: number }>(sql`
  select count(*)::int as n from audience_activity_receipts where activity_id = ${marker}
`);
const rows = (remaining as unknown as { n: number }[])[0]?.n ?? 0;
console.log(`rows left with this marker: ${rows}`);
if (rows !== 0) {
  console.error("the sweep did not delete the aged receipt");
  process.exitCode = 1;
}

// Close the pool: drizzle's postgres-js client keeps a socket open, so without this the process would hang after the last statement (observed: a 10-minute wait).
await db.$client.end({ timeout: 5 });
