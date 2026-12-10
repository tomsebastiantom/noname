import { avatarObjectKey, isSafeAvatarSegment } from "./avatar-key";
import type { AvatarRef } from "./ports";

/**
 * The pure decisions behind the avatar-pointer backfill (H1 round 3).
 *
 * The script that talks to Postgres/ZITADEL is a thin shell around these functions so the deploy-critical logic is
 * unit-tested and typechecked like any other `src/` module: argument parsing, the mirrored-key decision, and the
 * skip-existing rule. The shell itself (the DB/IdP loop) remains covered only by its typecheck and the dry-run walk.
 */

export interface AvatarBackfillArgs {
  /** `--apply`; without it the run is a dry run. */
  apply: boolean;
  /** `--org` values, or `null` when no `--org` was given (all tenants in the directory). */
  orgIds: string[] | null;
  /** Per-tenant roster cap (`--limit`, default 1000). */
  limit: number;
  /** `--all-members`: enumerate every org member, not just current staff (covers ex-staff uploads). */
  allMembers: boolean;
}

export type AvatarBackfillParse =
  | { ok: true; args: AvatarBackfillArgs }
  | { ok: false; error: string };

const DEFAULT_LIMIT = 1000;

function valueAfter(argv: readonly string[], index: number): string | null {
  const value = argv[index + 1];
  return value && !value.startsWith("--") ? value : null;
}

function parseLimit(raw: string): number | null {
  if (!/^\d+$/.test(raw)) return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= 1 ? value : null;
}

/**
 * Parse the backfill CLI.
 *
 * `--org` with no value is an **error**, not "all tenants": an operator who typed `--org` and forgot the id must not
 * silently run across the estate. Unknown arguments and a malformed/zero `--limit` are errors too.
 */
export function parseAvatarBackfillArgs(argv: readonly string[]): AvatarBackfillParse {
  let apply = false;
  let allMembers = false;
  let limit = DEFAULT_LIMIT;
  const orgIds: string[] = [];
  let sawOrg = false;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === undefined) break;
    if (arg === "--apply") {
      apply = true;
      continue;
    }

    if (arg === "--all-members") {
      allMembers = true;
      continue;
    }

    if (arg === "--org") {
      sawOrg = true;
      const value = valueAfter(argv, index)?.trim();
      if (!value) return { ok: false, error: "--org requires an org id" };
      orgIds.push(value);
      index += 1;
      continue;
    }

    if (arg.startsWith("--org=")) {
      sawOrg = true;
      const value = arg.slice("--org=".length).trim();
      if (!value) return { ok: false, error: "--org requires an org id" };
      orgIds.push(value);
      continue;
    }

    if (arg === "--limit") {
      const value = valueAfter(argv, index);
      if (!value) return { ok: false, error: "--limit requires a positive integer" };
      const parsed = parseLimit(value);
      if (parsed === null) return { ok: false, error: "--limit must be a positive integer" };
      limit = parsed;
      index += 1;
      continue;
    }

    if (arg.startsWith("--limit=")) {
      const parsed = parseLimit(arg.slice("--limit=".length).trim());
      if (parsed === null) return { ok: false, error: "--limit must be a positive integer" };
      limit = parsed;
      continue;
    }

    return { ok: false, error: `unknown argument: ${arg}` };
  }

  return { ok: true, args: { apply, orgIds: sawOrg ? orgIds : null, limit, allMembers } };
}

export type MirroredPointerDecision =
  | { kind: "copy"; key: string }
  | { kind: "skip"; reason: "mismatch" | "malformed" };

/**
 * Decide whether a mirrored ZITADEL pointer may be copied into the projection.
 *
 * The mirror is writable by an operator, so its key is validated against the object layout first: a mismatch or a
 * malformed version is skipped (and reported by the shell), never trusted as a path.
 */
export function decideMirroredPointer(
  orgId: string,
  userId: string,
  pointer: AvatarRef,
): MirroredPointerDecision {
  // A pure predicate instead of try/catch: the script can report "malformed" without a silent catch and without
  // building a storage key from an invalid segment.
  if (
    !isSafeAvatarSegment(orgId) ||
    !isSafeAvatarSegment(userId) ||
    !isSafeAvatarSegment(pointer.version)
  ) {
    return { kind: "skip", reason: "malformed" };
  }
  const expected = avatarObjectKey(orgId, userId, pointer.version);
  if (pointer.key !== expected) return { kind: "skip", reason: "mismatch" };
  return { kind: "copy", key: expected };
}

/**
 * Never overwrite an existing row during the backfill: a concurrent upload is newer than the mirror being copied.
 * In apply mode the store enforces this with `ON CONFLICT DO NOTHING`; this decision is what the dry run reports.
 */
export function backfillActionForExisting(existing: boolean): "copy" | "skip" {
  return existing ? "skip" : "copy";
}

export type BackfillStateAction = "copy" | "skip-inactive" | "skip-other";

/**
 * Whether a roster member's pre-H1 avatar may be resurrected.
 *
 * Only an **active** account is copied. A deactivated (or otherwise non-active) account keeps its metadata and bytes
 * after L60, so copying its pointer would make the photo fetchable again — anonymously in a public tenant — with no
 * cleanup or audit (H1 round 3 P1). `DELETED` is treated as absent; `LOCKED`/`SUSPENDED`/`INITIAL`/unknown are also
 * skipped, and the shell counts them separately from `skippedInactive`.
 */
export function backfillActionForState(state: string | null | undefined): BackfillStateAction {
  if (state === "USER_STATE_ACTIVE") return "copy";
  if (state === "USER_STATE_INACTIVE") return "skip-inactive";
  return "skip-other";
}
