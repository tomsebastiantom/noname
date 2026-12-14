/**
 * Layout reset / reconcile (RFC 2026-11-16).
 *
 *   pnpm layouts:reset                 # delete every layout document (requires --yes)
 *   pnpm layouts:reconcile --dry-run   # report what would be materialized
 *   pnpm layouts:reconcile             # materialize tenant-owned keys (home)
 *
 * Pre-launch reset: no dump, no archive. The catalogue + seed are the source of truth.
 */
import "dotenv/config";
import { eq } from "drizzle-orm";
import { createPostgresDocumentStorage } from "../packages/server/src/domains/documents/adapters/postgres";
import { ensureLayoutDefaults } from "../packages/server/src/domains/documents/services/layout-defaults";
import { createLayoutService } from "../packages/server/src/domains/documents/services/layouts.service";
import { tenantDirectory } from "../packages/server/src/domains/tenant-registry/schema";
import { createDatabase } from "../packages/server/src/drizzle";

const args = process.argv.slice(2);
const command = args[0] ?? "";
const dryRun = args.includes("--dry-run");
const yes = args.includes("--yes");
const orgArgIndex = args.indexOf("--org");
const onlyOrg = orgArgIndex >= 0 ? args[orgArgIndex + 1] : null;

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error("DATABASE_URL is required");
  process.exit(2);
}

const db = createDatabase(databaseUrl);
const storage = createPostgresDocumentStorage(db);
const layout = createLayoutService(storage);

async function reset() {
  if (!yes) {
    console.error("Refusing to delete layout documents without --yes.");
    process.exit(2);
  }
  const rows = await db.$client<{ count: string }[]>`
    select count(*)::text as count from documents where type = 'layout'
  `;
  const count = Number(rows[0]?.count ?? 0);
  await db.$client`delete from documents where type = 'layout'`;
  console.log(`deleted ${count} layout document(s); platform org now holds zero.`);
}

async function reconcile() {
  const platformOrgId = process.env.PLATFORM_ORG_ID?.trim();
  const tenants = onlyOrg
    ? onlyOrg === platformOrgId
      ? []
      : [{ orgId: onlyOrg }]
    : (
        await db
          .select({ orgId: tenantDirectory.orgId })
          .from(tenantDirectory)
          .where(eq(tenantDirectory.status, "active"))
      ).filter((tenant) => tenant.orgId !== platformOrgId);

  let created = 0;
  let present = 0;
  let conflicts = 0;
  let missing = 0;
  let productDocs = 0;

  for (const tenant of tenants) {
    const report = await ensureLayoutDefaults(layout, tenant.orgId, "tenant", { dryRun });
    created += report.created.length;
    present += report.present.length;
    conflicts += report.conflicts.length;
    missing += report.missing.length;
    productDocs += report.productDocs.length;
    console.log(
      `${tenant.orgId}  created=${report.created.length} present=${report.present.length} ` +
        `conflicts=${report.conflicts.length} missing=${report.missing.length} productDocs=${report.productDocs.length}`,
    );
  }

  if (platformOrgId && (!onlyOrg || onlyOrg === platformOrgId)) {
    const report = await ensureLayoutDefaults(layout, platformOrgId, "platform", { dryRun });
    productDocs += report.productDocs.length;
    console.log(
      `platform ${platformOrgId}  created=${report.created.length} present=${report.present.length} ` +
        `conflicts=${report.conflicts.length} missing=${report.missing.length} productDocs=${report.productDocs.length}`,
    );
  }

  console.log(
    `${dryRun ? "would create" : "created"}=${created} present=${present} conflicts=${conflicts} ` +
      `missing=${missing} productDocs=${productDocs}`,
  );
  if (!dryRun && productDocs > 0) {
    // Not a failure: reads ignore these rows (the shipped spec wins) and the layouts service refuses edits, so they
    // are harmless leftovers. The operator decides whether to archive or delete them.
    console.log(
      `  ${productDocs} leftover org row(s) for build-owned layouts — ignored by reads and not editable; ` +
        "archive them to clean up",
    );
  }
  if (!dryRun && (missing > 0 || conflicts > 0)) process.exit(1);
}

async function main() {
  try {
    if (command === "reset") await reset();
    else if (command === "reconcile") await reconcile();
    else {
      console.error("usage: layouts.ts reset --yes | reconcile [--dry-run] [--org <id>]");
      process.exitCode = 2;
    }
  } finally {
    await db.$client.end();
  }
}

void main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
