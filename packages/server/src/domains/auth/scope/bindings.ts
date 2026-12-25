import type { CursorPage } from "@noname/contracts";
import type { CursorCodec } from "../../../kernel/http/pagination";
import { mapWithConcurrency } from "../../../platform/concurrency";
import {
  AUTH_SCOPE_AGENT_BINDINGS_CURSOR_KIND,
  AUTH_SCOPE_TEAM_BINDINGS_CURSOR_KIND,
  authScopeBindingsFingerprint,
  pageSortedRows,
} from "../pagination";
import type { AuthPageWindow, CollectionAgentBinding, CollectionTeamBinding } from "../ports";
import type { ScopeDeps } from "./deps";
import { ensureCollectionExists, ensureTeamExists, scopedId, slugOrThrow } from "./helpers";

function scopedAgentId(orgId: string, raw: string): string {
  const prefix = `${orgId}:`;
  const local = raw.startsWith(prefix) ? raw.slice(prefix.length) : raw;
  return scopedId(orgId, slugOrThrow(local, "agent"));
}

export async function loadCollectionTeamBindings(
  deps: ScopeDeps,
  orgId: string,
): Promise<CollectionTeamBinding[]> {
  const [collections, teams] = await Promise.all([
    deps.teams.listCollections(orgId),
    deps.teams.listTeams(orgId),
  ]);
  const teamSlugs = new Map(teams.map((row) => [scopedId(orgId, row.slug), row.slug]));
  const bindingMap = new Map<string, CollectionTeamBinding>();

  const allTuples = await mapWithConcurrency(collections, 10, (collection) =>
    deps.tupleReader.listRelationTuples({
      namespace: "Collection",
      objectId: scopedId(orgId, collection.slug),
    }),
  );
  for (let i = 0; i < collections.length; i++) {
    const collection = collections[i];
    if (!collection) continue;
    const tuples = allTuples[i] ?? [];
    for (const tuple of tuples) {
      if (tuple.subject.type !== "Team") continue;
      const team = teamSlugs.get(tuple.subject.id);
      if (!team) continue;
      const key = `${collection.slug}\0${team}`;
      let binding = bindingMap.get(key);
      if (!binding) {
        binding = {
          collection: collection.slug,
          team,
          editors: false,
          publishers: false,
        };
        bindingMap.set(key, binding);
      }
      if (tuple.relation === "editors") binding.editors = true;
      if (tuple.relation === "publishers") binding.publishers = true;
    }
  }

  return [...bindingMap.values()].sort((a, b) => {
    const byCollection = a.collection.localeCompare(b.collection);
    if (byCollection !== 0) return byCollection;
    return a.team.localeCompare(b.team);
  });
}

export async function loadCollectionAgentBindings(
  deps: ScopeDeps,
  orgId: string,
): Promise<CollectionAgentBinding[]> {
  const collections = await deps.teams.listCollections(orgId);
  const bindings: CollectionAgentBinding[] = [];

  const allTuples = await mapWithConcurrency(collections, 10, (collection) =>
    deps.tupleReader.listRelationTuples({
      namespace: "Collection",
      objectId: scopedId(orgId, collection.slug),
    }),
  );
  for (let i = 0; i < collections.length; i++) {
    const collection = collections[i];
    if (!collection) continue;
    const tuples = allTuples[i] ?? [];
    for (const tuple of tuples) {
      if (tuple.subject.type !== "Agent" || tuple.relation !== "editors") continue;
      const prefix = `${orgId}:`;
      const agent = tuple.subject.id.startsWith(prefix)
        ? tuple.subject.id.slice(prefix.length)
        : tuple.subject.id;
      bindings.push({ collection: collection.slug, agent });
    }
  }

  return bindings.sort((a, b) => {
    const byCollection = a.collection.localeCompare(b.collection);
    if (byCollection !== 0) return byCollection;
    return a.agent.localeCompare(b.agent);
  });
}

export function createBindingOps(deps: ScopeDeps, cursorCodec: CursorCodec) {
  return {
    async listCollectionTeamBindings(orgId: string): Promise<CollectionTeamBinding[]> {
      return loadCollectionTeamBindings(deps, orgId);
    },

    async listCollectionTeamBindingsPage(
      orgId: string,
      page: AuthPageWindow,
    ): Promise<CursorPage<CollectionTeamBinding>> {
      const rows = await loadCollectionTeamBindings(deps, orgId);
      return pageSortedRows(rows, page, (row) => [row.collection, row.team], {
        codec: cursorCodec,
        kind: AUTH_SCOPE_TEAM_BINDINGS_CURSOR_KIND,
        fingerprint: authScopeBindingsFingerprint("team"),
      });
    },

    async listCollectionAgentBindings(orgId: string): Promise<CollectionAgentBinding[]> {
      return loadCollectionAgentBindings(deps, orgId);
    },

    async listCollectionAgentBindingsPage(
      orgId: string,
      page: AuthPageWindow,
    ): Promise<CursorPage<CollectionAgentBinding>> {
      const rows = await loadCollectionAgentBindings(deps, orgId);
      return pageSortedRows(rows, page, (row) => [row.collection, row.agent], {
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
