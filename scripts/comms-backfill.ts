/**
 * Backfill comms contacts, suppressions and consent from existing data.
 *
 *   pnpm comms:backfill              # every org that has sent something
 *   pnpm comms:backfill --org=<id>   # one org (recommended for the first run)
 *
 * Idempotent: run it twice, the second run reports zeros.
 */
import "dotenv/config";
import { createDatabase } from "../packages/server/src/drizzle";
import {
  backfillCommsContacts,
  listBackfillOrgs,
} from "../packages/server/src/domains/notifications/backfill";

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error("DATABASE_URL is required");
  }

  const db = createDatabase(url);
  const explicit = process.argv.find((arg) => arg.startsWith("--org="))?.slice("--org=".length);
  const orgs = explicit ? [explicit] : await listBackfillOrgs(db);

  const totals = { contacts: 0, suppressions: 0, consents: 0 };
  for (const orgId of orgs) {
    const result = await backfillCommsContacts(db, orgId);
    totals.contacts += result.contacts;
    totals.suppressions += result.suppressions;
    totals.consents += result.consents;
    console.log(
      `${orgId}: contacts +${result.contacts}, suppressions +${result.suppressions}, consents +${result.consents}`,
    );
  }

  console.log(
    `done: ${orgs.length} org(s) — contacts +${totals.contacts}, suppressions +${totals.suppressions}, consents +${totals.consents}`,
  );
  // The postgres client has no close() exposed by createDatabase; this is a CLI, so exit.
  process.exit(0);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
