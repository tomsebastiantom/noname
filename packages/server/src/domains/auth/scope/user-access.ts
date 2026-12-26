import type { CursorPage, TeamUserAccessEntry } from "@noname/contracts";
import type { RelationTuple } from "../../../kernel/auth/ports";
import type { DocumentPageRow } from "../../../kernel/documents/ports";
import type {
  ContentCollectionScopeRow,
  ContentTeamScopeRow,
} from "../../../kernel/documents/ports/content-scope";
import { type CursorCodec, pageFromRows } from "../../../kernel/http/pagination";
import { mapWithConcurrency } from "../../../platform/concurrency";
import {
  AUTH_USER_ACCESS_COLLECTION_RANK,
  AUTH_USER_ACCESS_CURSOR_KIND,
  AUTH_USER_ACCESS_DOCUMENT_RANK,
  AUTH_USER_ACCESS_TEAM_RANK,
  assertUserAccessCursorPosition,
  authUserAccessFingerprint,
} from "../pagination";
import type { AuthPageWindow } from "../ports";
import type { ScopeDeps } from "./deps";
import {
  compareCollectionKey,
  compareDocumentKey,
  compareTeamKey,
  readCandidateBatches,
  scopedId,
} from "./helpers";

const ACCESS_RELATIONS = new Set(["editors", "publishers"]);
const TEAM_RELATIONS = ["editors", "publishers"] as const;

interface MemberSlots {
  editors: boolean;
  publishers: boolean;
}

function userSubjectId(userId: string): string {
  return `User:${userId}`;
}

/** The tenant-local half of an org-scoped Keto object id, or null for another tenant's object. */
function orgLocalId(orgId: string, objectId: string): string | null {
  const prefix = `${orgId}:`;
  if (!objectId.startsWith(prefix)) return null;
  const local = objectId.slice(prefix.length);
  if (local.length === 0 || local.includes(":")) return null;
  return local;
}

function isDirectUserAccess(tuple: RelationTuple, userId: string): boolean {
  return (
    ACCESS_RELATIONS.has(tuple.relation) &&
    tuple.subject.type === "User" &&
    tuple.subject.id === userId
  );
}

/**
 * The user's team memberships from one Keto subject query, keeping which slot (`editors` /
 * `publishers`) each membership holds. This is only the candidate set: labels and existence come
 * from the keyset catalog read, and a membership whose team was deleted simply resolves to no row.
 */
async function loadMemberSlots(
  deps: ScopeDeps,
  orgId: string,
  userId: string,
): Promise<Map<string, MemberSlots>> {
  const tuples = await deps.tupleReader.listRelationTuples({
    namespace: "Team",
    subjectId: userSubjectId(userId),
  });
  const slotsBySlug = new Map<string, MemberSlots>();
  for (const tuple of tuples) {
    if (!isDirectUserAccess(tuple, userId)) continue;
    const slug = orgLocalId(orgId, tuple.objectId);
    if (!slug) continue;
    const slots = slotsBySlug.get(slug) ?? { editors: false, publishers: false };
    if (tuple.relation === "editors") slots.editors = true;
    else slots.publishers = true;
    slotsBySlug.set(slug, slots);
  }
  return slotsBySlug;
}

/**
 * Folders reachable through the user's team memberships. Reverse expansion follows each membership
 * edge with its own slot: `Collection#editors` expands `Team#editors` and `Collection#publishers`
 * expands `Team#publishers` (OPL), so a publisher-only member never picks up an editors-bound folder.
 * One query per (member team, slot held), bounded by the user's own memberships; the result is a
 * candidate slug set for the SQL keyset reader, not a catalog scan.
 */
async function loadBoundCollectionSlugs(
  deps: ScopeDeps,
  orgId: string,
  slotsBySlug: ReadonlyMap<string, MemberSlots>,
): Promise<Set<string>> {
  const queries = [...slotsBySlug.entries()].flatMap(([slug, slots]) => {
    const object = scopedId(orgId, slug);
    return TEAM_RELATIONS.filter((relation) => slots[relation]).map((relation) => ({
      object,
      relation,
    }));
  });
  if (queries.length === 0) return new Set();

  const tuplesByQuery = await mapWithConcurrency(queries, 10, (query) =>
    deps.tupleReader.listRelationTuples({
      namespace: "Collection",
      relation: query.relation,
      subjectSet: { namespace: "Team", object: query.object, relation: query.relation },
    }),
  );
  const boundSlugs = new Set<string>();
  for (const tuple of tuplesByQuery.flat()) {
    if (!ACCESS_RELATIONS.has(tuple.relation)) continue;
    if (tuple.subject.type !== "Team") continue;
    const relation = tuple.subject.relation;
    if (relation !== tuple.relation || !relation || !ACCESS_RELATIONS.has(relation)) continue;
    const teamSlug = orgLocalId(orgId, tuple.subject.id);
    if (!teamSlug) continue;
    const slots = slotsBySlug.get(teamSlug);
    if (!slots) continue;
    if (relation === "editors" && !slots.editors) continue;
    if (relation === "publishers" && !slots.publishers) continue;
    const slug = orgLocalId(orgId, tuple.objectId);
    if (slug) boundSlugs.add(slug);
  }
  return boundSlugs;
}

async function loadDirectDocumentIds(
  deps: ScopeDeps,
  orgId: string,
  userId: string,
): Promise<string[]> {
  const tuples = await deps.tupleReader.listRelationTuples({
    namespace: "Document",
    subjectId: userSubjectId(userId),
  });
  const documentIds = new Set<string>();
  for (const tuple of tuples) {
    if (!isDirectUserAccess(tuple, userId)) continue;
    const id = orgLocalId(orgId, tuple.objectId);
    if (id) documentIds.add(id);
  }
  return [...documentIds].sort();
}

function documentLabel(row: DocumentPageRow): string {
  const title = row.title?.trim();
  return title && title.length > 0 ? title : row.key;
}

function readTeamCandidates(
  deps: ScopeDeps,
  orgId: string,
  candidates: readonly string[],
  afterSlug: string | null,
  queryLimit: number,
  mergeCount: number,
): Promise<ContentTeamScopeRow[]> {
  return readCandidateBatches(candidates, {
    queryLimit,
    mergeCount,
    compare: compareTeamKey,
    read: (batch, limit) => deps.teams.listTeamsPage(orgId, { limit, afterSlug, slugs: batch }),
  });
}

function readCollectionCandidates(
  deps: ScopeDeps,
  orgId: string,
  candidates: readonly string[],
  afterSlug: string | null,
  queryLimit: number,
  mergeCount: number,
): Promise<ContentCollectionScopeRow[]> {
  return readCandidateBatches(candidates, {
    queryLimit,
    mergeCount,
    compare: compareCollectionKey,
    read: (batch, limit) =>
      deps.teams.listCollectionsPage(orgId, {
        limit,
        afterSlug,
        afterId: null,
        slugs: batch,
      }),
  });
}

function readDocumentCandidates(
  deps: ScopeDeps,
  orgId: string,
  candidates: readonly string[],
  after: { key: string; id: string } | null,
  queryLimit: number,
  mergeCount: number,
): Promise<DocumentPageRow[]> {
  return readCandidateBatches(candidates, {
    queryLimit,
    mergeCount,
    compare: compareDocumentKey,
    read: (batch, limit) =>
      deps.storage.findDocumentsPage(orgId, batch, {
        limit,
        afterKey: after?.key ?? null,
        afterId: after?.id ?? null,
      }),
  });
}

function userAccessPosition(entry: TeamUserAccessEntry): readonly string[] {
  if (entry.kind === "team") return [AUTH_USER_ACCESS_TEAM_RANK, entry.slug];
  if (entry.kind === "collection") return [AUTH_USER_ACCESS_COLLECTION_RANK, entry.slug];
  // Direct documents can share a key across types; the document id makes the order total.
  return [AUTH_USER_ACCESS_DOCUMENT_RANK, entry.slug, entry.id];
}

/**
 * A person's read-only content-access summary, as one stable keyed stream.
 *
 * Keto is the grant authority: one subject query for the user's Team memberships, one reverse
 * expansion per held team slot for the Collection bindings that slot carries, and one subject query
 * for direct Document grants. Those queries produce candidate slug/id sets; the catalog and
 * document rows are then resolved by keyset SQL readers in fixed batches (at most 500 candidates),
 * each returning at most `limit + 1` rows after the cursor in cursor order. Only the current phase
 * needed to fill the page is read — a page that fills on teams never scans folders or documents.
 * Nothing here calls a full-list catalog read or the uncapped `findDocumentsByIds`.
 *
 * Ordered teams first, collections second, then directly granted documents, each by `key` (documents
 * break ties by id). The cursor carries the ranked kind plus key and binds the target userId so one
 * person's position cannot be replayed against another person's summary.
 */
export function createUserAccessOps(deps: ScopeDeps, cursorCodec: CursorCodec) {
  return {
    async listUserAccessPage(
      orgId: string,
      userId: string,
      page: AuthPageWindow,
    ): Promise<CursorPage<TeamUserAccessEntry>> {
      const pageLimit = page.limit;
      const target = pageLimit + 1;
      const position =
        page.position === null ? null : assertUserAccessCursorPosition(page.position);
      const rank = position?.[0] ?? null;
      const entries: TeamUserAccessEntry[] = [];

      let slotsBySlug: Map<string, MemberSlots> | null = null;
      if (rank === null || rank === AUTH_USER_ACCESS_TEAM_RANK) {
        slotsBySlug = await loadMemberSlots(deps, orgId, userId);
        const remaining = target - entries.length;
        if (slotsBySlug.size > 0 && remaining > 0) {
          const rows = await readTeamCandidates(
            deps,
            orgId,
            [...slotsBySlug.keys()],
            rank === AUTH_USER_ACCESS_TEAM_RANK ? (position?.[1] ?? null) : null,
            Math.min(pageLimit, remaining),
            remaining,
          );
          for (const row of rows) {
            if (entries.length >= target) break;
            if (!slotsBySlug.has(row.slug)) continue;
            entries.push({ kind: "team", slug: row.slug, label: row.label });
          }
        }
      }

      // A cursor at the collection rank still needs the Keto membership set to expand team→folder
      // edges; it just does not return team rows.
      if (slotsBySlug === null && rank === AUTH_USER_ACCESS_COLLECTION_RANK) {
        slotsBySlug = await loadMemberSlots(deps, orgId, userId);
      }

      if (
        (rank === null ||
          rank === AUTH_USER_ACCESS_TEAM_RANK ||
          rank === AUTH_USER_ACCESS_COLLECTION_RANK) &&
        entries.length < target &&
        slotsBySlug &&
        slotsBySlug.size > 0
      ) {
        const boundSlugs = await loadBoundCollectionSlugs(deps, orgId, slotsBySlug);
        const remaining = target - entries.length;
        if (boundSlugs.size > 0 && remaining > 0) {
          const rows = await readCollectionCandidates(
            deps,
            orgId,
            [...boundSlugs],
            rank === AUTH_USER_ACCESS_COLLECTION_RANK ? (position?.[1] ?? null) : null,
            Math.min(pageLimit, remaining),
            remaining,
          );
          for (const row of rows) {
            if (entries.length >= target) break;
            entries.push({
              kind: "collection",
              id: row.id,
              slug: row.slug,
              label: row.label,
              parentId: row.parentId,
            });
          }
        }
      }

      if (entries.length < target) {
        const documentIds = await loadDirectDocumentIds(deps, orgId, userId);
        const remaining = target - entries.length;
        if (documentIds.length > 0 && remaining > 0) {
          const after =
            rank === AUTH_USER_ACCESS_DOCUMENT_RANK
              ? { key: position?.[1] ?? "", id: position?.[2] ?? "" }
              : null;
          const rows = await readDocumentCandidates(
            deps,
            orgId,
            documentIds,
            after && after.key.length > 0 && after.id.length > 0 ? after : null,
            Math.min(pageLimit, remaining),
            remaining,
          );
          for (const row of rows) {
            if (entries.length >= target) break;
            entries.push({
              kind: "document",
              id: row.id,
              slug: row.key,
              label: documentLabel(row),
            });
          }
        }
      }

      return pageFromRows(entries, pageLimit, userAccessPosition, {
        codec: cursorCodec,
        kind: AUTH_USER_ACCESS_CURSOR_KIND,
        fingerprint: authUserAccessFingerprint(userId),
      });
    },
  };
}
