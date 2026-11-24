/**
 * Backfill comms contacts, suppressions and consent from existing data.
 *
 *   pnpm comms:backfill                      # every org that has sent something
 *   pnpm comms:backfill --org=<id>           # one org (recommended for the first run)
 *   pnpm comms:backfill --org=<id> --from-idp  # also create contacts for that org's ZITADEL users
 *
 * Idempotent: run it twice, the second run reports zeros.
 */
import "dotenv/config";
import { createDatabase } from "../packages/server/src/drizzle";
import { createCommsContactStorage } from "../packages/server/src/domains/notifications/adapters/postgres-contacts";
import {
  backfillCommsContacts,
  listBackfillOrgs,
} from "../packages/server/src/domains/notifications/backfill";
import { listOrgUsers } from "../packages/server/src/domains/auth/adapters/zitadel/users";

/**
 * Users who exist in the identity provider but were never messaged have no delivery row for the
 * main backfill to find. This pass asks ZITADEL for the org's users and creates the contact.
 */
async function backfillFromIdp(orgId: string, upsertContact: (input: {
  orgId: string;
  userId: string;
  email: string;
  displayName: string | null;
  source: string;
}) => Promise<unknown>): Promise<number> {
  const users = await listOrgUsers(orgId);
  if (users.length >= 100) {
    console.warn(
      `${orgId}: listOrgUsers returned ${users.length} rows (its current cap) — re-run after pagination is added`,
    );
  }
  let created = 0;
  for (const user of users) {
    await upsertContact({
      orgId,
      userId: user.userId,
      email: user.email,
      displayName: user.displayName || null,
      source: "zitadel-backfill",
    });
    created += 1;
  }
  return created;
}

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error("DATABASE_URL is required");
  }

  const db = createDatabase(url);
  const explicit = process.argv.find((arg) => arg.startsWith("--org="))?.slice("--org=".length);
  const fromIdp = process.argv.includes("--from-idp");
  if (fromIdp && !explicit) {
    throw new Error("--from-idp needs --org=<id>: it reads one org's users from ZITADEL");
  }

  const orgs = explicit ? [explicit] : await listBackfillOrgs(db);
  const contacts = createCommsContactStorage(db);

  const totals = { contacts: 0, suppressions: 0, consents: 0, idpContacts: 0 };
  for (const orgId of orgs) {
    const result = await backfillCommsContacts(db, orgId);
    totals.contacts += result.contacts;
    totals.suppressions += result.suppressions;
    totals.consents += result.consents;
    console.log(
      `${orgId}: contacts +${result.contacts}, suppressions +${result.suppressions}, consents +${result.consents}`,
    );

    if (fromIdp && explicit) {
      const idpContacts = await backfillFromIdp(orgId, (input) => contacts.upsertContact(input));
      totals.idpContacts += idpContacts;
      console.log(`${orgId}: idp users processed ${idpContacts}`);
    }
  }

  console.log(
    `done: ${orgs.length} org(s) — contacts +${totals.contacts}, suppressions +${totals.suppressions}, consents +${totals.consents}, idp +${totals.idpContacts}`,
  );
  // The postgres client has no close() exposed by createDatabase; this is a CLI, so exit.
  process.exit(0);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
