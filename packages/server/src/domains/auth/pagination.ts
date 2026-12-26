import type { CursorPage } from "@noname/contracts";
import {
  type CursorCodec,
  type CursorPosition,
  type CursorValue,
  InvalidCursorError,
  lazyCursorCodecFromEnv,
  type PageBuilderOptions,
  pageCursorFingerprint,
  pageFromRows,
} from "../../kernel/http/pagination";

/**
 * Cursor bindings for the tenant auth collections.
 *
 * The identity roster and the Keto-backed scope lists are still fetched from their authoritative
 * stores as a complete set (ZITADEL has no keyset API and Keto only exposes offset page tokens).
 * The service therefore applies the same stable, explicit keyset order and position cut in memory:
 * the client never loops pages, pages cannot be silently clipped, and a cursor can never be replayed
 * against another team, document, user or endpoint.
 */
export const AUTH_TEAM_USERS_CURSOR_KIND = "auth.team.users";
export const AUTH_SCOPE_COLLECTIONS_CURSOR_KIND = "auth.scope.collections";
export const AUTH_SCOPE_TEAMS_CURSOR_KIND = "auth.scope.teams";
export const AUTH_SCOPE_TEAM_BINDINGS_CURSOR_KIND = "auth.scope.team-bindings";
export const AUTH_SCOPE_AGENT_BINDINGS_CURSOR_KIND = "auth.scope.agent-bindings";
export const AUTH_TEAM_MEMBERS_CURSOR_KIND = "auth.scope.team-members";
export const AUTH_DOCUMENT_EDITORS_CURSOR_KIND = "auth.scope.document-editors";
export const AUTH_DOCUMENT_PUBLISHERS_CURSOR_KIND = "auth.scope.document-publishers";
export const AUTH_USER_ACCESS_CURSOR_KIND = "auth.scope.user-access";

export const AUTH_TEAM_USERS_SORT = "userId:asc";
/**
 * Scope catalog/binding cursors sort strings by PostgreSQL `COLLATE "C"` (UTF-8 byte order), not
 * by the old UTF-16 code-unit order. The `:C` marker is part of the descriptor, so its fingerprint
 * changed and pre-change cursors are refused as `wrong_query` instead of replayed at an order
 * boundary that no longer exists (astral/high-BMP slugs differ between the two orders).
 */
export const AUTH_SCOPE_COLLECTIONS_SORT = "slug:C:asc,id:asc";
export const AUTH_SCOPE_TEAMS_SORT = "slug:C:asc";
export const AUTH_SCOPE_TEAM_BINDINGS_SORT = "collection:C:asc,team:C:asc";
export const AUTH_SCOPE_AGENT_BINDINGS_SORT = "collection:C:asc,agent:C:asc";
export const AUTH_TEAM_MEMBERS_SORT = "userId:asc";
export const AUTH_DOCUMENT_MEMBERS_SORT = "id:asc";
/**
 * Ranked kind order: teams first, then collections, then direct documents, each by slug in SQL
 * `COLLATE "C"` order; direct documents break a slug tie by id. The `:C` marker records the order
 * change, so old access-summary cursors are refused as `wrong_query` rather than replayed at the
 * wrong boundary.
 */
export const AUTH_USER_ACCESS_SORT = "kind-rank:asc,slug:C:asc,id:asc";
export const AUTH_USER_ACCESS_TEAM_RANK = "0";
export const AUTH_USER_ACCESS_COLLECTION_RANK = "1";
export const AUTH_USER_ACCESS_DOCUMENT_RANK = "2";

export function authTeamUsersFingerprint(q?: string | null): string {
  const search = normalizeAuthListSearch(q);
  return pageCursorFingerprint({
    filters: search ? { q: search } : {},
    sort: AUTH_TEAM_USERS_SORT,
  });
}

/**
 * Canonical form of an auth list search term: trimmed and lowercased. Filtering and the cursor
 * fingerprint must both use this one value, or the same search typed with different casing issues a
 * cursor that its own next request refuses as `wrong_query`.
 */
export function normalizeAuthListSearch(q: string | null | undefined): string {
  return q?.trim().toLowerCase() ?? "";
}

export function authScopeCatalogFingerprint(
  kind: "collections" | "teams",
  q?: string | null,
): string {
  const search = normalizeAuthListSearch(q) || null;
  return pageCursorFingerprint({
    filters: kind === "collections" && search ? { q: search } : {},
    sort: kind === "collections" ? AUTH_SCOPE_COLLECTIONS_SORT : AUTH_SCOPE_TEAMS_SORT,
  });
}

export function authScopeBindingsFingerprint(kind: "team" | "agent"): string {
  return pageCursorFingerprint({
    filters: {},
    sort: kind === "team" ? AUTH_SCOPE_TEAM_BINDINGS_SORT : AUTH_SCOPE_AGENT_BINDINGS_SORT,
  });
}

export function authTeamMembersFingerprint(team: string): string {
  return pageCursorFingerprint({
    filters: { team },
    sort: AUTH_TEAM_MEMBERS_SORT,
  });
}

export function authDocumentMembersFingerprint(
  slot: "editors" | "publishers",
  documentId: string,
): string {
  return pageCursorFingerprint({
    filters: { documentId, slot },
    sort: AUTH_DOCUMENT_MEMBERS_SORT,
  });
}

export function authUserAccessFingerprint(userId: string): string {
  return pageCursorFingerprint({
    filters: { userId },
    sort: AUTH_USER_ACCESS_SORT,
  });
}

/** A fresh deployment codec for one auth consumer; tests inject a fixed-key codec instead. */
export function authCursorCodec(): CursorCodec {
  return lazyCursorCodecFromEnv();
}

function assertStringPosition(raw: readonly unknown[], length: number): readonly string[] {
  if (
    raw.length !== length ||
    raw.some((part) => typeof part !== "string" || part.length === 0 || part.length > 1024)
  ) {
    throw new InvalidCursorError("malformed");
  }
  return raw as readonly string[];
}

export function assertTeamUserCursorPosition(raw: CursorPosition): readonly string[] {
  return assertStringPosition(raw, 1);
}

export function assertCollectionCursorPosition(raw: CursorPosition): readonly string[] {
  return assertStringPosition(raw, 2);
}

export function assertTeamCursorPosition(raw: CursorPosition): readonly string[] {
  return assertStringPosition(raw, 1);
}

export function assertScopeBindingCursorPosition(raw: CursorPosition): readonly string[] {
  return assertStringPosition(raw, 2);
}

export function assertTeamMemberCursorPosition(raw: CursorPosition): readonly string[] {
  return assertStringPosition(raw, 1);
}

export function assertDocumentMemberCursorPosition(raw: CursorPosition): readonly string[] {
  return assertStringPosition(raw, 1);
}

export function assertUserAccessCursorPosition(raw: CursorPosition): readonly string[] {
  if (raw.length === 3) {
    const position = assertStringPosition(raw, 3);
    if (position[0] !== AUTH_USER_ACCESS_DOCUMENT_RANK) {
      throw new InvalidCursorError("malformed");
    }
    return position;
  }
  const position = assertStringPosition(raw, 2);
  if (
    position[0] !== AUTH_USER_ACCESS_TEAM_RANK &&
    position[0] !== AUTH_USER_ACCESS_COLLECTION_RANK
  ) {
    throw new InvalidCursorError("malformed");
  }
  return position;
}

function compareValue(a: CursorValue, b: CursorValue): number {
  if (a === b) return 0;
  if (typeof a === "number" && typeof b === "number") return a < b ? -1 : 1;
  return String(a) < String(b) ? -1 : 1;
}

export function compareCursorPositions(
  left: readonly CursorValue[],
  right: readonly CursorValue[],
): number {
  const length = Math.min(left.length, right.length);
  for (let i = 0; i < length; i += 1) {
    const compared = compareValue(left[i] ?? null, right[i] ?? null);
    if (compared !== 0) return compared;
  }
  return left.length - right.length;
}

/**
 * Sort the authoritative set by its declared key, apply the exclusive keyset position and build the
 * page from at most `limit + 1` rows. Sorting uses one deterministic byte-order comparison, not the
 * host locale, so every replica (and the client walk) sees the same total order.
 */
export function pageSortedRows<T>(
  rows: readonly T[],
  page: { limit: number; position: readonly string[] | null },
  positionOf: (row: T) => readonly string[],
  options: PageBuilderOptions,
): CursorPage<T> {
  const sorted = rows
    .slice()
    .sort((left, right) => compareCursorPositions(positionOf(left), positionOf(right)));
  const after =
    page.position === null
      ? sorted
      : sorted.filter((row) => compareCursorPositions(positionOf(row), page.position!) > 0);
  return pageFromRows(after.slice(0, page.limit + 1), page.limit, positionOf, options);
}
