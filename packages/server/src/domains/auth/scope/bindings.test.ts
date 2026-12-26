import { describe, expect, it, vi } from "vitest";
import type { RelationTuple, RelationTupleFilter } from "../../../kernel/auth/ports";
import type {
  ContentCollectionPageQuery,
  ContentCollectionScopeRow,
  ContentTeamPageQuery,
  ContentTeamScopePort,
  ContentTeamScopeRow,
} from "../../../kernel/documents/ports/content-scope";
import { createCursorCodec } from "../../../kernel/http/pagination";
import { createAuthorizationService } from "../authorization-service";
import {
  AUTH_SCOPE_AGENT_BINDINGS_CURSOR_KIND,
  AUTH_SCOPE_TEAM_BINDINGS_CURSOR_KIND,
  authScopeBindingsFingerprint,
} from "../pagination";
import type { ScopeDeps } from "./deps";
import { compareCollectionKey, compareTeamKey } from "./helpers";

const TEST_CURSOR_CODEC = createCursorCodec({
  keys: [{ version: "test", secret: "44".repeat(32) }],
});

const TEAM_BINDING = {
  kind: AUTH_SCOPE_TEAM_BINDINGS_CURSOR_KIND,
  fingerprint: authScopeBindingsFingerprint("team"),
};

const AGENT_BINDING = {
  kind: AUTH_SCOPE_AGENT_BINDINGS_CURSOR_KIND,
  fingerprint: authScopeBindingsFingerprint("agent"),
};

function collectionTeamBinding(
  orgId: string,
  collection: string,
  team: string,
  relation: "editors" | "publishers",
): RelationTuple {
  return {
    namespace: "Collection",
    objectId: `${orgId}:${collection}`,
    relation,
    subject: { type: "Team", id: `${orgId}:${team}`, relation },
  };
}

function collectionAgentBinding(orgId: string, collection: string, agent: string): RelationTuple {
  return {
    namespace: "Collection",
    objectId: `${orgId}:${collection}`,
    relation: "editors",
    subject: { type: "Agent", id: `${orgId}:${agent}` },
  };
}

function matches(tuple: RelationTuple, filter: RelationTupleFilter): boolean {
  if (tuple.namespace !== filter.namespace) return false;
  if (filter.objectId !== undefined && tuple.objectId !== filter.objectId) return false;
  if (filter.relation !== undefined && tuple.relation !== filter.relation) return false;
  if (filter.subjectId !== undefined) {
    if (tuple.subject.type !== "User" && tuple.subject.type !== "Agent") return false;
    if (`${tuple.subject.type}:${tuple.subject.id}` !== filter.subjectId) return false;
  }
  if (filter.subjectSet) {
    if (tuple.subject.type !== filter.subjectSet.namespace) return false;
    if (tuple.subject.id !== filter.subjectSet.object) return false;
    if ((tuple.subject.relation ?? "") !== filter.subjectSet.relation) return false;
  }
  return true;
}

type TeamRow = { slug: string; label: string };
type CollectionRow = { id: string; slug: string; label: string; parentId: string | null };

function bindingFixture(input: {
  teams?: TeamRow[];
  collections?: CollectionRow[];
  tuples: RelationTuple[];
}) {
  const teams = input.teams ?? [];
  const collections = input.collections ?? [];
  const listRelationTuples = vi.fn(async (filter: RelationTupleFilter) =>
    input.tuples.filter((tuple) => matches(tuple, filter)),
  );
  const listTeamsPage = vi.fn(
    async (_orgId: string, query: ContentTeamPageQuery): Promise<ContentTeamScopeRow[]> => {
      const candidates = query.slugs ? new Set(query.slugs) : null;
      return teams
        .filter((row) => !candidates || candidates.has(row.slug))
        .filter(
          (row) =>
            query.afterSlug === null ||
            compareTeamKey({ slug: row.slug }, { slug: query.afterSlug }) > 0,
        )
        .sort((left, right) => compareTeamKey(left, right))
        .slice(0, query.limit + 1)
        .map((row) => ({ ...row }));
    },
  );
  const listCollectionsPage = vi.fn(
    async (
      _orgId: string,
      query: ContentCollectionPageQuery,
    ): Promise<ContentCollectionScopeRow[]> => {
      const candidates = query.slugs ? new Set(query.slugs) : null;
      return collections
        .filter((row) => !candidates || candidates.has(row.slug))
        .filter((row) => {
          if (query.afterSlug === null) return true;
          if (query.afterId != null) {
            return (
              compareCollectionKey(
                { slug: row.slug, id: row.id },
                { slug: query.afterSlug, id: query.afterId },
              ) > 0
            );
          }
          return compareTeamKey({ slug: row.slug }, { slug: query.afterSlug }) > 0;
        })
        .sort((left, right) => compareCollectionKey(left, right))
        .slice(0, query.limit + 1)
        .map((row) => ({ ...row }));
    },
  );
  const legacyListTeams = vi.fn(async () => teams.map((row) => ({ ...row })));
  const legacyListCollections = vi.fn(async () => collections.map((row) => ({ ...row })));
  const teamsPort: ContentTeamScopePort & {
    listTeams: typeof legacyListTeams;
    listCollections: typeof legacyListCollections;
  } = {
    listTeamsPage,
    listCollectionsPage,
    upsertTeam: async () => undefined,
    deleteTeam: async () => undefined,
    teamExists: async (_orgId, slug) => teams.some((team) => team.slug === slug),
    collectionSlugById: async (_orgId, id) =>
      collections.find((collection) => collection.id === id)?.slug ?? null,
    collectionIdBySlug: async (_orgId, slug) =>
      collections.find((collection) => collection.slug === slug)?.id ?? null,
    upsertCollection: async () => undefined,
    countChildCollections: async () => 0,
    detachDocumentsFromCollection: async () => undefined,
    deleteCollection: async () => undefined,
    listTeams: legacyListTeams,
    listCollections: legacyListCollections,
  };
  const deps: ScopeDeps = {
    db: {} as never,
    storage: {} as never,
    tupleWriter: { grant: vi.fn(), revoke: vi.fn() },
    tupleReader: {
      listDirectUserEditors: vi.fn(async () => []),
      listDirectUserPublishers: vi.fn(async () => []),
      listRelationTuples,
    },
    resolveUserStaffRole: vi.fn(async () => null),
    teams: teamsPort,
  };
  return {
    deps,
    listRelationTuples,
    listTeamsPage,
    listCollectionsPage,
    legacyListTeams,
    legacyListCollections,
  };
}

describe("collection binding pages walk the SQL catalog keyset", () => {
  it("caps candidate team batches when one collection binds more than 500 teams", async () => {
    const teamCount = 1_200;
    const teams = Array.from({ length: teamCount }, (_, index) => ({
      slug: `team-${String(index).padStart(4, "0")}`,
      label: `Team ${index}`,
    }));
    const fixture = bindingFixture({
      tuples: teams.map((team) =>
        collectionTeamBinding("org-1", "marketing", team.slug, "editors"),
      ),
      teams,
      collections: [{ id: "col-1", slug: "marketing", label: "Marketing", parentId: null }],
    });
    const scope = createAuthorizationService(fixture.deps, { cursorCodec: TEST_CURSOR_CODEC });

    const page = await scope.listCollectionTeamBindingsPage("org-1", {
      limit: 10,
      position: null,
    });

    expect(page.items.map((item) => `${item.collection}:${item.team}`)).toEqual(
      Array.from({ length: 10 }, (_, index) => `marketing:team-${String(index).padStart(4, "0")}`),
    );
    expect(page.nextCursor).not.toBeNull();
    expect(TEST_CURSOR_CODEC.decode(page.nextCursor ?? "", TEAM_BINDING)).toEqual([
      "marketing",
      "team-0009",
    ]);

    const teamCalls = fixture.listTeamsPage.mock.calls;
    expect(teamCalls.length).toBe(Math.ceil(teamCount / 500));
    for (const [, query] of teamCalls) {
      expect(query.slugs?.length ?? 0).toBeLessThanOrEqual(500);
      expect(query.limit).toBeLessThanOrEqual(10);
      expect(query.afterSlug).toBeNull();
    }
    for (const [, query] of fixture.listCollectionsPage.mock.calls) {
      expect(query.limit).toBeLessThanOrEqual(10);
      expect(query.slugs).toBeUndefined();
    }
    expect(fixture.legacyListTeams).not.toHaveBeenCalled();
    expect(fixture.legacyListCollections).not.toHaveBeenCalled();
  });

  it("continues a binding page in the middle of a collection and across collections", async () => {
    const fixture = bindingFixture({
      teams: [
        { slug: "team-a", label: "Team A" },
        { slug: "team-b", label: "Team B" },
        { slug: "team-c", label: "Team C" },
      ],
      collections: [
        { id: "col-1", slug: "alpha", label: "Alpha", parentId: null },
        { id: "col-2", slug: "beta", label: "Beta", parentId: null },
      ],
      tuples: [
        collectionTeamBinding("org-1", "alpha", "team-b", "editors"),
        collectionTeamBinding("org-1", "alpha", "team-a", "publishers"),
        collectionTeamBinding("org-1", "alpha", "team-c", "editors"),
        collectionTeamBinding("org-1", "beta", "team-a", "editors"),
      ],
    });
    const scope = createAuthorizationService(fixture.deps, { cursorCodec: TEST_CURSOR_CODEC });

    const seen: string[] = [];
    let position: readonly string[] | null = null;
    for (let guard = 0; guard < 10; guard += 1) {
      const page = await scope.listCollectionTeamBindingsPage("org-1", {
        limit: 2,
        position,
      });
      seen.push(...page.items.map((item) => `${item.collection}:${item.team}`));
      if (!page.nextCursor) break;
      position = TEST_CURSOR_CODEC.decode<readonly string[]>(page.nextCursor, TEAM_BINDING);
    }

    expect(seen).toEqual(["alpha:team-a", "alpha:team-b", "alpha:team-c", "beta:team-a"]);
    // The final page filled with the last two rows and emitted no cursor, so the decoded position
    // is the one that opened that page.
    expect(position).toEqual(["alpha", "team-b"]);
    for (const [, query] of fixture.listCollectionsPage.mock.calls) {
      expect(query.limit).toBeLessThanOrEqual(2);
    }
    expect(fixture.legacyListTeams).not.toHaveBeenCalled();
    expect(fixture.legacyListCollections).not.toHaveBeenCalled();
  });

  it("skips an empty collection and continues after a deleted cursor collection", async () => {
    const collections = [
      { id: "col-1", slug: "alpha", label: "Alpha", parentId: null },
      { id: "col-2", slug: "beta", label: "Beta", parentId: null },
      { id: "col-3", slug: "gamma", label: "Gamma", parentId: null },
      { id: "col-4", slug: "delta", label: "Delta", parentId: null },
    ];
    const fixture = bindingFixture({
      teams: [{ slug: "team-a", label: "Team A" }],
      collections,
      tuples: [
        collectionTeamBinding("org-1", "gamma", "team-a", "editors"),
        collectionTeamBinding("org-1", "delta", "team-a", "publishers"),
      ],
    });
    const scope = createAuthorizationService(fixture.deps, { cursorCodec: TEST_CURSOR_CODEC });

    // The cursor names a collection that no longer exists. The reader continues at the next
    // catalog collection (beta has no binding, then delta does) without loading the whole catalog.
    const page = await scope.listCollectionTeamBindingsPage("org-1", {
      limit: 1,
      position: ["a-deleted", "team-a"],
    });
    expect(page.items).toEqual([
      { collection: "delta", team: "team-a", editors: false, publishers: true },
    ]);
    expect(page.nextCursor).not.toBeNull();
    expect(TEST_CURSOR_CODEC.decode(page.nextCursor ?? "", TEAM_BINDING)).toEqual([
      "delta",
      "team-a",
    ]);
    const next = await scope.listCollectionTeamBindingsPage("org-1", {
      limit: 1,
      position: ["delta", "team-a"],
    });
    expect(next.items).toEqual([
      { collection: "gamma", team: "team-a", editors: true, publishers: false },
    ]);
    expect(next.nextCursor).toBeNull();
  });

  it("pages agent bindings in collection order and continues mid-collection", async () => {
    const fixture = bindingFixture({
      collections: [
        { id: "col-1", slug: "alpha", label: "Alpha", parentId: null },
        { id: "col-2", slug: "beta", label: "Beta", parentId: null },
      ],
      tuples: [
        collectionAgentBinding("org-1", "alpha", "agent-c"),
        collectionAgentBinding("org-1", "alpha", "agent-a"),
        collectionAgentBinding("org-1", "beta", "agent-b"),
      ],
    });
    const scope = createAuthorizationService(fixture.deps, { cursorCodec: TEST_CURSOR_CODEC });

    const first = await scope.listCollectionAgentBindingsPage("org-1", {
      limit: 1,
      position: null,
    });
    expect(first.items).toEqual([{ collection: "alpha", agent: "agent-a" }]);
    const position = TEST_CURSOR_CODEC.decode<readonly string[]>(
      first.nextCursor ?? "",
      AGENT_BINDING,
    );
    expect(position).toEqual(["alpha", "agent-a"]);

    const second = await scope.listCollectionAgentBindingsPage("org-1", {
      limit: 1,
      position,
    });
    expect(second.items).toEqual([{ collection: "alpha", agent: "agent-c" }]);
    const secondPosition = TEST_CURSOR_CODEC.decode<readonly string[]>(
      second.nextCursor ?? "",
      AGENT_BINDING,
    );
    expect(secondPosition).toEqual(["alpha", "agent-c"]);

    const third = await scope.listCollectionAgentBindingsPage("org-1", {
      limit: 5,
      position: secondPosition,
    });
    expect(third.items).toEqual([{ collection: "beta", agent: "agent-b" }]);
    expect(third.nextCursor).toBeNull();
    expect(fixture.legacyListCollections).not.toHaveBeenCalled();
  });
});
