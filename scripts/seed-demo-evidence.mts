import "dotenv/config";
import { createEvidencePostgresService } from "../packages/server/src/domains/evidence/adapters/postgres";
import { createDatabase } from "../packages/server/src/drizzle";
import { seedDemoOrderEvidence } from "../packages/verticals/src/commerce";

/**
 * Demo order evidence, written by a server-side script instead of the seeder (`SEED-01`, plan §O).
 *
 * The commerce seeder is API-only by design; it used to open its own database connection and drive the evidence service directly, which put
 * schema knowledge in a package whose job is HTTP calls. This script owns that one step and is invoked after seeding.
 *
 * Idempotent: the fixture carries the key `commerce:demo:order:1001`, so a second run appends nothing.
 *
 *   pnpm seed:demo:commerce          # seeds, then runs this script
 *   tsx scripts/seed-demo-evidence.mts --org-id <orgId>
 */
function readOrgId(): string {
  const flag = process.argv.indexOf("--org-id");
  const fromFlag = flag >= 0 ? process.argv[flag + 1] : undefined;
  const orgId = (fromFlag ?? process.env.ZITADEL_DEMO_ORG_ID ?? "").trim();
  if (!orgId) {
    throw new Error("an org id is required: pass --org-id <orgId> or set ZITADEL_DEMO_ORG_ID");
  }
  return orgId;
}

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl) throw new Error("DATABASE_URL is required to seed demo order evidence");

  const orgId = readOrgId();
  const db = createDatabase(databaseUrl);
  await seedDemoOrderEvidence(createEvidencePostgresService(db), orgId);
  const client = (db as unknown as { $client?: { end?: () => Promise<void> } }).$client;
  await client?.end?.();
  console.log(`Demo order evidence seeded for ${orgId} (demo-order-1001).`);
}

main().catch((cause) => {
  console.error(String(cause));
  process.exit(1);
});
