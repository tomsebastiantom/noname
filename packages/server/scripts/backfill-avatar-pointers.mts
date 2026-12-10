/**
 * Backfill the local avatar pointer projection from the ZITADEL metadata mirror (H1 P1-1).
 *
 * Before H1 the pointer existed only as two ZITADEL user-metadata keys. After `db:migrate` creates
 * `auth_avatar_pointers`, a pre-H1 avatar renders initials until this one-shot copy runs. It is deliberately a script,
 * not a migration: it talks to the IdP, needs a valid machine token/project, and must be operable with a dry run.
 *
 * All decisions (argument parsing, key validation, state filter, skip-existing) live in
 * `src/domains/auth/avatar-backfill.ts` and are unit-tested; this file is the thin DB/IdP shell. The shell is
 * typechecked (the server `scripts` directory is included in `packages/server/tsconfig.json`) but has no unit test — the
 * coordinator's dry-run is its live check, recorded in docs/progress/H1.md.
 *
 *   # dry run (default): prints what would be written, writes nothing
 *   pnpm --filter @noname/server backfill:avatar-pointers
 *
 *   # one tenant, 100 people
 *   pnpm --filter @noname/server backfill:avatar-pointers -- --org <orgId> --limit 100
 *
 *   # resume a truncated tenant page
 *   pnpm --filter @noname/server backfill:avatar-pointers -- --org <orgId> --limit 100 --offset 100
 *
 *   # apply (add --strict to fail on a mismatched/malformed mirror)
 *   pnpm --filter @noname/server backfill:avatar-pointers -- --apply
 *
 * Safety:
 *  - default is dry-run; `--apply` is required to write;
 *  - `--org` without a value is an error (never "all tenants"), as is a malformed `--limit`/`--offset`;
 *  - `--limit` truncation exits 0 but prints `TRUNCATED` and the next `--offset`; the walk asserts `truncatedOrgs 0`
 *    or completes the re-runs;
 *  - only `USER_STATE_INACTIVE` (deactivation) is skipped as a resurrect risk: `ACTIVE`, `LOCKED` and `SUSPENDED`
 *    staff can return and have a legitimate pre-H1 avatar. `DELETED`/`INITIAL`/unknown have no avatar to restore;
 *  - current staff are enumerated by default; `--all-members` includes ex-staff. With `--all-members` and no explicit
 *    `--limit`, the page is unbounded so ex-staff are not silently stranded;
 *  - an existing row is skipped, and apply uses `insertIfAbsent` (ON CONFLICT DO NOTHING) so a concurrent upload can
 *    never be reverted by this run;
 *  - the mirrored key is validated against `avatarObjectKey` before it is copied; a mismatch/malformed version is
 *    counted and skipped (never inserted, never used to read bytes), and `--strict` turns those into exit 1;
 *  - per-user read failures are counted, and the process exits 1 if any occurred.
 *
 * Run after the migration and before the H1 walk: a pre-H1 avatar must still render after the backfill.
 */

import { config as loadEnv } from "dotenv";
import { and, ne } from "drizzle-orm";
import { fileURLToPath } from "node:url";
import {
  backfillActionForExisting,
  backfillActionForState,
  backfillObjectAction,
  decideMirroredPointer,
  parseAvatarBackfillArgs,
} from "../src/domains/auth/avatar-backfill";
import { createAvatarPointerStore } from "../src/domains/auth/adapters/avatar-pointers";
import {
  createAvatarStorage,
  unconfiguredAvatarStorage,
} from "../src/domains/auth/adapters/r2-avatars";
import { listOrgUsers, readUserAvatar } from "../src/domains/auth/adapters/zitadel/users";
import { tenantDirectory } from "../src/domains/tenant-registry/schema";
import { createDatabase } from "../src/drizzle";
import { teamRoleAssignments } from "../src/kernel/auth/zitadel/authorizations";
import { r2ConfigFromEnv } from "../src/kernel/runtime/r2";
import { zitadelProjectId } from "../src/kernel/runtime/zitadel-project-id";

// The script is invoked outside the API's dotenvx wrapper; load the repo .env so the ZITADEL project/issuer are present.
loadEnv({ path: fileURLToPath(new URL("../../../.env", import.meta.url)) });

const parsed = parseAvatarBackfillArgs(process.argv.slice(2));
if (!parsed.ok) {
  console.error(parsed.error);
  process.exit(2);
}
const { apply, orgIds: orgFilter, limit, offset, allMembers, strict } = parsed.args;

const databaseUrl = process.env.DATABASE_URL?.trim();
if (!databaseUrl) {
  console.error(
    "DATABASE_URL is required (the script reads the tenant directory and writes the projection).",
  );
  process.exit(2);
}

const db = createDatabase(databaseUrl);
const pointers = createAvatarPointerStore(db);
const avatarConfig = r2ConfigFromEnv();
const avatarStorage = avatarConfig
  ? createAvatarStorage(avatarConfig)
  : unconfiguredAvatarStorage();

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
  missing: number;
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
  missing: 0,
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
    const end = Number.isSafeInteger(offset + limit) ? offset + limit : undefined;
    const selected = eligible.slice(offset, end);
    summary.rosterTotal += eligible.length;
    summary.selected += selected.length;
    if (end !== undefined && eligible.length > end) {
      summary.truncatedOrgs += 1;
      console.warn(
        `  TRUNCATED   org ${orgId}: ${eligible.length} ${rosterLabel}, selected ${selected.length} from offset ${offset} (limit ${limit}); re-run with --offset ${offset + selected.length}`,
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

        // The mirror names bytes, but the bytes can be gone (a failed sweep or a manual delete). Do not project a
        // pointer that would answer 404; the dry run checks the same condition.
        const object = await avatarStorage.get(decision.key);
        if (backfillObjectAction(object !== null) === "skip-missing") {
          summary.missing += 1;
          console.warn(`  SKIP missing    ${orgId}/${user.userId} version=${mirrored.version}`);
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
      summary.truncatedOrgs > 0
        ? ` (TRUNCATED in ${summary.truncatedOrgs} org(s); re-run with --offset ${offset + limit} and the same --limit, or raise it)`
        : ""
    }, mirrored ${summary.mirrored}`,
    `skipped inactive ${summary.skippedInactive}, skipped other states ${summary.skippedOther}`,
    apply
      ? `written ${summary.written}, existing ${summary.existing}, mismatched ${summary.mismatched}, malformed ${summary.malformed}, missing ${summary.missing}, errors ${summary.errors}`
      : `would write ${summary.wouldWrite}, existing ${summary.existing}, mismatched ${summary.mismatched}, malformed ${summary.malformed}, missing ${summary.missing}, errors ${summary.errors}`,
    apply ? "" : "DRY RUN — nothing was written. Re-run with --apply.",
    allMembers
      ? "Enumerated every org member (--all-members): ex-staff avatars are included."
      : "Enumerated current staff only; ex-staff avatars are not backfilled (use --all-members to include them).",
    strict
      ? "STRICT: a mismatched/malformed mirrored pointer makes this run exit 1."
      : "Mismatched/malformed pointers are reported but do not fail the run (use --strict to gate on them).",
  ]
    .filter(Boolean)
    .join("\n"),
);

// Truncation is intentional and resumable (--offset), so it is not an error; the walk asserts truncatedOrgs 0 or
// completes the re-runs. --strict gates the two corrupt-mirror counters.
const exitCode =
  summary.errors > 0 || (strict && summary.mismatched + summary.malformed > 0) ? 1 : 0;
// `createDatabase` returns a Drizzle handle without exposing the pool; exit explicitly so the CLI does not hang on
// its idle connections after the summary (the dry-run was observed to stay alive at EOF).
process.exit(exitCode);
