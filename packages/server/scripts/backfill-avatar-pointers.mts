/**
 * Backfill the local avatar pointer projection from the ZITADEL metadata mirror (H1 P1-1).
 *
 * Before H1 the pointer existed only as two ZITADEL user-metadata keys. After `db:migrate` creates
 * `auth_avatar_pointers`, a pre-H1 avatar renders initials until this one-shot copy runs. It is deliberately a script,
 * not a migration: it talks to the IdP, needs a valid machine token/project, and must be operable with a dry run.
 *
 *   # dry run (default): prints what would be written, writes nothing
 *   pnpm --filter @noname/server backfill:avatar-pointers
 *
 *   # one tenant, 100 people
 *   pnpm --filter @noname/server backfill:avatar-pointers -- --org <orgId> --limit 100
 *
 *   # apply
 *   pnpm --filter @noname/server backfill:avatar-pointers -- --apply
 *
 * Safety:
 *  - default is dry-run; `--apply` is required to write;
 *  - a pointer already present is skipped (idempotent, safe to re-run);
 *  - the mirrored key is validated against `avatarObjectKey(org,user,version)` before it is copied; a mismatch or a
 *    malformed version is counted and skipped (never inserted, never used to read bytes);
 *  - `--limit` bounds each tenant's roster; per-user read failures are counted, and the process exits 1 if any occurred.
 *
 * Run after the migration and before the H1 walk: a pre-H1 avatar must still render after the backfill.
 */

import { and, ne } from "drizzle-orm";
import { createAvatarPointerStore } from "../src/domains/auth/adapters/avatar-pointers";
import { listOrgUsers, readUserAvatar } from "../src/domains/auth/adapters/zitadel/users";
import { avatarObjectKey } from "../src/domains/auth/avatar-key";
import { tenantDirectory } from "../src/domains/tenant-registry/schema";
import { createDatabase } from "../src/drizzle";
import { teamRoleAssignments } from "../src/kernel/auth/zitadel/authorizations";
import { zitadelProjectId } from "../src/kernel/runtime/zitadel-project-id";

const args = process.argv.slice(2);

function flagValue(name: string): string | undefined {
  const index = args.indexOf(name);
  if (index === -1) return undefined;
  const value = args[index + 1];
  return value && !value.startsWith("--") ? value : undefined;
}

const apply = args.includes("--apply");
const orgFlag = flagValue("--org");
const limit = Number.parseInt(flagValue("--limit") ?? "1000", 10);

if (!Number.isFinite(limit) || limit < 1) {
  console.error("--limit must be a positive integer");
  process.exit(2);
}

const databaseUrl = process.env.DATABASE_URL?.trim();
if (!databaseUrl) {
  console.error("DATABASE_URL is required (the script reads the tenant directory and writes the projection).");
  process.exit(2);
}

const db = createDatabase(databaseUrl);
const pointers = createAvatarPointerStore(db);

async function orgIds(): Promise<string[]> {
  if (orgFlag) return [orgFlag];
  const rows = await db
    .select({ orgId: tenantDirectory.orgId })
    .from(tenantDirectory)
    .where(
      and(ne(tenantDirectory.status, "deleted"), ne(tenantDirectory.isPlatform, "true")),
    );
  return rows.map((row) => row.orgId);
}

interface Summary {
  orgs: number;
  staff: number;
  mirrored: number;
  existing: number;
  wouldWrite: number;
  written: number;
  mismatched: number;
  errors: number;
}

const summary: Summary = {
  orgs: 0,
  staff: 0,
  mirrored: 0,
  existing: 0,
  wouldWrite: 0,
  written: 0,
  mismatched: 0,
  errors: 0,
};

console.log(
  apply
    ? "H1 avatar pointer backfill — APPLY"
    : "H1 avatar pointer backfill — DRY RUN (pass --apply to write)",
);

for (const orgId of await orgIds()) {
  summary.orgs += 1;
  try {
    const roleMap = await teamRoleAssignments(orgId, zitadelProjectId());
    const users = (await listOrgUsers(orgId))
      .filter((user) => roleMap.has(user.userId))
      .slice(0, limit);
    summary.staff += users.length;

    for (const user of users) {
      try {
        const mirrored = await readUserAvatar(orgId, user.userId);
        if (!mirrored) continue;
        summary.mirrored += 1;

        let expectedKey: string;
        try {
          expectedKey = avatarObjectKey(orgId, user.userId, mirrored.version);
        } catch {
          summary.mismatched += 1;
          console.warn(`  SKIP malformed pointer  ${orgId}/${user.userId} version=${mirrored.version}`);
          continue;
        }
        if (mirrored.key !== expectedKey) {
          summary.mismatched += 1;
          console.warn(
            `  SKIP mismatched key     ${orgId}/${user.userId} version=${mirrored.version}`,
          );
          continue;
        }

        const existing = await pointers.get(orgId, user.userId);
        if (existing) {
          summary.existing += 1;
          continue;
        }

        if (!apply) {
          summary.wouldWrite += 1;
          console.log(`  would write            ${orgId}/${user.userId} version=${mirrored.version}`);
          continue;
        }

        await pointers.upsert(orgId, user.userId, mirrored);
        summary.written += 1;
        console.log(`  wrote                  ${orgId}/${user.userId} version=${mirrored.version}`);
      } catch (cause) {
        summary.errors += 1;
        console.error(
          `  ERROR                  ${orgId}/${user.userId}: ${
            cause instanceof Error ? cause.message : String(cause)
          }`,
        );
      }
    }
  } catch (cause) {
    summary.errors += 1;
    console.error(
      `  ERROR                  org ${orgId}: ${
        cause instanceof Error ? cause.message : String(cause)
      }`,
    );
  }
}

console.log(
  [
    "",
    `orgs ${summary.orgs}, staff ${summary.staff}, mirrored ${summary.mirrored}`,
    apply
      ? `written ${summary.written}, existing ${summary.existing}, mismatched ${summary.mismatched}, errors ${summary.errors}`
      : `would write ${summary.wouldWrite}, existing ${summary.existing}, mismatched ${summary.mismatched}, errors ${summary.errors}`,
    apply ? "" : "DRY RUN — nothing was written. Re-run with --apply.",
  ]
    .filter(Boolean)
    .join("\n"),
);

process.exitCode = summary.errors > 0 ? 1 : 0;
