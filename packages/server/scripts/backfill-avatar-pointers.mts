/**
 * Backfill the local avatar pointer projection from the ZITADEL metadata mirror (H1 P1-1).
 *
 * Before H1 the pointer existed only as two ZITADEL user-metadata keys. After `db:migrate` creates
 * `auth_avatar_pointers`, a pre-H1 avatar renders initials until this one-shot copy runs. It is deliberately a script,
 * not a migration: it talks to the IdP, needs a valid machine token/project, and must be operable with a dry run.
 *
 * All decisions (argument parsing, key validation, skip-existing) live in `src/domains/auth/avatar-backfill.ts` and
 * are unit-tested; this file is the thin DB/IdP shell. The shell is not exercised by a test (no live stack in the lane):
 * its typecheck plus the coordinator's dry-run are the coverage, recorded in docs/progress/H1.md.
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
 *  - `--org` without a value is an error (never "all tenants"), as is a malformed `--limit`;
 *  - only `USER_STATE_ACTIVE` members are copied: a deactivated account's metadata/bytes still exist after L60, and
 *    copying its pointer would make the photo fetchable again (anonymously in a public tenant) with no cleanup/audit;
 *  - current staff are enumerated by default; `--all-members` includes ex-staff (bounded by `--limit`), because a
 *    role removed after an upload would otherwise lose that pre-H1 avatar;
 *  - an existing row is skipped, and apply uses `insertIfAbsent` (ON CONFLICT DO NOTHING) so a concurrent upload can
 *    never be reverted by this run;
 *  - the mirrored key is validated against `avatarObjectKey` before it is copied; a mismatch/malformed version is
 *    counted and skipped (never inserted, never used to read bytes);
 *  - per-user read failures are counted, and the process exits 1 if any occurred.
 *
 * Run after the migration and before the H1 walk: a pre-H1 avatar must still render after the backfill.
 */

import { and, ne } from "drizzle-orm";
import {
  backfillActionForExisting,
  backfillActionForState,
  decideMirroredPointer,
  parseAvatarBackfillArgs,
} from "../src/domains/auth/avatar-backfill";
import { createAvatarPointerStore } from "../src/domains/auth/adapters/avatar-pointers";
import { listOrgUsers, readUserAvatar } from "../src/domains/auth/adapters/zitadel/users";
import { tenantDirectory } from "../src/domains/tenant-registry/schema";
import { createDatabase } from "../src/drizzle";
import { teamRoleAssignments } from "../src/kernel/auth/zitadel/authorizations";
import { zitadelProjectId } from "../src/kernel/runtime/zitadel-project-id";

const parsed = parseAvatarBackfillArgs(process.argv.slice(2));
if (!parsed.ok) {
  console.error(parsed.error);
  process.exit(2);
}
const { apply, orgIds: orgFilter, limit, allMembers } = parsed.args;

const databaseUrl = process.env.DATABASE_URL?.trim();
if (!databaseUrl) {
  console.error(
    "DATABASE_URL is required (the script reads the tenant directory and writes the projection).",
  );
  process.exit(2);
}

const db = createDatabase(databaseUrl);
const pointers = createAvatarPointerStore(db);

async function targetOrgIds(): Promise<string[]> {
  if (orgFilter) return orgFilter;
  const rows = await db
    .select({ orgId: tenantDirectory.orgId })
    .from(tenantDirectory)
    .where(and(ne(tenantDirectory.status, "deleted"), ne(tenantDirectory.isPlatform, "true")));
  return rows.map((row) => row.orgId);
}

interface Summary {
  orgs: number;
  rosterTotal: number;
  selected: number;
  truncatedOrgs: number;
  mirrored: number;
  existing: number;
  wouldWrite: number;
  written: number;
  skippedInactive: number;
  skippedOther: number;
  mismatched: number;
  malformed: number;
  errors: number;
}

const summary: Summary = {
  orgs: 0,
  rosterTotal: 0,
  selected: 0,
  truncatedOrgs: 0,
  mirrored: 0,
  existing: 0,
  wouldWrite: 0,
  written: 0,
  skippedInactive: 0,
  skippedOther: 0,
  mismatched: 0,
  malformed: 0,
  errors: 0,
};

const rosterLabel = allMembers ? "members" : "staff";

console.log(
  apply
    ? "H1 avatar pointer backfill — APPLY"
    : "H1 avatar pointer backfill — DRY RUN (pass --apply to write)",
);

for (const orgId of await targetOrgIds()) {
  summary.orgs += 1;
  try {
    const members = await listOrgUsers(orgId);
    const roleMap = allMembers
      ? null
      : await teamRoleAssignments(orgId, zitadelProjectId());
    const eligible = roleMap
      ? members.filter((user) => roleMap.has(user.userId))
      : members;
    const selected = eligible.slice(0, limit);
    summary.rosterTotal += eligible.length;
    summary.selected += selected.length;
    if (eligible.length > selected.length) {
      summary.truncatedOrgs += 1;
      console.warn(
        `  TRUNCATED   org ${orgId}: ${eligible.length} ${rosterLabel}, selected ${selected.length} (limit ${limit})`,
      );
    }

    for (const user of selected) {
      try {
        // A deactivated account keeps its metadata and bytes; copying its pointer would make the photo fetchable
        // again (anonymously in a public tenant) with no cleanup or audit. Only an active account is restored.
        const stateAction = backfillActionForState(user.state);
        if (stateAction === "skip-inactive") {
          summary.skippedInactive += 1;
          continue;
        }
        if (stateAction === "skip-other") {
          summary.skippedOther += 1;
          continue;
        }

        const mirrored = await readUserAvatar(orgId, user.userId);
        if (!mirrored) continue;
        summary.mirrored += 1;

        const decision = decideMirroredPointer(orgId, user.userId, mirrored);
        if (decision.kind === "skip") {
          if (decision.reason === "malformed") summary.malformed += 1;
          else summary.mismatched += 1;
          console.warn(
            `  SKIP ${decision.reason.padEnd(10)} ${orgId}/${user.userId} ${
              decision.reason === "malformed" ? `version=${mirrored.version}` : ""
            }`,
          );
          continue;
        }

        if (!apply) {
          const existing = await pointers.get(orgId, user.userId);
          if (backfillActionForExisting(existing !== null) === "skip") {
            summary.existing += 1;
            continue;
          }
          summary.wouldWrite += 1;
          console.log(`  would write ${orgId}/${user.userId} version=${mirrored.version}`);
          continue;
        }

        // Insert-if-absent: a concurrent upload that moved the pointer after the mirror read must win.
        const inserted = await pointers.insertIfAbsent(orgId, user.userId, mirrored);
        if (inserted) {
          summary.written += 1;
          console.log(`  wrote       ${orgId}/${user.userId} version=${mirrored.version}`);
        } else {
          summary.existing += 1;
        }
      } catch (cause) {
        summary.errors += 1;
        console.error(
          `  ERROR ${orgId}/${user.userId}: ${cause instanceof Error ? cause.message : String(cause)}`,
        );
      }
    }
  } catch (cause) {
    summary.errors += 1;
    console.error(
      `  ERROR org ${orgId}: ${cause instanceof Error ? cause.message : String(cause)}`,
    );
  }
}

console.log(
  [
    "",
    `orgs ${summary.orgs}, ${rosterLabel} total ${summary.rosterTotal}, selected ${summary.selected}${
      summary.truncatedOrgs > 0 ? ` (TRUNCATED in ${summary.truncatedOrgs} org(s) by --limit ${limit})` : ""
    }, mirrored ${summary.mirrored}`,
    `skipped inactive ${summary.skippedInactive}, skipped other states ${summary.skippedOther}`,
    apply
      ? `written ${summary.written}, existing ${summary.existing}, mismatched ${summary.mismatched}, malformed ${summary.malformed}, errors ${summary.errors}`
      : `would write ${summary.wouldWrite}, existing ${summary.existing}, mismatched ${summary.mismatched}, malformed ${summary.malformed}, errors ${summary.errors}`,
    apply ? "" : "DRY RUN — nothing was written. Re-run with --apply.",
    allMembers
      ? "Enumerated every org member (--all-members): ex-staff avatars are included."
      : "Enumerated current staff only; ex-staff avatars are not backfilled (use --all-members to include them).",
  ]
    .filter(Boolean)
    .join("\n"),
);

process.exitCode = summary.errors > 0 ? 1 : 0;
