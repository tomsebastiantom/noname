/**
 * Backfills the tamper-evident chain over existing `evidence_audit_events` rows.
 *
 * P7 added `sequence` / `prev_hash` / `hash` as nullable columns, so every row written before the chain
 * exists has no position. This script assigns one, in `(recorded_at, id)` order, and records what it did.
 *
 *   pnpm tsx scripts/backfill-audit-chain.ts          # dry run: prints the plan, writes nothing
 *   pnpm tsx scripts/backfill-audit-chain.ts --apply  # writes the links
 *
 * Two honest properties:
 *
 * - **Backfilled links are weaker evidence than live ones.** The rows were not written under the chain, so the
 *   backfill only proves "these are the rows that were here on <date>". That is still more than nothing, but it
 *   must not be presented as if the chain had always been enforced.
 * - **Idempotent.** Rows that already carry a matching link are left alone, so a partial run can be resumed and a
 *   second run changes nothing.
 */
import { asc, eq } from "drizzle-orm";
import { createDatabase } from "../packages/server/src/drizzle";
import { nextAuditLink, verifyAuditChain } from "../packages/server/src/domains/evidence/chain";
import { evidenceAuditEvents } from "../packages/server/src/domains/evidence/schema";

const apply = process.argv.includes("--apply");

function connectionString(): string {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error("DATABASE_URL is not set");
    process.exit(2);
  }
  return url;
}

async function main(): Promise<void> {
  const db = createDatabase(connectionString());

  const orgs = await db
    .selectDistinct({ orgId: evidenceAuditEvents.orgId })
    .from(evidenceAuditEvents)
    .orderBy(asc(evidenceAuditEvents.orgId));

  console.log(`audit-chain backfill — ${orgs.length} org(s), mode=${apply ? "APPLY" : "dry-run"}`);

  let totalBackfilled = 0;

  for (const { orgId } of orgs) {
    const rows = await db
      .select()
      .from(evidenceAuditEvents)
      .where(eq(evidenceAuditEvents.orgId, orgId))
      .orderBy(asc(evidenceAuditEvents.recordedAt), asc(evidenceAuditEvents.id));

    // Anchor on the longest already-chained prefix so a resumed run does not renumber history.
    let anchor: { sequence: number; hash: string } | null = null;
    let start = 0;
    for (const row of rows) {
      const expected: number = (anchor?.sequence ?? 0) + 1;
      if (
        row.sequence !== null &&
        row.sequence === expected &&
        row.hash &&
        (!anchor || row.prevHash === anchor.hash)
      ) {
        anchor = { sequence: row.sequence, hash: row.hash };
        start += 1;
      } else {
        break;
      }
    }

    const pending = rows.slice(start);
    if (pending.length === 0) {
      console.log(`  ${orgId}: already chained (${rows.length} events) — skipped`);
      continue;
    }

    const planned: Array<{ sequence: number; prevHash: string | null; hash: string }> = [];
    let head = anchor;
    for (const row of pending) {
      const link = nextAuditLink(head, {
        orgId: row.orgId,
        action: row.action,
        actorType: row.actorType,
        actorId: row.actorId,
        subjectType: row.subjectType,
        subjectId: row.subjectId,
        reason: row.reason,
        metadata: row.metadata,
        occurredAt: row.occurredAt,
        correlationId: row.correlationId,
        idempotencyKey: row.idempotencyKey,
      });
      planned.push(link);
      head = { sequence: link.sequence, hash: link.hash };
    }

    const verification = verifyAuditChain(
      pending.map((row, index) => ({
        orgId: row.orgId,
        action: row.action,
        actorType: row.actorType,
        actorId: row.actorId,
        subjectType: row.subjectType,
        subjectId: row.subjectId,
        reason: row.reason,
        metadata: row.metadata,
        occurredAt: row.occurredAt,
        correlationId: row.correlationId,
        idempotencyKey: row.idempotencyKey,
        ...planned[index]!,
      })),
      anchor,
    );

    if (!verification.ok) {
      console.error(`  ${orgId}: refusing to write — planned chain does not verify (${verification.reason})`);
      process.exitCode = 1;
      continue;
    }

    console.log(
      `  ${orgId}: ${rows.length} events, ${start} already chained, ${pending.length} to chain, ` +
        `new head ${head?.hash.slice(0, 12)}…`,
    );

    if (!apply) continue;

    await db.transaction(async (tx) => {
      for (const [index, row] of pending.entries()) {
        const link = planned[index]!;
        await tx
          .update(evidenceAuditEvents)
          .set({ sequence: link.sequence, prevHash: link.prevHash, hash: link.hash })
          .where(eq(evidenceAuditEvents.id, row.id));
      }
    });

    totalBackfilled += pending.length;
  }

  console.log(
    apply
      ? `done — ${totalBackfilled} event(s) chained`
      : `dry run — ${totalBackfilled || "no"} writes performed; re-run with --apply`,
  );
}

await main();
