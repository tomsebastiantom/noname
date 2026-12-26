import { describe, expect, it, vi } from "vitest";
import { createCursorCodec, InvalidCursorError } from "../../kernel/http/pagination";
import { createAuthorizationService } from "./authorization-service";
import {
  AUTH_SCOPE_COLLECTIONS_CURSOR_KIND,
  AUTH_SCOPE_TEAM_BINDINGS_CURSOR_KIND,
  AUTH_TEAM_MEMBERS_CURSOR_KIND,
  AUTH_USER_ACCESS_CURSOR_KIND,
  authScopeBindingsFingerprint,
  authScopeCatalogFingerprint,
  authTeamMembersFingerprint,
  authUserAccessFingerprint,
} from "./pagination";
import { compareCollectionKey, compareTeamKey } from "./scope/helpers";

const TEST_CURSOR_CODEC = createCursorCodec({
  keys: [{ version: "test", secret: "55".repeat(32) }],
});

function _mockDbList(rows: { id?: string; slug: string; label: string }[]) {
  const rowData = rows.map((r) => ({
    ...r,
    id: r.id ?? "col-1",
    orgId: "org-1",
  }));
  return {
    select: vi.fn(() => ({
      from: vi.fn(() => ({
        where: vi.fn(async () => rowData),
      })),
    })),
    insert: vi.fn(() => ({ values: vi.fn(async () => undefined) })),
    delete: vi.fn(() => ({ where: vi.fn(async () => undefined) })),
    update: vi.fn(() => ({ set: vi.fn(() => ({ where: vi.fn(async () => undefined) })) })),
  };
}

function mockDbMutate(rows: { id?: string; slug: string; label: string }[]) {
  const rowData = rows.map((r) => ({
    ...r,
    id: r.id ?? "col-1",
    orgId: "org-1",
  }));
  return {
    select: vi.fn(() => ({
      from: vi.fn(() => ({
        where: vi.fn(() => ({
          limit: vi.fn(async () => (rowData.length > 0 ? [rowData[0]] : [])),
        })),
      })),
    })),
    insert: vi.fn(() => ({ values: vi.fn(async () => undefined) })),
    delete: vi.fn(() => ({ where: vi.fn(async () => undefined) })),
    update: vi.fn(() => ({ set: vi.fn(() => ({ where: vi.fn(async () => undefined) })) })),
  };
}

const emptyTupleReader = {
  listDirectUserEditors: vi.fn(async () => []),
  listDirectUserPublishers: vi.fn(async () => []),
  listRelationTuples: vi.fn(async () => []),
};

const allowEditorRole = vi.fn(async () => "editor" as const);
const allowPublisherRole = vi.fn(async () => "publisher" as const);

/** The adapter's SQL keyset, emulated on the fixture arrays: candidate filter, exclusive cursor, C order, limit+1. */
function teamPage(
  rows: readonly { slug: string; label: string }[],
  query: { limit: number; afterSlug: string | null; slugs?: readonly string[] },
) {
  const candidates = query.slugs ? new Set(query.slugs) : null;
  return rows
    .filter((row) => !candidates || candidates.has(row.slug))
    .filter(
      (row) =>
        query.afterSlug === null ||
        compareTeamKey({ slug: row.slug }, { slug: query.afterSlug }) > 0,
    )
    .sort((left, right) => compareTeamKey(left, right))
    .slice(0, query.limit + 1)
    .map((row) => ({ ...row }));
}

function collectionPage(
  rows: readonly { id: string; slug: string; label: string; parentId: string | null }[],
  query: {
    limit: number;
    afterSlug: string | null;
    afterId?: string | null;
    q?: string | null;
    slugs?: readonly string[];
  },
) {
  const candidates = query.slugs ? new Set(query.slugs) : null;
  const search = query.q ?? "";
  return rows
    .filter((row) => !candidates || candidates.has(row.slug))
    .filter(
      (row) =>
        !search ||
        row.slug.toLowerCase().includes(search) ||
        row.label.toLowerCase().includes(search),
    )
    .filter((row) => {
      if (query.afterSlug === null) return true;
      if (query.afterId == null) {
        return compareTeamKey({ slug: row.slug }, { slug: query.afterSlug }) > 0;
      }
      return (
        compareCollectionKey(
          { slug: row.slug, id: row.id },
          { slug: query.afterSlug, id: query.afterId },
        ) > 0
      );
    })
    .sort((left, right) => compareCollectionKey(left, right))
    .slice(0, query.limit + 1)
    .map((row) => ({ ...row }));
}

function baseScopeDeps(overrides: Record<string, unknown> = {}) {
  return {
    db: mockDbMutate([]) as never,
    storage: {
      listDocuments: vi.fn(),
      findDocumentsPage: vi.fn(async () => []),
    } as never,
    tupleWriter: { grant: vi.fn(), revoke: vi.fn() },
    tupleReader: emptyTupleReader,
    resolveUserStaffRole: allowEditorRole,
    // Teams come from the documents domain's adapter since SRV-C-04; the test supplies the same three calls.
    teams: {
      listTeamsPage: async (_orgId: string, query: Parameters<typeof teamPage>[1]) =>
        teamPage(teams, query),
      listCollectionsPage: async (_orgId: string, query: Parameters<typeof collectionPage>[1]) =>
        collectionPage(collections, query),
      upsertCollection: async ({ slug, label, parentId }) => {
        const existing = collections.find((collection) => collection.slug === slug);
        if (existing) existing.label = label;
        else collections.push({ id: `${slug}-id`, slug, label, parentId });
      },
      countChildCollections: async (_orgId, parentId) =>
        collections.filter((collection) => collection.parentId === parentId).length,
      detachDocumentsFromCollection: async () => undefined,
      deleteCollection: async (_orgId, slug) => {
        const index = collections.findIndex((collection) => collection.slug === slug);
        if (index !== -1) collections.splice(index, 1);
      },
      collectionIdBySlug: async (_orgId, slug) =>
        collections.find((collection) => collection.slug === slug)?.id ?? null,
      collectionSlugById: async (_orgId, id) =>
        collections.find((collection) => collection.id === id)?.slug ?? null,
      upsertTeam: async (_orgId, slug, label) => {
        const existing = teams.find((team) => team.slug === slug);
        if (existing) existing.label = label;
        else teams.push({ slug, label });
      },
      deleteTeam: async (_orgId, slug) => {
        const index = teams.findIndex((team) => team.slug === slug);
        if (index !== -1) teams.splice(index, 1);
      },
      teamExists: async (_orgId, slug) => teams.some((team) => team.slug === slug),
    },
    ...overrides,
  };
}

const teams: Array<{ slug: string; label: string }> = [];
const collections: Array<{ id: string; slug: string; label: string; parentId: string | null }> = [];

describe("createAuthorizationService", () => {
  // Every test that resolves a team needs the adapter to know it; the listing test then overwrites this.
  beforeEach(() => {
    teams.length = 0;
    collections.length = 0;
    collections.push({ id: "marketing-id", slug: "marketing", label: "Marketing", parentId: null });
    teams.push(
      { slug: "marketing", label: "Marketing" },
      { slug: "marketing-team", label: "Marketing team" },
    );
  });

  it("pages teams from the keyset catalog", async () => {
    // Teams arrive through the documents adapter now (SRV-C-04), so the fixture is the adapter's data rather than a db mock.
    teams.length = 0;
    teams.push({ slug: "landing", label: "Landing" }, { slug: "marketing", label: "Marketing" });
    const scope = createAuthorizationService({ ...baseScopeDeps({}) });
    const page = await scope.listTeamsPage("org-1", { limit: 50, position: null });
    expect(page.items).toEqual([
      { slug: "landing", label: "Landing" },
      { slug: "marketing", label: "Marketing" },
    ]);
    expect(page.nextCursor).toBeNull();
  });

  it("grants team editor tuple", async () => {
    const grant = vi.fn();
    const scope = createAuthorizationService({
      ...baseScopeDeps({
        db: mockDbMutate([{ slug: "marketing", label: "Marketing" }]),
        tupleWriter: { grant, revoke: vi.fn() },
      }),
    });
    await scope.grantTeamEditor("org-1", "marketing-team", "user-1");
    expect(grant).toHaveBeenCalledWith({
      namespace: "Team",
      objectId: "org-1:marketing-team",
      relation: "editors",
      subject: { type: "User", id: "user-1" },
    });
  });

  it("rejects editor on publisher slot", async () => {
    const scope = createAuthorizationService(baseScopeDeps());
    await expect(scope.grantTeamPublisher("org-1", "marketing-team", "user-1")).rejects.toThrow(
      /cannot join team publishers slot/,
    );
  });

  it("grants collection parent tuple when parentId is set", async () => {
    const grant = vi.fn();
    const parentId = "parent-id";
    // The parent resolves through the port now, so the fixture must carry it (SRV-C-04).
    collections.push({ id: parentId, slug: "marketing", label: "Marketing", parentId: null });
    const db = {
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn(() => ({
            limit: vi.fn(async () => [{ id: parentId, slug: "marketing", orgId: "org-1" }]),
          })),
        })),
      })),
      insert: vi.fn(() => ({
        values: vi.fn(() => ({
          onConflictDoUpdate: vi.fn(async () => undefined),
        })),
      })),
      delete: vi.fn(() => ({ where: vi.fn(async () => undefined) })),
      update: vi.fn(() => ({ set: vi.fn(() => ({ where: vi.fn(async () => undefined) })) })),
    };
    const scope = createAuthorizationService({
      ...baseScopeDeps({
        db: db as never,
        tupleWriter: { grant, revoke: vi.fn() },
      }),
    });
    await scope.createCollection("org-1", "summer-campaign", "Summer campaign", parentId);
    expect(grant).toHaveBeenCalledWith({
      namespace: "Collection",
      objectId: "org-1:summer-campaign",
      relation: "parents",
      subject: { type: "Collection", id: "org-1:marketing" },
    });
  });

  it("rejects delete when folder has subfolders", async () => {
    // Existence and the child count both come from the port now, so the fixture carries the child.
    collections.push({ id: "child-id", slug: "child", label: "Child", parentId: "marketing-id" });
    const scope = createAuthorizationService(baseScopeDeps());
    await expect(scope.deleteCollection("org-1", "marketing")).rejects.toThrow(/subfolders/);
  });

  it("deletes collection from postgres and revokes keto tuples", async () => {
    const revoke = vi.fn();
    const listRelationTuples = vi.fn(async () => [
      {
        namespace: "Collection" as const,
        objectId: "org-1:marketing",
        relation: "editors",
        subject: { type: "Team" as const, id: "org-1:marketing-team", relation: "editors" },
      },
    ]);
    const db = mockDbMutate([{ slug: "marketing", label: "Marketing" }]);
    const scope = createAuthorizationService({
      ...baseScopeDeps({
        db,
        tupleWriter: { grant: vi.fn(), revoke },
        tupleReader: { ...emptyTupleReader, listRelationTuples },
      }),
    });
    await scope.deleteCollection("org-1", "marketing");
    expect(listRelationTuples).toHaveBeenCalledWith({
      namespace: "Collection",
      objectId: "org-1:marketing",
    });
    expect(revoke).toHaveBeenCalledTimes(1);
    // The delete goes through the port, so the fixture is the observable.
    expect(collections.some((collection) => collection.slug === "marketing")).toBe(false);
  });

  it("unbinds collection team editors", async () => {
    const revoke = vi.fn();
    const scope = createAuthorizationService({
      ...baseScopeDeps({
        db: mockDbMutate([{ slug: "marketing", label: "Marketing" }]),
        tupleWriter: { grant: vi.fn(), revoke },
      }),
    });
    await scope.unbindCollectionTeamEditors("org-1", "marketing", "marketing-team");
    expect(revoke).toHaveBeenCalledWith({
      namespace: "Collection",
      objectId: "org-1:marketing",
      relation: "editors",
      subject: { type: "Team", id: "org-1:marketing-team", relation: "editors" },
    });
  });

  it("unbinds collection agent editors with the org-scoped Agent subject", async () => {
    const revoke = vi.fn();
    const scope = createAuthorizationService({
      ...baseScopeDeps({
        db: mockDbMutate([{ slug: "marketing", label: "Marketing" }]),
        tupleWriter: { grant: vi.fn(), revoke },
      }),
    });
    await scope.unbindCollectionAgentEditors("org-1", "marketing", "copy-agent");
    expect(revoke).toHaveBeenCalledWith({
      namespace: "Collection",
      objectId: "org-1:marketing",
      relation: "editors",
      subject: { type: "Agent", id: "org-1:copy-agent" },
    });
  });

  it("binds and unbinds collection team publishers with scoped ids", async () => {
    const grant = vi.fn();
    const revoke = vi.fn();
    const scope = createAuthorizationService({
      ...baseScopeDeps({
        db: mockDbMutate([{ slug: "marketing", label: "Marketing" }]),
        tupleWriter: { grant, revoke },
      }),
    });
    await scope.bindCollectionTeamPublishers("org-1", "marketing", "marketing-team");
    expect(grant).toHaveBeenCalledWith({
      namespace: "Collection",
      objectId: "org-1:marketing",
      relation: "publishers",
      subject: { type: "Team", id: "org-1:marketing-team", relation: "publishers" },
    });
    await scope.unbindCollectionTeamPublishers("org-1", "marketing", "marketing-team");
    expect(revoke).toHaveBeenCalledWith({
      namespace: "Collection",
      objectId: "org-1:marketing",
      relation: "publishers",
      subject: { type: "Team", id: "org-1:marketing-team", relation: "publishers" },
    });
  });

  it("binds a collection to a team with org-scoped tuple ids", async () => {
    const grant = vi.fn();
    const scope = createAuthorizationService({
      ...baseScopeDeps({
        db: mockDbMutate([{ slug: "marketing", label: "Marketing" }]),
        tupleWriter: { grant, revoke: vi.fn() },
      }),
    });
    await scope.bindCollectionTeamEditors("org-1", "marketing", "marketing-team");
    expect(grant).toHaveBeenCalledWith({
      namespace: "Collection",
      objectId: "org-1:marketing",
      relation: "editors",
      subject: { type: "Team", id: "org-1:marketing-team", relation: "editors" },
    });
  });

  it("pages collection team bindings from keto tuples", async () => {
    const listRelationTuples = vi.fn(async (filter: { objectId?: string }) => {
      if (filter.objectId === "org-1:marketing") {
        return [
          {
            namespace: "Collection" as const,
            objectId: "org-1:marketing",
            relation: "editors",
            subject: { type: "Team" as const, id: "org-1:marketing-team", relation: "editors" },
          },
          {
            namespace: "Collection" as const,
            objectId: "org-1:marketing",
            relation: "publishers",
            subject: { type: "Team" as const, id: "org-1:marketing-team", relation: "publishers" },
          },
        ];
      }
      return [];
    });
    const scope = createAuthorizationService({
      ...baseScopeDeps({
        tupleReader: { ...emptyTupleReader, listRelationTuples },
      }),
    });
    const page = await scope.listCollectionTeamBindingsPage("org-1", {
      limit: 10,
      position: null,
    });
    expect(page.items).toEqual([
      {
        collection: "marketing",
        team: "marketing-team",
        editors: true,
        publishers: true,
      },
    ]);
    expect(page.nextCursor).toBeNull();
  });

  it("lists team members with editor and publisher slots", async () => {
    const listDirectUserEditors = vi.fn(async () => [{ type: "User" as const, id: "user-1" }]);
    const listDirectUserPublishers = vi.fn(async () => [{ type: "User" as const, id: "user-2" }]);
    const scope = createAuthorizationService({
      ...baseScopeDeps({
        db: mockDbMutate([{ slug: "marketing-team", label: "Marketing team" }]),
        tupleReader: {
          ...emptyTupleReader,
          listDirectUserEditors,
          listDirectUserPublishers,
        },
      }),
    });
    await expect(scope.listTeamMembers("org-1", "marketing-team")).resolves.toEqual([
      { userId: "user-1", editors: true, publishers: false },
      { userId: "user-2", editors: false, publishers: true },
    ]);
    expect(listDirectUserEditors).toHaveBeenCalledWith("Team", "org-1:marketing-team");
    expect(listDirectUserPublishers).toHaveBeenCalledWith("Team", "org-1:marketing-team");
  });

  it("grants direct document editor tuple", async () => {
    const grant = vi.fn();
    const doc = { id: "doc-1", orgId: "org-1", collectionId: null };
    const scope = createAuthorizationService({
      ...baseScopeDeps({
        storage: { findDocumentById: vi.fn(async () => doc) } as never,
        tupleWriter: { grant, revoke: vi.fn() },
      }),
    });
    await scope.grantDocumentEditor("org-1", "doc-1", "user-bob");
    expect(grant).toHaveBeenCalledWith({
      namespace: "Document",
      objectId: "org-1:doc-1",
      relation: "editors",
      subject: { type: "User", id: "user-bob" },
    });
  });

  it("grants direct document publisher tuple when role is publisher", async () => {
    const grant = vi.fn();
    const doc = { id: "doc-1", orgId: "org-1", collectionId: null };
    const scope = createAuthorizationService({
      ...baseScopeDeps({
        storage: { findDocumentById: vi.fn(async () => doc) } as never,
        tupleWriter: { grant, revoke: vi.fn() },
        resolveUserStaffRole: allowPublisherRole,
      }),
    });
    await scope.grantDocumentPublisher("org-1", "doc-1", "user-bob");
    expect(grant).toHaveBeenCalledWith({
      namespace: "Document",
      objectId: "org-1:doc-1",
      relation: "publishers",
      subject: { type: "User", id: "user-bob" },
    });
  });

  describe("cursor pages", () => {
    it("walks collections in slug,id order and continues from the same position with another limit", async () => {
      collections.length = 0;
      collections.push(
        { id: "id-z", slug: "zeta", label: "Zeta", parentId: null },
        { id: "id-a", slug: "alpha", label: "Alpha", parentId: null },
        { id: "id-d", slug: "delta", label: "Delta", parentId: null },
        { id: "id-g", slug: "gamma", label: "Gamma", parentId: null },
        { id: "id-b", slug: "beta", label: "Beta", parentId: null },
      );
      const scope = createAuthorizationService(baseScopeDeps({}), {
        cursorCodec: TEST_CURSOR_CODEC,
      });
      const binding = {
        kind: AUTH_SCOPE_COLLECTIONS_CURSOR_KIND,
        fingerprint: authScopeCatalogFingerprint("collections"),
      };
      const seen: string[] = [];
      let position: readonly string[] | null = null;
      for (let guard = 0; guard < 10; guard += 1) {
        const page = await scope.listCollectionsPage("org-1", { limit: 2, position });
        seen.push(...page.items.map((row) => row.slug));
        if (!page.nextCursor) break;
        position = TEST_CURSOR_CODEC.decode<readonly string[]>(page.nextCursor, binding);
      }
      expect(seen).toEqual(["alpha", "beta", "delta", "gamma", "zeta"]);

      const first = await scope.listCollectionsPage("org-1", { limit: 1, position: null });
      expect(first.items.map((row) => row.slug)).toEqual(["alpha"]);
      const continued = await scope.listCollectionsPage("org-1", {
        limit: 4,
        position: TEST_CURSOR_CODEC.decode<readonly string[]>(first.nextCursor!, binding),
      });
      expect(continued.items.map((row) => row.slug)).toEqual(["beta", "delta", "gamma", "zeta"]);
      expect(continued.nextCursor).toBeNull();
    });

    it("pages astral and high-BMP collection slugs in UTF-8 byte order across the boundary", async () => {
      const slugs = ["😀", "\uE000", "éclair", "zeta"];
      collections.length = 0;
      collections.push(
        ...slugs.map((slug, index) => ({
          id: `id-${index}`,
          slug,
          label: `Label ${index}`,
          parentId: null,
        })),
      );
      const scope = createAuthorizationService(baseScopeDeps({}), {
        cursorCodec: TEST_CURSOR_CODEC,
      });
      const binding = {
        kind: AUTH_SCOPE_COLLECTIONS_CURSOR_KIND,
        fingerprint: authScopeCatalogFingerprint("collections"),
      };
      const expected = slugs
        .slice()
        .sort((left, right) =>
          Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8")),
        );
      const seen: string[] = [];
      let position: readonly string[] | null = null;
      for (let guard = 0; guard < 10; guard += 1) {
        const page = await scope.listCollectionsPage("org-1", { limit: 1, position });
        seen.push(...page.items.map((row) => row.slug));
        if (!page.nextCursor) break;
        position = TEST_CURSOR_CODEC.decode<readonly string[]>(page.nextCursor, binding);
      }
      expect(seen).toEqual(expected);
    });

    it("pages team members by userId across an unsorted, duplicated-slot source", async () => {
      teams.length = 0;
      teams.push({ slug: "alpha", label: "Alpha" });
      const listDirectUserEditors = vi.fn(async () => [
        { type: "User" as const, id: "user-c" },
        { type: "User" as const, id: "user-a" },
      ]);
      const listDirectUserPublishers = vi.fn(async () => [
        { type: "User" as const, id: "user-b" },
        { type: "User" as const, id: "user-a" },
      ]);
      const scope = createAuthorizationService(
        baseScopeDeps({
          tupleReader: {
            ...emptyTupleReader,
            listDirectUserEditors,
            listDirectUserPublishers,
          },
        }),
        { cursorCodec: TEST_CURSOR_CODEC },
      );
      const binding = {
        kind: AUTH_TEAM_MEMBERS_CURSOR_KIND,
        fingerprint: authTeamMembersFingerprint("alpha"),
      };
      const first = await scope.listTeamMembersPage("org-1", "alpha", {
        limit: 2,
        position: null,
      });
      expect(first.items).toEqual([
        { userId: "user-a", editors: true, publishers: true },
        { userId: "user-b", editors: false, publishers: true },
      ]);
      const second = await scope.listTeamMembersPage("org-1", "alpha", {
        limit: 2,
        position: TEST_CURSOR_CODEC.decode<readonly string[]>(first.nextCursor!, binding),
      });
      expect(second.items).toEqual([{ userId: "user-c", editors: true, publishers: false }]);
      expect(second.nextCursor).toBeNull();
    });

    it("pages collection team bindings by (collection, team)", async () => {
      teams.length = 0;
      teams.push({ slug: "team-a", label: "Team A" }, { slug: "team-b", label: "Team B" });
      collections.length = 0;
      collections.push({ id: "col-1", slug: "alpha", label: "Alpha", parentId: null });
      const listRelationTuples = vi.fn(async (filter: { objectId?: string }) =>
        filter.objectId === "org-1:alpha"
          ? ["team-b", "team-a"].map((team) => ({
              namespace: "Collection" as const,
              objectId: "org-1:alpha",
              relation: "editors",
              subject: {
                type: "Team" as const,
                id: `org-1:${team}`,
                relation: "editors",
              },
            }))
          : [],
      );
      const scope = createAuthorizationService(
        baseScopeDeps({ tupleReader: { ...emptyTupleReader, listRelationTuples } }),
        { cursorCodec: TEST_CURSOR_CODEC },
      );
      const binding = {
        kind: AUTH_SCOPE_TEAM_BINDINGS_CURSOR_KIND,
        fingerprint: authScopeBindingsFingerprint("team"),
      };
      const first = await scope.listCollectionTeamBindingsPage("org-1", {
        limit: 1,
        position: null,
      });
      expect(first.items).toEqual([
        { collection: "alpha", team: "team-a", editors: true, publishers: false },
      ]);
      const second = await scope.listCollectionTeamBindingsPage("org-1", {
        limit: 1,
        position: TEST_CURSOR_CODEC.decode<readonly string[]>(first.nextCursor!, binding),
      });
      expect(second.items).toEqual([
        { collection: "alpha", team: "team-b", editors: true, publishers: false },
      ]);
      expect(second.nextCursor).toBeNull();
    });

    it("pages a person's access teams-first then collections, bound to that userId", async () => {
      teams.length = 0;
      teams.push(
        { slug: "zeta", label: "Zeta" },
        { slug: "beta", label: "Beta" },
        { slug: "alpha", label: "Alpha" },
      );
      collections.length = 0;
      collections.push(
        { id: "col-z", slug: "zeta-col", label: "Zeta collection", parentId: null },
        { id: "col-b", slug: "beta-col", label: "Beta collection", parentId: null },
        { id: "col-a", slug: "alpha-col", label: "Alpha collection", parentId: null },
      );
      const ownerByCollection: Record<string, string> = {
        "org-1:alpha-col": "alpha",
        "org-1:beta-col": "beta",
        "org-1:zeta-col": "zeta",
      };
      const listRelationTuples = vi.fn(
        async (filter: {
          namespace: string;
          objectId?: string;
          subjectId?: string;
          subjectSet?: { namespace?: string; object?: string; relation?: string };
        }) => {
          if (filter.namespace === "Team" && filter.subjectId === "User:user-1") {
            return ["alpha", "beta"].map((team) => ({
              namespace: "Team" as const,
              objectId: `org-1:${team}`,
              relation: "editors",
              subject: { type: "User" as const, id: "user-1" },
            }));
          }
          if (
            filter.namespace === "Collection" &&
            filter.subjectSet?.namespace === "Team" &&
            filter.subjectSet.relation === "editors"
          ) {
            const owner = filter.subjectSet.object?.slice("org-1:".length);
            const collection = Object.entries(ownerByCollection).find(
              ([, team]) => team === owner,
            )?.[0];
            return collection
              ? [
                  {
                    namespace: "Collection" as const,
                    objectId: collection,
                    relation: "editors",
                    subject: {
                      type: "Team" as const,
                      id: `org-1:${owner}`,
                      relation: "editors",
                    },
                  },
                ]
              : [];
          }
          return [];
        },
      );
      const scope = createAuthorizationService(
        baseScopeDeps({
          tupleReader: {
            ...emptyTupleReader,
            listRelationTuples,
          },
        }),
        { cursorCodec: TEST_CURSOR_CODEC },
      );
      const binding = {
        kind: AUTH_USER_ACCESS_CURSOR_KIND,
        fingerprint: authUserAccessFingerprint("user-1"),
      };
      const first = await scope.listUserAccessPage("org-1", "user-1", {
        limit: 2,
        position: null,
      });
      expect(first.items.map((entry) => `${entry.kind}:${entry.slug}`)).toEqual([
        "team:alpha",
        "team:beta",
      ]);
      const nextPosition = TEST_CURSOR_CODEC.decode<readonly string[]>(first.nextCursor!, binding);
      expect(nextPosition).toEqual(["0", "beta"]);
      const second = await scope.listUserAccessPage("org-1", "user-1", {
        limit: 10,
        position: nextPosition,
      });
      expect(second.items.map((entry) => `${entry.kind}:${entry.slug}`)).toEqual([
        "collection:alpha-col",
        "collection:beta-col",
      ]);
      expect(second.nextCursor).toBeNull();
      expect(() =>
        TEST_CURSOR_CODEC.decode(first.nextCursor!, {
          kind: AUTH_USER_ACCESS_CURSOR_KIND,
          fingerprint: authUserAccessFingerprint("user-2"),
        }),
      ).toThrow(InvalidCursorError);
    });
  });

  it("searches collections by slug or label on a q-bound cursor", async () => {
    collections.length = 0;
    collections.push(
      { id: "id-a", slug: "alpha", label: "Alpha Home", parentId: null },
      { id: "id-b", slug: "beta", label: "Marketing", parentId: null },
      { id: "id-c", slug: "gamma", label: "Marketing Ops", parentId: null },
      { id: "id-d", slug: "delta", label: "Delta", parentId: null },
    );
    const scope = createAuthorizationService(baseScopeDeps({}), {
      cursorCodec: TEST_CURSOR_CODEC,
    });
    const binding = {
      kind: AUTH_SCOPE_COLLECTIONS_CURSOR_KIND,
      fingerprint: authScopeCatalogFingerprint("collections", "marketing"),
    };
    const first = await scope.listCollectionsPage("org-1", {
      limit: 1,
      position: null,
      q: "  MARKETING  ",
    });
    expect(first.items.map((row) => row.slug)).toEqual(["beta"]);
    expect(first.nextCursor).not.toBeNull();
    const position = TEST_CURSOR_CODEC.decode<readonly string[]>(first.nextCursor!, binding);
    const second = await scope.listCollectionsPage("org-1", {
      limit: 10,
      position,
      q: "  Marketing  ",
    });
    expect(second.items.map((row) => row.slug)).toEqual(["gamma"]);
    expect(second.nextCursor).toBeNull();

    const slugMatch = await scope.listCollectionsPage("org-1", {
      limit: 10,
      position: null,
      q: "ALP",
    });
    expect(slugMatch.items.map((row) => row.slug)).toEqual(["alpha"]);
    expect(authScopeCatalogFingerprint("collections", "marketing")).not.toBe(
      authScopeCatalogFingerprint("collections"),
    );
    expect(() =>
      TEST_CURSOR_CODEC.decode(first.nextCursor!, {
        kind: AUTH_SCOPE_COLLECTIONS_CURSOR_KIND,
        fingerprint: authScopeCatalogFingerprint("collections"),
      }),
    ).toThrow(InvalidCursorError);
    expect(() =>
      TEST_CURSOR_CODEC.decode(first.nextCursor!, {
        kind: AUTH_SCOPE_COLLECTIONS_CURSOR_KIND,
        fingerprint: authScopeCatalogFingerprint("collections", "marketing-ops"),
      }),
    ).toThrow(InvalidCursorError);
  });
});
