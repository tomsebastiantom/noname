import type { CursorPage, TeamUserAccessEntry } from "@noname/contracts";
import type { RelationTuple } from "../../../kernel/auth/ports";
import type { DocumentDTO } from "../../../kernel/documents/ports";
import type { CursorCodec } from "../../../kernel/http/pagination";
import { mapWithConcurrency } from "../../../platform/concurrency";
import {
  AUTH_USER_ACCESS_COLLECTION_RANK,
  AUTH_USER_ACCESS_CURSOR_KIND,
  AUTH_USER_ACCESS_DOCUMENT_RANK,
  AUTH_USER_ACCESS_TEAM_RANK,
  authUserAccessFingerprint,
  pageSortedRows,
} from "../pagination";
import type { AuthPageWindow } from "../ports";
import type { ScopeDeps } from "./deps";
import { scopedId } from "./helpers";

const ACCESS_RELATIONS = new Set(["editors", "publishers"]);
const TEAM_RELATIONS = ["editors", "publishers"] as const;

function userSubjectId(userId: string): string {
  return `User:${userId}`;
}

/** The tenant-local half of an org-scoped Keto object id, or null for another tenant's object. */
function orgLocalId(orgId: string, objectId: string): string | null {
  const prefix = `${orgId}:`;
  if (!objectId.startsWith(prefix)) return null;
  const local = objectId.slice(prefix.length);
  return local.length > 0 ? local : null;
}

function isDirectUserAccess(tuple: RelationTuple, userId: string): boolean {
  return (
    ACCESS_RELATIONS.has(tuple.relation) &&
    tuple.subject.type === "User" &&
    tuple.subject.id === userId
  );
}

/**
 * Teams this user belongs to. One Keto query by subject (`Team` with `subject_id=User:<id>`) replaces
 * listing every team and every teammate; only tuples for this tenant's teams that still exist in the
 * catalog become entries.
 */
async function loadMemberTeams(
  deps: ScopeDeps,
  orgId: string,
  userId: string,
): Promise<{ slug: string; label: string }[]> {
  const [tuples, catalog] = await Promise.all([
    deps.tupleReader.listRelationTuples({
      namespace: "Team",
      subjectId: userSubjectId(userId),
    }),
    deps.teams.listTeams(orgId),
  ]);
  const memberSlugs = new Set<string>();
  for (const tuple of tuples) {
    if (!isDirectUserAccess(tuple, userId)) continue;
    const slug = orgLocalId(orgId, tuple.objectId);
    if (slug) memberSlugs.add(slug);
  }
  return catalog.filter((team) => memberSlugs.has(team.slug));
}

/**
 * Folders bound to the user's teams. Reverse expansion follows the membership edge: for each member
 * team, query the `Collection` tuples whose subject set is that team (editors/publishers). The query
 * count is the number of teams the user belongs to, never the number of folders in the tenant; the
 * catalog is read once and only matches become entries.
 */
async function loadTeamBoundCollections(
  deps: ScopeDeps,
  orgId: string,
  memberTeams: readonly { slug: string }[],
): Promise<{ id: string; slug: string; label: string; parentId: string | null }[]> {
  if (memberTeams.length === 0) return [];
  const memberTeamIds = new Set(memberTeams.map((team) => scopedId(orgId, team.slug)));
  const [catalog, tuplesByTeam] = await Promise.all([
    deps.teams.listCollections(orgId),
    mapWithConcurrency(memberTeams, 10, async (team) => {
      const object = scopedId(orgId, team.slug);
      const tuples = await Promise.all(
        TEAM_RELATIONS.map((relation) =>
          deps.tupleReader.listRelationTuples({
            namespace: "Collection",
            subjectSet: { namespace: "Team", object, relation },
          }),
        ),
      );
      return tuples.flat();
    }),
  ]);
  const boundSlugs = new Set<string>();
  for (const tuple of tuplesByTeam.flat()) {
    if (!ACCESS_RELATIONS.has(tuple.relation)) continue;
    if (tuple.subject.type !== "Team" || !memberTeamIds.has(tuple.subject.id)) continue;
    if (!(tuple.subject.relation && ACCESS_RELATIONS.has(tuple.subject.relation))) continue;
    const slug = orgLocalId(orgId, tuple.objectId);
    if (slug) boundSlugs.add(slug);
  }
  return catalog.filter((collection) => boundSlugs.has(collection.slug));
}

function documentLabel(document: DocumentDTO): string {
  const title = document.data.title;
  if (typeof title === "string") {
    const trimmed = title.trim();
    if (trimmed.length > 0) return trimmed;
  }
  return document.key;
}

/**
 * Documents granted directly to the user. One Keto query by subject (`Document` with
 * `subject_id=User:<id>`) returns every direct grant, any relation; only the tenant's `editors` /
 * `publishers` tuples count. The documents are then loaded in one batch query — never one lookup per
 * document — and a grant whose document no longer exists (or belongs to another tenant) is omitted.
 */
async function loadDirectDocuments(
  deps: ScopeDeps,
  orgId: string,
  userId: string,
): Promise<TeamUserAccessEntry[]> {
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
  const ids = [...documentIds].sort();
  if (ids.length === 0) return [];
  const rows = await deps.storage.findDocumentsByIds(orgId, ids);
  const byId = new Map<string, DocumentDTO>();
  for (const row of rows) {
    if (row.orgId !== orgId || row.environment !== "live") continue;
    byId.set(row.id, row);
  }
  return ids.flatMap((id) => {
    const row = byId.get(id);
    return row
      ? [
          {
            kind: "document" as const,
            id: row.id,
            slug: row.key,
            label: documentLabel(row),
          },
        ]
      : [];
  });
}

function userAccessPosition(entry: TeamUserAccessEntry): readonly string[] {
  if (entry.kind === "team") return [AUTH_USER_ACCESS_TEAM_RANK, entry.slug];
  if (entry.kind === "collection") return [AUTH_USER_ACCESS_COLLECTION_RANK, entry.slug];
  // Direct documents can share a key across types; the document id makes the order total.
  return [AUTH_USER_ACCESS_DOCUMENT_RANK, entry.slug, entry.id ?? entry.slug];
}

/**
 * A person's read-only content-access summary, as one stable keyed stream.
 *
 * It is a subject→object reverse read of the same authoritative Keto tuples the scope page writes:
 * one query for the user's Team memberships, one reverse expansion per member team for the
 * Collection bindings that team holds, and one query for direct Document grants. The catalog is
 * read to resolve slugs to labels, and direct documents are fetched in one batched storage read.
 *
 * Ordered teams first, collections second, then directly granted documents, each by `slug` (documents
 * break ties by id). The cursor carries the ranked kind plus slug and binds the target userId so one
 * person's position cannot be replayed against another person's summary.
 */
export function createUserAccessOps(deps: ScopeDeps, cursorCodec: CursorCodec) {
  return {
    async listUserAccessPage(
      orgId: string,
      userId: string,
      page: AuthPageWindow,
    ): Promise<CursorPage<TeamUserAccessEntry>> {
      const memberTeams = await loadMemberTeams(deps, orgId, userId);
      const [collections, documents] = await Promise.all([
        loadTeamBoundCollections(deps, orgId, memberTeams),
        loadDirectDocuments(deps, orgId, userId),
      ]);

      const entries: TeamUserAccessEntry[] = [
        ...memberTeams.map((team) => ({
          kind: "team" as const,
          slug: team.slug,
          label: team.label,
        })),
        ...collections.map((collection) => ({
          kind: "collection" as const,
          id: collection.id,
          slug: collection.slug,
          label: collection.label,
          parentId: collection.parentId,
        })),
        ...documents,
      ];

      return pageSortedRows(entries, page, userAccessPosition, {
        codec: cursorCodec,
        kind: AUTH_USER_ACCESS_CURSOR_KIND,
        fingerprint: authUserAccessFingerprint(userId),
      });
    },
  };
}
