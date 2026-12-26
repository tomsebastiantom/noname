import { canJoinTeamEditorSlot, canJoinTeamPublisherSlot, type StaffRole } from "@noname/auth";
import type { AuthorizationPort, RelationTuple } from "../../../kernel/auth/ports";
import { scopedId } from "../../../kernel/auth/scoped-id";
import type { DocumentStorage } from "../../../kernel/documents/ports";
import type { ContentTeamScopePort } from "../../../kernel/documents/ports/content-scope";
import { NotFoundError, ValidationError } from "../../../kernel/errors/domain-error";
import { mapWithConcurrency } from "../../../platform/concurrency";
import { normalizeCollectionSlug } from "../../documents/shared/document-collection";

/** Upper bound for one candidate `IN (...)` / `ANY` list sent to SQL (the summary's Keto result is chunked). */
export const SCOPE_CANDIDATE_BATCH_SIZE = 500;

export function chunked<T>(items: readonly T[], size: number): T[][] {
  if (size < 1) throw new RangeError("chunk size must be positive");
  const chunks: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size));
  }
  return chunks;
}

/**
 * Read a candidate set through a keyset reader in fixed batches and merge each batch's leading
 * rows into the global leading rows. The reader returns rows already in cursor order after the
 * position with SQL `LIMIT queryLimit + 1`, so a globally-leading row is always in its batch's
 * returned prefix; taking the first `mergeCount` of the union is exact.
 */
export async function readCandidateBatches<T>(
  candidates: readonly string[],
  options: {
    queryLimit: number;
    mergeCount: number;
    compare: (left: T, right: T) => number;
    read: (batch: readonly string[], limit: number) => Promise<T[]>;
  },
): Promise<T[]> {
  const { queryLimit, mergeCount, compare, read } = options;
  if (candidates.length === 0 || mergeCount <= 0 || queryLimit <= 0) return [];
  const batches = chunked(candidates, SCOPE_CANDIDATE_BATCH_SIZE);
  const lists = await mapWithConcurrency(batches, 8, (batch) => read(batch, queryLimit));
  const merged = lists.flat();
  merged.sort(compare);
  return merged.slice(0, mergeCount);
}

/**
 * UTF-8 byte order, the exact order PostgreSQL's `COLLATE "C"` uses. The SQL-backed catalog and
 * document readers sort with that collation, so merges between candidate batches must use the same
 * comparison — the shared in-memory cursor comparator is UTF-16 code-unit order and differs from C
 * for astral characters. All values compared here are strings.
 */
export function compareSqlText(left: string, right: string): number {
  return Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8"));
}

export function compareTeamKey(left: { slug: string }, right: { slug: string }): number {
  return compareSqlText(left.slug, right.slug);
}

export function compareCollectionKey(
  left: { slug: string; id: string },
  right: { slug: string; id: string },
): number {
  const bySlug = compareSqlText(left.slug, right.slug);
  return bySlug !== 0 ? bySlug : compareSqlText(left.id, right.id);
}

export function compareDocumentKey(
  left: { key: string; id: string },
  right: { key: string; id: string },
): number {
  const byKey = compareSqlText(left.key, right.key);
  return byKey !== 0 ? byKey : compareSqlText(left.id, right.id);
}

/** Revokes are independent Keto writes on different tuples — fan them out instead of awaiting
 * one at a time, so removing a user/team from a large collection is O(1) round-trips in wall
 * time rather than O(tuples) sequential HTTP calls to Keto. */
export async function revokeTuples(
  tupleWriter: Pick<AuthorizationPort, "revoke">,
  tuples: RelationTuple[],
): Promise<void> {
  await Promise.all(tuples.map((tuple) => tupleWriter.revoke(tuple)));
}

export { scopedId };

export async function revokeAllCollectionTuples(
  tupleReader: Pick<AuthorizationPort, "listRelationTuples">,
  tupleWriter: Pick<AuthorizationPort, "revoke">,
  orgId: string,
  collectionSlug: string,
): Promise<void> {
  const tuples = await tupleReader.listRelationTuples({
    namespace: "Collection",
    objectId: scopedId(orgId, collectionSlug),
  });
  await revokeTuples(tupleWriter, tuples);
}

export async function revokeAllTeamTuples(
  tupleReader: Pick<AuthorizationPort, "listRelationTuples">,
  tupleWriter: Pick<AuthorizationPort, "revoke">,
  orgId: string,
  teamSlug: string,
): Promise<void> {
  const scoped = scopedId(orgId, teamSlug);
  for (const relation of ["editors", "publishers"] as const) {
    const members = await tupleReader.listRelationTuples({
      namespace: "Team",
      objectId: scoped,
      relation,
    });
    await revokeTuples(tupleWriter, members);

    const collectionBindings = await tupleReader.listRelationTuples({
      namespace: "Collection",
      subjectSet: { namespace: "Team", object: scoped, relation },
    });
    await revokeTuples(tupleWriter, collectionBindings);
  }
}

export async function requireDocumentInOrg(
  storage: Pick<DocumentStorage, "findDocumentById">,
  orgId: string,
  documentId: string,
): Promise<void> {
  const doc = await storage.findDocumentById(orgId, documentId);
  if (!doc || doc.orgId !== orgId) {
    throw new NotFoundError("Document", documentId);
  }
}

export function slugOrThrow(raw: string, label: string): string {
  const slug = normalizeCollectionSlug(raw);
  if (!slug) throw new ValidationError(label, "Invalid slug");
  if (slug.includes(":")) {
    throw new ValidationError(label, "Slug may not contain ':'");
  }
  return slug;
}

export async function assertTeamSlotRole(
  resolveUserStaffRole: (orgId: string, userId: string) => Promise<StaffRole | null>,
  orgId: string,
  userId: string,
  slot: "editors" | "publishers",
): Promise<void> {
  const role = await resolveUserStaffRole(orgId, userId);
  if (!role) {
    throw new ValidationError("userId", "User has no staff role in this org");
  }
  const allowed = slot === "editors" ? canJoinTeamEditorSlot(role) : canJoinTeamPublisherSlot(role);
  if (!allowed) {
    throw new ValidationError("userId", `ZITADEL role "${role}" cannot join team ${slot} slot`);
  }
}

export async function ensureCollectionExists(
  collections: ContentTeamScopePort,
  orgId: string,
  slug: string,
): Promise<{ id: string }> {
  const id = await collections.collectionIdBySlug(orgId, slug);
  if (id === null) throw new NotFoundError("Collection", slug);
  return { id };
}

export async function resolveParentSlug(
  collections: ContentTeamScopePort,
  orgId: string,
  parentId: string,
): Promise<string> {
  const slug = await collections.collectionSlugById(orgId, parentId);
  if (slug === null) throw new NotFoundError("Collection", parentId);
  return slug;
}

export async function ensureTeamExists(
  teams: ContentTeamScopePort,
  orgId: string,
  slug: string,
): Promise<void> {
  if (!(await teams.teamExists(orgId, slug))) throw new NotFoundError("Team", slug);
}
