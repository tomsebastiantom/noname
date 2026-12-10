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
  /** Per-tenant page size (`--limit`; defaults to 1000 for staff, unbounded for `--all-members`). */
  limit: number;
  /** Per-tenant page start (`--offset`), so a truncated run is resumable instead of re-scanning the same slice. */
  offset: number;
  /** `--all-members`: enumerate every org member, not just current staff (covers ex-staff uploads). */
  allMembers: boolean;
  /** `--strict`: exit 1 when a mirrored pointer is mismatched/malformed (default only records them). */
  strict: boolean;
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

function parseOffset(raw: string): number | null {
  if (!/^\d+$/.test(raw)) return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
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
  let strict = false;
  let limitSpecified = false;
  let limit = DEFAULT_LIMIT;
  let offset = 0;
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

    if (arg === "--strict") {
      strict = true;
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
      limitSpecified = true;
      index += 1;
      continue;
    }

    if (arg.startsWith("--limit=")) {
      const parsed = parseLimit(arg.slice("--limit=".length).trim());
      if (parsed === null) return { ok: false, error: "--limit must be a positive integer" };
      limit = parsed;
      limitSpecified = true;
      continue;
    }

    if (arg === "--offset") {
      const value = valueAfter(argv, index);
      if (!value) return { ok: false, error: "--offset requires a non-negative integer" };
      const parsed = parseOffset(value);
      if (parsed === null) return { ok: false, error: "--offset must be a non-negative integer" };
      offset = parsed;
      index += 1;
      continue;
    }

    if (arg.startsWith("--offset=")) {
      const parsed = parseOffset(arg.slice("--offset=".length).trim());
      if (parsed === null) return { ok: false, error: "--offset must be a non-negative integer" };
      offset = parsed;
      continue;
    }

    return { ok: false, error: `unknown argument: ${arg}` };
  }

  // `--all-members` with no explicit limit must not silently strand ex-staff behind the default 1000: page the whole
  // member list. An explicit limit still truncates and prints the next offset.
  if (allMembers && !limitSpecified) limit = Number.MAX_SAFE_INTEGER;

  return {
    ok: true,
    args: { apply, orgIds: sawOrg ? orgIds : null, limit, offset, allMembers, strict },
  };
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

/**
 * A mirror row is only a pointer: copying it without checking the bytes would create a dangling local row. The
 * shell reads the object before either the dry-run count or the insert.
 */
export function backfillObjectAction(found: boolean): "copy" | "skip-missing" {
  return found ? "copy" : "skip-missing";
}

export type BackfillStateAction = "copy" | "skip-inactive" | "skip-other";

/**
 * Whether a roster member's pre-H1 avatar may be copied.
 *
 * Deactivation is the only offboarding state that must not be resurrected: `INACTIVE` accounts keep their metadata and
 * bytes after L60, so copying the pointer would make the photo fetchable again (anonymously in a public tenant) with no
 * cleanup/audit. A `LOCKED`/`SUSPENDED` staff member can return and has a legitimate pre-H1 avatar, so those are copied;
 * `DELETED` is absent, and `INITIAL`/`UNSPECIFIED`/unknown have no avatar to restore and are skipped.
 */
export function backfillActionForState(state: string | null | undefined): BackfillStateAction {
  if (state === "USER_STATE_INACTIVE") return "skip-inactive";
  if (
    state === "USER_STATE_ACTIVE" ||
    state === "USER_STATE_LOCKED" ||
    state === "USER_STATE_SUSPENDED"
  ) {
    return "copy";
  }
  return "skip-other";
}
