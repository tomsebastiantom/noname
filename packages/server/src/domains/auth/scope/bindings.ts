import type { CursorPage } from "@noname/contracts";
import { type CursorCodec, pageFromRows } from "../../../kernel/http/pagination";
import {
  AUTH_SCOPE_AGENT_BINDINGS_CURSOR_KIND,
  AUTH_SCOPE_TEAM_BINDINGS_CURSOR_KIND,
  authScopeBindingsFingerprint,
  compareCursorPositions,
} from "../pagination";
import type { AuthPageWindow, CollectionAgentBinding, CollectionTeamBinding } from "../ports";
import type { ScopeDeps } from "./deps";
import {
  compareTeamKey,
  ensureCollectionExists,
  ensureTeamExists,
  readCandidateBatches,
  scopedId,
  slugOrThrow,
} from "./helpers";

function scopedAgentId(orgId: string, raw: string): string {
  const prefix = `${orgId}:`;
  const local = raw.startsWith(prefix) ? raw.slice(prefix.length) : raw;
  return scopedId(orgId, slugOrThrow(local, "agent"));
}

/** Tenant-local team slug from a Team subject id; a foreign subject is dropped. */
function orgLocalTeamId(orgId: string, raw: string): string | null {
  const prefix = `${orgId}:`;
  if (!raw.startsWith(prefix)) return null;
  const local = raw.slice(prefix.length);
  return local.length > 0 ? local : null;
}

interface TeamSlots {
  editors: boolean;
  publishers: boolean;
}

/**
 * Page cyclers for the two binding views. Both walk collections in the catalog's `(slug, id)`
 * keyset order and read Keto tuples only for the collections a page needs. A page starting inside
 * a collection processes that collection first (after its cursor team/agent) and then continues
 * with later collections; it never loads the tenant's whole collection or team catalog.
 */
interface CollectionCursor {
  slug: string;
  id: string | null;
}

async function walkCollections(
  deps: ScopeDeps,
  orgId: string,
  pageLimit: number,
  position: readonly string[] | null,
  visit: (
    collectionSlug: string,
    afterMember: string | null,
    pageFilled: () => boolean,
  ) => Promise<void>,
  pageFilled: () => boolean,
): Promise<void> {
  const cursorCollection = position?.[0] ?? null;
  const cursorMember = position?.[1] ?? null;

  if (cursorCollection !== null) {
    // The position is (collection, member); the collection row is still part of the page when the
    // cursor member was the last row of the previous page. Look it up by its candidate slug (two SQL
    // rows at most) instead of treating the cursor as a collection-only lower bound.
    const [cursorRow] = await deps.teams.listCollectionsPage(orgId, {
      limit: 1,
      afterSlug: null,
      slugs: [cursorCollection],
    });
    if (cursorRow) await visit(cursorCollection, cursorMember, pageFilled);
    if (pageFilled()) return;
    let after: CollectionCursor = { slug: cursorCollection, id: null };
    while (!pageFilled()) {
      const collectionRows = await deps.teams.listCollectionsPage(orgId, {
        limit: pageLimit,
        afterSlug: after.slug,
        afterId: after.id,
      });
      if (collectionRows.length === 0) return;
      for (const collection of collectionRows) {
        if (pageFilled()) return;
        await visit(collection.slug, null, pageFilled);
      }
      const last = collectionRows[collectionRows.length - 1];
      if (!last) return;
      after = { slug: last.slug, id: last.id };
      // `limit + 1` rows are returned only when the SQL keyset has another row; a shorter page is
      // the end of the tenant catalog.
      if (collectionRows.length <= pageLimit) return;
    }
    return;
  }

  let after: CollectionCursor | null = null;
  while (!pageFilled()) {
    const collectionRows = await deps.teams.listCollectionsPage(orgId, {
      limit: pageLimit,
      afterSlug: after?.slug ?? null,
      afterId: after?.id ?? null,
    });
    if (collectionRows.length === 0) return;
    for (const collection of collectionRows) {
      if (pageFilled()) return;
      await visit(collection.slug, null, pageFilled);
    }
    const last = collectionRows[collectionRows.length - 1];
    if (!last) return;
    after = { slug: last.slug, id: last.id };
    if (collectionRows.length <= pageLimit) return;
  }
}

async function readCollectionTeamBindingRows(
  deps: ScopeDeps,
  orgId: string,
  page: AuthPageWindow,
): Promise<CollectionTeamBinding[]> {
  const pageLimit = page.limit;
  const target = pageLimit + 1;
  const rows: CollectionTeamBinding[] = [];

  await walkCollections(
    deps,
    orgId,
    pageLimit,
    page.position,
    async (collectionSlug, afterMember, pageFilled) => {
      const tuples = await deps.tupleReader.listRelationTuples({
        namespace: "Collection",
        objectId: scopedId(orgId, collectionSlug),
      });
      const slotsByTeam = new Map<string, TeamSlots>();
      for (const tuple of tuples) {
        if (tuple.subject.type !== "Team") continue;
        const teamSlug = orgLocalTeamId(orgId, tuple.subject.id);
        if (!teamSlug) continue;
        const slots = slotsByTeam.get(teamSlug) ?? { editors: false, publishers: false };
        if (tuple.relation === "editors") slots.editors = true;
        if (tuple.relation === "publishers") slots.publishers = true;
        slotsByTeam.set(teamSlug, slots);
      }
      if (slotsByTeam.size === 0 || pageFilled()) return;
      const remaining = target - rows.length;
      const existing = await readCandidateBatches([...slotsByTeam.keys()], {
        queryLimit: Math.min(pageLimit, remaining),
        mergeCount: remaining,
        compare: compareTeamKey,
        read: (batch, limit) =>
          deps.teams.listTeamsPage(orgId, { limit, afterSlug: afterMember, slugs: batch }),
      });
      for (const team of existing) {
        if (rows.length >= target) return;
        const slots = slotsByTeam.get(team.slug);
        if (!slots) continue;
        rows.push({
          collection: collectionSlug,
          team: team.slug,
          editors: slots.editors,
          publishers: slots.publishers,
        });
      }
    },
    () => rows.length >= target,
  );

  return rows;
}

async function readCollectionAgentBindingRows(
  deps: ScopeDeps,
  orgId: string,
  page: AuthPageWindow,
): Promise<CollectionAgentBinding[]> {
  const pageLimit = page.limit;
  const target = pageLimit + 1;
  const rows: CollectionAgentBinding[] = [];
  const prefix = `${orgId}:`;

  await walkCollections(
    deps,
    orgId,
    pageLimit,
    page.position,
    async (collectionSlug, afterMember, pageFilled) => {
      const tuples = await deps.tupleReader.listRelationTuples({
        namespace: "Collection",
        objectId: scopedId(orgId, collectionSlug),
      });
      const agents = new Set<string>();
      for (const tuple of tuples) {
        if (tuple.subject.type !== "Agent" || tuple.relation !== "editors") continue;
        const agent = tuple.subject.id.startsWith(prefix)
          ? tuple.subject.id.slice(prefix.length)
          : tuple.subject.id;
        if (agent.length > 0) agents.add(agent);
      }
      if (agents.size === 0 || pageFilled()) return;
      const sorted = [...agents]
        .sort((left, right) => compareCursorPositions([left], [right]))
        .filter(
          (agent) => afterMember === null || compareCursorPositions([agent], [afterMember]) > 0,
        );
      const remaining = target - rows.length;
      for (const agent of sorted.slice(0, remaining)) {
        rows.push({ collection: collectionSlug, agent });
      }
    },
    () => rows.length >= target,
  );

  return rows;
}

export function createBindingOps(deps: ScopeDeps, cursorCodec: CursorCodec) {
  return {
    async listCollectionTeamBindingsPage(
      orgId: string,
      page: AuthPageWindow,
    ): Promise<CursorPage<CollectionTeamBinding>> {
      const rows = await readCollectionTeamBindingRows(deps, orgId, page);
      return pageFromRows(rows, page.limit, (row) => [row.collection, row.team], {
        codec: cursorCodec,
        kind: AUTH_SCOPE_TEAM_BINDINGS_CURSOR_KIND,
        fingerprint: authScopeBindingsFingerprint("team"),
      });
    },

    async listCollectionAgentBindingsPage(
      orgId: string,
      page: AuthPageWindow,
    ): Promise<CursorPage<CollectionAgentBinding>> {
      const rows = await readCollectionAgentBindingRows(deps, orgId, page);
      return pageFromRows(rows, page.limit, (row) => [row.collection, row.agent], {
        codec: cursorCodec,
        kind: AUTH_SCOPE_AGENT_BINDINGS_CURSOR_KIND,
        fingerprint: authScopeBindingsFingerprint("agent"),
      });
    },

    async unbindCollectionAgentEditors(
      orgId: string,
      collection: string,
      agentSlug: string,
    ): Promise<void> {
      const collectionSlug = slugOrThrow(collection, "collection");
      const agent = scopedAgentId(orgId, agentSlug);
      await ensureCollectionExists(deps.teams, orgId, collectionSlug);
      await deps.tupleWriter.revoke({
        namespace: "Collection",
        objectId: scopedId(orgId, collectionSlug),
        relation: "editors",
        subject: { type: "Agent", id: agent },
      });
    },

    async bindCollectionTeamEditors(
      orgId: string,
      collection: string,
      team: string,
    ): Promise<void> {
      const collectionSlug = slugOrThrow(collection, "collection");
      const teamSlug = slugOrThrow(team, "team");
      await ensureCollectionExists(deps.teams, orgId, collectionSlug);
      await ensureTeamExists(deps.teams, orgId, teamSlug);
      await deps.tupleWriter.grant({
        namespace: "Collection",
        objectId: scopedId(orgId, collectionSlug),
        relation: "editors",
        subject: { type: "Team", id: scopedId(orgId, teamSlug), relation: "editors" },
      });
    },

    async bindCollectionTeamPublishers(
      orgId: string,
      collection: string,
      team: string,
    ): Promise<void> {
      const collectionSlug = slugOrThrow(collection, "collection");
      const teamSlug = slugOrThrow(team, "team");
      await ensureCollectionExists(deps.teams, orgId, collectionSlug);
      await ensureTeamExists(deps.teams, orgId, teamSlug);
      await deps.tupleWriter.grant({
        namespace: "Collection",
        objectId: scopedId(orgId, collectionSlug),
        relation: "publishers",
        subject: { type: "Team", id: scopedId(orgId, teamSlug), relation: "publishers" },
      });
    },

    async unbindCollectionTeamEditors(
      orgId: string,
      collection: string,
      team: string,
    ): Promise<void> {
      const collectionSlug = slugOrThrow(collection, "collection");
      const teamSlug = slugOrThrow(team, "team");
      await ensureCollectionExists(deps.teams, orgId, collectionSlug);
      await ensureTeamExists(deps.teams, orgId, teamSlug);
      await deps.tupleWriter.revoke({
        namespace: "Collection",
        objectId: scopedId(orgId, collectionSlug),
        relation: "editors",
        subject: { type: "Team", id: scopedId(orgId, teamSlug), relation: "editors" },
      });
    },

    async unbindCollectionTeamPublishers(
      orgId: string,
      collection: string,
      team: string,
    ): Promise<void> {
      const collectionSlug = slugOrThrow(collection, "collection");
      const teamSlug = slugOrThrow(team, "team");
      await ensureCollectionExists(deps.teams, orgId, collectionSlug);
      await ensureTeamExists(deps.teams, orgId, teamSlug);
      await deps.tupleWriter.revoke({
        namespace: "Collection",
        objectId: scopedId(orgId, collectionSlug),
        relation: "publishers",
        subject: { type: "Team", id: scopedId(orgId, teamSlug), relation: "publishers" },
      });
    },
  };
}
