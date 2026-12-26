import { describe, expect, it, vi } from "vitest";
import type { RelationTuple, RelationTupleFilter } from "../../../kernel/auth/ports";
import type {
  DocumentDTO,
  DocumentPageQuery,
  DocumentPageRow,
} from "../../../kernel/documents/ports";
import type {
  ContentCollectionPageQuery,
  ContentCollectionScopeRow,
  ContentTeamPageQuery,
  ContentTeamScopePort,
  ContentTeamScopeRow,
} from "../../../kernel/documents/ports/content-scope";
import { createCursorCodec, InvalidCursorError } from "../../../kernel/http/pagination";
import { createAuthorizationService } from "../authorization-service";
import {
  AUTH_USER_ACCESS_CURSOR_KIND,
  authUserAccessFingerprint,
  compareCursorPositions,
} from "../pagination";
import type { ScopeDeps } from "./deps";
import { compareCollectionKey, compareDocumentKey, compareTeamKey } from "./helpers";

const TEST_CURSOR_CODEC = createCursorCodec({
  keys: [{ version: "test", secret: "66".repeat(32) }],
});

const USER_ACCESS_BINDING = {
  kind: AUTH_USER_ACCESS_CURSOR_KIND,
  fingerprint: authUserAccessFingerprint("user-1"),
};

function teamMember(
  orgId: string,
  team: string,
  relation: "editors" | "publishers",
  userId: string,
): RelationTuple {
  return {
    namespace: "Team",
    objectId: `${orgId}:${team}`,
    relation,
    subject: { type: "User", id: userId },
  };
}

function collectionBinding(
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

function documentGrant(
  orgId: string,
  documentId: string,
  relation: "editors" | "publishers",
  userId: string,
): RelationTuple {
  return {
    namespace: "Document",
    objectId: `${orgId}:${documentId}`,
    relation,
    subject: { type: "User", id: userId },
  };
}

function documentRow(
  id: string,
  orgId: string,
  key: string,
  data: Record<string, unknown> = {},
  environment: DocumentDTO["environment"] = "live",
): DocumentDTO {
  return {
    id,
    orgId,
    type: "content",
    key,
    version: 1,
    schemaVersion: 1,
    segment: "default",
    environment,
    snapshotId: null,
    status: "draft",
    baseVersion: null,
    data,
    meta: {},
    collectionId: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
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

/**
 * The fake catalog emulates the SQL reader contract — candidate filter, exclusive keyset position,
 * `COLLATE "C"` order and `LIMIT limit + 1` — and records every call so tests can assert that the
 * summary only asks for bounded slices.
 */
function accessFixture(input: {
  tuples: RelationTuple[];
  teams?: TeamRow[];
  collections?: CollectionRow[];
  documents?: DocumentDTO[];
}) {
  const teams = input.teams ?? [];
  const collections = input.collections ?? [];
  const documents = input.documents ?? [];
  const listRelationTuples = vi.fn(async (filter: RelationTupleFilter) =>
    input.tuples.filter((tuple) => matches(tuple, filter)),
  );
  const directUsers = (namespace: string, objectId: string, relation: "editors" | "publishers") =>
    input.tuples
      .filter(
        (tuple) =>
          tuple.namespace === namespace &&
          tuple.objectId === objectId &&
          tuple.relation === relation &&
          tuple.subject.type === "User",
      )
      .map((tuple) => ({ type: "User" as const, id: tuple.subject.id }));
  const listDirectUserEditors = vi.fn(async (namespace: string, objectId: string) =>
    directUsers(namespace, objectId, "editors"),
  );
  const listDirectUserPublishers = vi.fn(async (namespace: string, objectId: string) =>
    directUsers(namespace, objectId, "publishers"),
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
      const q = query.q ?? "";
      return collections
        .filter((row) => !candidates || candidates.has(row.slug))
        .filter(
          (row) => !q || row.slug.toLowerCase().includes(q) || row.label.toLowerCase().includes(q),
        )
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
  const findDocumentsPage = vi.fn(
    async (
      orgId: string,
      ids: readonly string[],
      page: DocumentPageQuery,
    ): Promise<DocumentPageRow[]> => {
      const wanted = new Set(ids);
      return documents
        .filter(
          (document) =>
            document.orgId === orgId && document.environment === "live" && wanted.has(document.id),
        )
        .filter(
          (document) =>
            page.afterKey === null ||
            page.afterId === null ||
            compareDocumentKey(
              { key: document.key, id: document.id },
              { key: page.afterKey, id: page.afterId },
            ) > 0,
        )
        .sort((left, right) => compareDocumentKey(left, right))
        .slice(0, page.limit + 1)
        .map((document) => ({
          id: document.id,
          key: document.key,
          title: typeof document.data.title === "string" ? document.data.title : null,
        }));
    },
  );
  const findDocumentsByIds = vi.fn(async (orgId: string, ids: string[]) =>
    documents.filter((document) => document.orgId === orgId && ids.includes(document.id)),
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
    storage: { findDocumentsPage, findDocumentsByIds, listDocuments: vi.fn() } as never,
    tupleWriter: { grant: vi.fn(), revoke: vi.fn() },
    tupleReader: {
      listDirectUserEditors,
      listDirectUserPublishers,
      listRelationTuples,
    },
    resolveUserStaffRole: vi.fn(async () => null),
    teams: teamsPort,
  };

  return {
    deps,
    listRelationTuples,
    listDirectUserEditors,
    listDirectUserPublishers,
    listTeamsPage,
    listCollectionsPage,
    findDocumentsPage,
    findDocumentsByIds,
    legacyListTeams,
    legacyListCollections,
  };
}

describe("user access summary — subject→object reverse read with keyset catalog (D-022/L108)", () => {
  it("includes a direct document grant beside the user's teams and team-bound folders", async () => {
    const fixture = accessFixture({
      tuples: [
        teamMember("org-1", "alpha", "publishers", "user-2"),
        teamMember("org-1", "alpha", "editors", "user-1"),
        collectionBinding("org-1", "alpha-folder", "alpha", "editors"),
        documentGrant("org-1", "doc-1", "editors", "user-1"),
        documentGrant("org-1", "doc-1", "publishers", "user-1"),
      ],
      teams: [{ slug: "alpha", label: "Alpha" }],
      collections: [
        { id: "col-alpha", slug: "alpha-folder", label: "Alpha folder", parentId: null },
      ],
      documents: [documentRow("doc-1", "org-1", "welcome", { title: "Welcome guide" })],
    });
    const scope = createAuthorizationService(fixture.deps, { cursorCodec: TEST_CURSOR_CODEC });

    const page = await scope.listUserAccessPage("org-1", "user-1", {
      limit: 50,
      position: null,
    });

    expect(page.items).toEqual([
      { kind: "team", slug: "alpha", label: "Alpha" },
      {
        kind: "collection",
        id: "col-alpha",
        slug: "alpha-folder",
        label: "Alpha folder",
        parentId: null,
      },
      { kind: "document", id: "doc-1", slug: "welcome", label: "Welcome guide" },
    ]);
    expect(page.nextCursor).toBeNull();
    expect(fixture.findDocumentsByIds).not.toHaveBeenCalled();
    expect(fixture.findDocumentsPage).toHaveBeenCalledTimes(1);
    const [orgId, ids, query] = fixture.findDocumentsPage.mock.calls[0] ?? [];
    expect(orgId).toBe("org-1");
    expect(ids).toEqual(["doc-1"]);
    expect(query.afterKey).toBeNull();
    expect(query.afterId).toBeNull();
    expect(query?.limit).toBeLessThanOrEqual(51);
    expect(fixture.legacyListTeams).not.toHaveBeenCalled();
    expect(fixture.legacyListCollections).not.toHaveBeenCalled();
  });

  it("honours the membership slot when expanding team folders", async () => {
    const fixture = accessFixture({
      tuples: [
        teamMember("org-1", "editor-team", "editors", "user-1"),
        teamMember("org-1", "media", "publishers", "user-1"),
        collectionBinding("org-1", "editor-folder", "editor-team", "editors"),
        collectionBinding("org-1", "publisher-folder", "media", "publishers"),
        collectionBinding("org-1", "media-editor-folder", "media", "editors"),
        collectionBinding("org-1", "editor-team-publisher-folder", "editor-team", "publishers"),
      ],
      teams: [
        { slug: "media", label: "Media" },
        { slug: "editor-team", label: "Editor team" },
      ],
      collections: [
        { id: "col-e", slug: "editor-folder", label: "Editor folder", parentId: null },
        { id: "col-p", slug: "publisher-folder", label: "Publisher folder", parentId: null },
        { id: "col-x1", slug: "media-editor-folder", label: "Media editor folder", parentId: null },
        {
          id: "col-x2",
          slug: "editor-team-publisher-folder",
          label: "Editor team publisher folder",
          parentId: null,
        },
      ],
    });
    const scope = createAuthorizationService(fixture.deps, { cursorCodec: TEST_CURSOR_CODEC });

    const page = await scope.listUserAccessPage("org-1", "user-1", {
      limit: 50,
      position: null,
    });

    expect(page.items.map((entry) => `${entry.kind}:${entry.slug}`)).toEqual([
      "team:editor-team",
      "team:media",
      "collection:editor-folder",
      "collection:publisher-folder",
    ]);
  });

  it("includes both folder slots when the member holds both team relations", async () => {
    const fixture = accessFixture({
      tuples: [
        teamMember("org-1", "alpha", "editors", "user-1"),
        teamMember("org-1", "alpha", "publishers", "user-1"),
        collectionBinding("org-1", "edit-folder", "alpha", "editors"),
        collectionBinding("org-1", "publish-folder", "alpha", "publishers"),
      ],
      teams: [{ slug: "alpha", label: "Alpha" }],
      collections: [
        { id: "col-e", slug: "edit-folder", label: "Edit folder", parentId: null },
        { id: "col-p", slug: "publish-folder", label: "Publish folder", parentId: null },
      ],
    });
    const scope = createAuthorizationService(fixture.deps, { cursorCodec: TEST_CURSOR_CODEC });

    const page = await scope.listUserAccessPage("org-1", "user-1", {
      limit: 50,
      position: null,
    });

    expect(page.items.map((entry) => `${entry.kind}:${entry.slug}`)).toEqual([
      "team:alpha",
      "collection:edit-folder",
      "collection:publish-folder",
    ]);
    // 1 Team subject query + 2 Collection subject-set queries (both slots) + 1 Document query.
    expect(fixture.listRelationTuples).toHaveBeenCalledTimes(4);
  });

  it("pages teams, folders, then direct documents with a user-bound cursor and id tie-break", async () => {
    const fixture = accessFixture({
      tuples: [
        teamMember("org-1", "beta", "editors", "user-1"),
        teamMember("org-1", "alpha", "editors", "user-1"),
        collectionBinding("org-1", "z-folder", "beta", "editors"),
        collectionBinding("org-1", "a-folder", "alpha", "editors"),
        documentGrant("org-1", "doc-b", "editors", "user-1"),
        documentGrant("org-1", "doc-a", "publishers", "user-1"),
        documentGrant("org-1", "doc-c", "editors", "user-1"),
      ],
      teams: [
        { slug: "beta", label: "Beta" },
        { slug: "alpha", label: "Alpha" },
      ],
      collections: [
        { id: "col-z", slug: "z-folder", label: "Zeta folder", parentId: null },
        { id: "col-a", slug: "a-folder", label: "Alpha folder", parentId: null },
      ],
      documents: [
        documentRow("doc-b", "org-1", "welcome", { title: "Welcome B" }),
        documentRow("doc-a", "org-1", "welcome", { title: "Welcome A" }),
        documentRow("doc-c", "org-1", "guide", { title: "Guide" }),
      ],
    });
    const scope = createAuthorizationService(fixture.deps, { cursorCodec: TEST_CURSOR_CODEC });
    const seen: string[] = [];
    let position: readonly string[] | null = null;
    let cursorForOtherUser: string | null = null;
    for (let guard = 0; guard < 10; guard += 1) {
      const page = await scope.listUserAccessPage("org-1", "user-1", { limit: 2, position });
      for (const entry of page.items) {
        seen.push(`${entry.kind}:${entry.slug}${entry.kind === "team" ? "" : `:${entry.id}`}`);
      }
      if (!page.nextCursor) break;
      cursorForOtherUser ??= page.nextCursor;
      position = TEST_CURSOR_CODEC.decode<readonly string[]>(page.nextCursor, USER_ACCESS_BINDING);
    }

    expect(seen).toEqual([
      "team:alpha",
      "team:beta",
      "collection:a-folder:col-a",
      "collection:z-folder:col-z",
      "document:guide:doc-c",
      "document:welcome:doc-a",
      "document:welcome:doc-b",
    ]);
    expect(position).toEqual(["2", "welcome", "doc-a"]);
    expect(() =>
      TEST_CURSOR_CODEC.decode(cursorForOtherUser ?? "", {
        kind: AUTH_USER_ACCESS_CURSOR_KIND,
        fingerprint: authUserAccessFingerprint("user-2"),
      }),
    ).toThrow(InvalidCursorError);
  });

  it("filters foreign-tenant tuples returned by the subject queries", async () => {
    const fixture = accessFixture({
      tuples: [
        teamMember("org-1", "alpha", "editors", "user-1"),
        teamMember("org-2", "alpha", "editors", "user-1"),
        collectionBinding("org-2", "alpha-folder", "alpha", "editors"),
        documentGrant("org-1", "doc-1", "editors", "user-1"),
        documentGrant("org-2", "doc-foreign", "editors", "user-1"),
      ],
      teams: [{ slug: "alpha", label: "Alpha" }],
      collections: [
        { id: "col-alpha", slug: "alpha-folder", label: "Alpha folder", parentId: null },
      ],
      documents: [
        documentRow("doc-1", "org-1", "welcome", { title: "Welcome" }),
        documentRow("doc-foreign", "org-2", "secret", { title: "Secret" }),
      ],
    });
    const scope = createAuthorizationService(fixture.deps, { cursorCodec: TEST_CURSOR_CODEC });

    const page = await scope.listUserAccessPage("org-1", "user-1", {
      limit: 50,
      position: null,
    });

    expect(page.items.map((entry) => `${entry.kind}:${entry.slug}`)).toEqual([
      "team:alpha",
      "document:welcome",
    ]);
    expect(fixture.findDocumentsByIds).not.toHaveBeenCalled();
    expect(fixture.findDocumentsPage).toHaveBeenCalledWith("org-1", ["doc-1"], expect.anything());
  });

  it("omits direct grants whose document is missing or not live", async () => {
    const fixture = accessFixture({
      tuples: [
        documentGrant("org-1", "doc-live", "editors", "user-1"),
        documentGrant("org-1", "doc-missing", "publishers", "user-1"),
        documentGrant("org-1", "doc-preview", "editors", "user-1"),
      ],
      documents: [
        documentRow("doc-live", "org-1", "live-doc", { title: "Live doc" }),
        documentRow("doc-preview", "org-1", "preview-doc", { title: "Preview doc" }, "preview"),
      ],
    });
    const scope = createAuthorizationService(fixture.deps, { cursorCodec: TEST_CURSOR_CODEC });

    const page = await scope.listUserAccessPage("org-1", "user-1", {
      limit: 50,
      position: null,
    });

    expect(page.items).toEqual([
      { kind: "document", id: "doc-live", slug: "live-doc", label: "Live doc" },
    ]);
    expect(fixture.findDocumentsByIds).not.toHaveBeenCalled();
    expect(fixture.findDocumentsPage).toHaveBeenCalledWith(
      "org-1",
      ["doc-live", "doc-missing", "doc-preview"],
      expect.anything(),
    );
  });

  it("bounds the read to subject queries and one batched document lookup", async () => {
    const collections = Array.from({ length: 30 }, (_, index) => ({
      id: `col-${index}`,
      slug: `folder-${index}`,
      label: `Folder ${index}`,
      parentId: null,
    }));
    const grantedDocuments = Array.from({ length: 25 }, (_, index) =>
      documentRow(`doc-${index}`, "org-1", `page-${index}`, { title: `Page ${index}` }),
    );
    const fixture = accessFixture({
      tuples: [
        teamMember("org-1", "alpha", "editors", "user-1"),
        ...collections.map((collection) =>
          collectionBinding("org-1", collection.slug, "alpha", "editors"),
        ),
        ...grantedDocuments.map((document) =>
          documentGrant("org-1", document.id, "editors", "user-1"),
        ),
      ],
      teams: [{ slug: "alpha", label: "Alpha" }],
      collections,
      documents: grantedDocuments,
    });
    const scope = createAuthorizationService(fixture.deps, { cursorCodec: TEST_CURSOR_CODEC });

    const page = await scope.listUserAccessPage("org-1", "user-1", {
      limit: 100,
      position: null,
    });

    expect(page.items).toHaveLength(1 + collections.length + grantedDocuments.length);
    expect(page.nextCursor).toBeNull();
    // 1 Team subject query + 1 Collection subject-set query for the one editors slot + 1 Document query.
    expect(fixture.listRelationTuples).toHaveBeenCalledTimes(3);
    expect(fixture.listDirectUserEditors).not.toHaveBeenCalled();
    expect(fixture.listDirectUserPublishers).not.toHaveBeenCalled();
    expect(fixture.findDocumentsByIds).not.toHaveBeenCalled();
    expect(fixture.findDocumentsPage).toHaveBeenCalledTimes(1);
    expect(fixture.findDocumentsPage.mock.calls[0]?.[1]).toHaveLength(grantedDocuments.length);
  });

  it("never scans the whole catalog and caps every candidate batch for a large tenant", async () => {
    const teamCount = 10_000;
    const collectionCount = 10_000;
    const teams = Array.from({ length: teamCount }, (_, index) => ({
      slug: `team-${String(index).padStart(5, "0")}`,
      label: `Team ${index}`,
    }));
    const collections = Array.from({ length: collectionCount }, (_, index) => ({
      id: `col-${String(index).padStart(32, "0")}`,
      slug: `folder-${String(index).padStart(5, "0")}`,
      label: `Folder ${index}`,
      parentId: null,
    }));
    const fixture = accessFixture({
      tuples: [
        teamMember("org-1", "team-00000", "editors", "user-1"),
        ...collections.map((collection) =>
          collectionBinding("org-1", collection.slug, "team-00000", "editors"),
        ),
      ],
      teams,
      collections,
    });
    const scope = createAuthorizationService(fixture.deps, { cursorCodec: TEST_CURSOR_CODEC });

    const page = await scope.listUserAccessPage("org-1", "user-1", {
      limit: 25,
      position: null,
    });

    expect(page.items).toHaveLength(25);
    expect(page.items[0]).toEqual({ kind: "team", slug: "team-00000", label: "Team 0" });
    expect(page.items.slice(1).map((entry) => entry.slug)).toEqual(
      Array.from({ length: 24 }, (_, index) => `folder-${String(index).padStart(5, "0")}`),
    );
    // Every catalog read was one candidate batch: limit <= page limit (the adapter adds the +1),
    // candidate array <= 500, and each SQL-keyed position was passed.
    expect(fixture.listTeamsPage.mock.calls.length).toBeGreaterThanOrEqual(1);
    for (const [, query] of fixture.listTeamsPage.mock.calls) {
      expect(query.limit).toBeLessThanOrEqual(25);
      expect(query.slugs?.length ?? 0).toBeLessThanOrEqual(500);
    }
    const collectionCalls = fixture.listCollectionsPage.mock.calls;
    expect(collectionCalls.length).toBe(Math.ceil(collectionCount / 500));
    for (const [, query] of collectionCalls) {
      expect(query.limit).toBeLessThanOrEqual(25);
      expect(query.slugs?.length ?? 0).toBeLessThanOrEqual(500);
      expect(query.afterSlug).toBeNull();
    }
    expect(fixture.findDocumentsPage).not.toHaveBeenCalled();
    expect(fixture.findDocumentsByIds).not.toHaveBeenCalled();
    expect(fixture.legacyListTeams).not.toHaveBeenCalled();
    expect(fixture.legacyListCollections).not.toHaveBeenCalled();
  });

  it("batches a large member-team candidate set and fills the page from the team phase", async () => {
    const teamCount = 1_200;
    const teams = Array.from({ length: teamCount }, (_, index) => ({
      slug: `team-${String(index).padStart(4, "0")}`,
      label: `Team ${index}`,
    }));
    const fixture = accessFixture({
      tuples: teams.map((team) => teamMember("org-1", team.slug, "editors", "user-1")),
      teams,
    });
    const scope = createAuthorizationService(fixture.deps, { cursorCodec: TEST_CURSOR_CODEC });

    const page = await scope.listUserAccessPage("org-1", "user-1", {
      limit: 10,
      position: null,
    });

    expect(page.items.map((entry) => entry.slug)).toEqual(
      Array.from({ length: 10 }, (_, index) => `team-${String(index).padStart(4, "0")}`),
    );
    expect(TEST_CURSOR_CODEC.decode(page.nextCursor ?? "", USER_ACCESS_BINDING)).toEqual([
      "0",
      "team-0009",
    ]);
    const teamCalls = fixture.listTeamsPage.mock.calls;
    expect(teamCalls.length).toBe(Math.ceil(teamCount / 500));
    for (const [, query] of teamCalls) {
      expect(query.limit).toBeLessThanOrEqual(10);
      expect(query.slugs?.length ?? 0).toBeLessThanOrEqual(500);
      expect(query.afterSlug).toBeNull();
    }
    // The page filled on teams: neither the folder catalog nor direct-document candidates are read.
    expect(fixture.listCollectionsPage).not.toHaveBeenCalled();
    expect(fixture.findDocumentsPage).not.toHaveBeenCalled();
    expect(fixture.legacyListTeams).not.toHaveBeenCalled();
    expect(fixture.legacyListCollections).not.toHaveBeenCalled();
  });

  it("pages astral and high-BMP teams in UTF-8 byte order across the summary boundary", async () => {
    const slugs = ["😀", "\uE000", "éclair", "zeta"];
    const fixture = accessFixture({
      tuples: slugs.map((slug) => teamMember("org-1", slug, "editors", "user-1")),
      teams: slugs.map((slug, index) => ({ slug, label: `Team ${index}` })),
    });
    const scope = createAuthorizationService(fixture.deps, { cursorCodec: TEST_CURSOR_CODEC });
    const expected = slugs
      .slice()
      .sort((left, right) => Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8")));
    const seen: string[] = [];
    let position: readonly string[] | null = null;
    for (let guard = 0; guard < 10; guard += 1) {
      const page = await scope.listUserAccessPage("org-1", "user-1", { limit: 1, position });
      seen.push(...page.items.map((entry) => entry.slug));
      if (!page.nextCursor) break;
      position = TEST_CURSOR_CODEC.decode<readonly string[]>(page.nextCursor, USER_ACCESS_BINDING);
    }
    expect(seen).toEqual(expected);
  });

  it("continues a deep collection cursor across candidate batch boundaries", async () => {
    const collectionCount = 10_000;
    const teams = Array.from({ length: collectionCount }, (_, index) => ({
      slug: `team-${String(index).padStart(5, "0")}`,
      label: `Team ${index}`,
    }));
    const collections = Array.from({ length: collectionCount }, (_, index) => ({
      id: `col-${String(index).padStart(32, "0")}`,
      slug: `folder-${String(index).padStart(5, "0")}`,
      label: `Folder ${index}`,
      parentId: null,
    }));
    // Insert candidates in reverse so the Keto result's batch boundaries do not match SQL slug order.
    const fixture = accessFixture({
      tuples: [
        teamMember("org-1", "team-00000", "editors", "user-1"),
        ...collections
          .slice()
          .reverse()
          .map((collection) =>
            collectionBinding("org-1", collection.slug, "team-00000", "editors"),
          ),
      ],
      teams,
      collections,
    });
    const scope = createAuthorizationService(fixture.deps, { cursorCodec: TEST_CURSOR_CODEC });
    const position = ["1", "folder-05000"];

    const page = await scope.listUserAccessPage("org-1", "user-1", {
      limit: 20,
      position,
    });

    expect(page.items.map((entry) => entry.slug)).toEqual(
      Array.from({ length: 20 }, (_, index) => `folder-${String(5001 + index).padStart(5, "0")}`),
    );
    expect(page.nextCursor).not.toBeNull();
    expect(TEST_CURSOR_CODEC.decode(page.nextCursor ?? "", USER_ACCESS_BINDING)).toEqual([
      "1",
      "folder-05020",
    ]);
    const collectionCalls = fixture.listCollectionsPage.mock.calls;
    expect(collectionCalls.length).toBe(Math.ceil(collectionCount / 500));
    for (const [, query] of collectionCalls) {
      expect(query.limit).toBeLessThanOrEqual(20);
      expect(query.slugs?.length ?? 0).toBeLessThanOrEqual(500);
      expect(query.afterSlug).toBe("folder-05000");
    }
    // The page starts at the collection rank, so no team catalog reader or document reader runs.
    expect(fixture.listTeamsPage).not.toHaveBeenCalled();
    expect(fixture.findDocumentsPage).not.toHaveBeenCalled();
    expect(fixture.legacyListTeams).not.toHaveBeenCalled();
    expect(fixture.legacyListCollections).not.toHaveBeenCalled();
  });

  it("continues a deep document cursor across five thousand grants with duplicate keys by id", async () => {
    const documentCount = 5_000;
    const documents = Array.from({ length: documentCount }, (_, index) =>
      documentRow(
        `doc-${String(index).padStart(5, "0")}`,
        "org-1",
        `key-${String(index % 1_000).padStart(4, "0")}`,
        { title: `Title ${index}` },
      ),
    );
    const ordered = documents.slice().sort((left, right) => compareDocumentKey(left, right));
    const cursorRow = ordered[2_500];
    if (!cursorRow) throw new Error("fixture has no cursor row");
    const fixture = accessFixture({
      tuples: documents.map((document) => documentGrant("org-1", document.id, "editors", "user-1")),
      documents,
    });
    const scope = createAuthorizationService(fixture.deps, { cursorCodec: TEST_CURSOR_CODEC });

    const page = await scope.listUserAccessPage("org-1", "user-1", {
      limit: 15,
      position: ["2", cursorRow.key, cursorRow.id],
    });

    const expected = ordered.slice(2_501, 2_516);
    expect(page.items.map((entry) => entry.id)).toEqual(expected.map((row) => row.id));
    expect(page.nextCursor).not.toBeNull();
    const documentCalls = fixture.findDocumentsPage.mock.calls;
    expect(documentCalls.length).toBe(Math.ceil(documentCount / 500));
    for (const [, ids, query] of documentCalls) {
      expect(ids.length).toBeLessThanOrEqual(500);
      expect(query.limit).toBeLessThanOrEqual(15);
      expect(query.afterKey).toBe(cursorRow.key);
      expect(query.afterId).toBe(cursorRow.id);
    }
    expect(fixture.legacyListTeams).not.toHaveBeenCalled();
    expect(fixture.legacyListCollections).not.toHaveBeenCalled();
    expect(fixture.findDocumentsByIds).not.toHaveBeenCalled();
  });

  it("continues after a deleted cursor team row", async () => {
    const teams = [
      { slug: "alpha", label: "Alpha" },
      { slug: "beta", label: "Beta" },
    ];
    const fixture = accessFixture({
      tuples: [
        teamMember("org-1", "alpha", "editors", "user-1"),
        teamMember("org-1", "beta", "editors", "user-1"),
      ],
      teams,
    });
    const scope = createAuthorizationService(fixture.deps, { cursorCodec: TEST_CURSOR_CODEC });

    const first = await scope.listUserAccessPage("org-1", "user-1", {
      limit: 1,
      position: null,
    });
    expect(first.items).toEqual([{ kind: "team", slug: "alpha", label: "Alpha" }]);
    const position = TEST_CURSOR_CODEC.decode<readonly string[]>(
      first.nextCursor ?? "",
      USER_ACCESS_BINDING,
    );
    expect(position).toEqual(["0", "alpha"]);

    // Delete the cursor row between pages: the keyset still continues after its slug.
    teams.splice(0, 1);
    const second = await scope.listUserAccessPage("org-1", "user-1", {
      limit: 1,
      position,
    });
    expect(second.items).toEqual([{ kind: "team", slug: "beta", label: "Beta" }]);
    expect(second.nextCursor).toBeNull();
  });

  it("continues after a moved cursor document row without skipping the moved row", async () => {
    const documents = [
      documentRow("doc-a", "org-1", "key-a", { title: "A" }),
      documentRow("doc-b", "org-1", "key-b", { title: "B" }),
    ];
    const fixture = accessFixture({
      tuples: [
        documentGrant("org-1", "doc-a", "editors", "user-1"),
        documentGrant("org-1", "doc-b", "editors", "user-1"),
      ],
      documents,
    });
    const scope = createAuthorizationService(fixture.deps, { cursorCodec: TEST_CURSOR_CODEC });

    const first = await scope.listUserAccessPage("org-1", "user-1", {
      limit: 1,
      position: null,
    });
    expect(first.items.map((entry) => entry.id)).toEqual(["doc-a"]);
    const position = TEST_CURSOR_CODEC.decode<readonly string[]>(
      first.nextCursor ?? "",
      USER_ACCESS_BINDING,
    );
    expect(position).toEqual(["2", "key-a", "doc-a"]);

    // Move the cursor row's key beyond the following row between pages. The position still names
    // the old key/id, so the moved row appears at its new place instead of being skipped.
    const moved = documents[0];
    if (!moved) throw new Error("fixture has no cursor document");
    moved.key = "key-z";
    const seen: string[] = [];
    let cursor: readonly string[] | null = position;
    for (let guard = 0; guard < 5 && cursor !== null; guard += 1) {
      const page = await scope.listUserAccessPage("org-1", "user-1", {
        limit: 1,
        position: cursor,
      });
      seen.push(...page.items.map((entry) => entry.id));
      cursor = page.nextCursor
        ? TEST_CURSOR_CODEC.decode<readonly string[]>(page.nextCursor, USER_ACCESS_BINDING)
        : null;
    }
    expect(seen).toEqual(["doc-b", "doc-a"]);
  });

  it("omits a grant revoked between pages", async () => {
    const tuples: RelationTuple[] = [
      documentGrant("org-1", "doc-a", "editors", "user-1"),
      documentGrant("org-1", "doc-b", "editors", "user-1"),
      documentGrant("org-1", "doc-c", "editors", "user-1"),
    ];
    const fixture = accessFixture({
      tuples,
      documents: [
        documentRow("doc-a", "org-1", "key-a", { title: "A" }),
        documentRow("doc-b", "org-1", "key-b", { title: "B" }),
        documentRow("doc-c", "org-1", "key-c", { title: "C" }),
      ],
    });
    const scope = createAuthorizationService(fixture.deps, { cursorCodec: TEST_CURSOR_CODEC });

    const first = await scope.listUserAccessPage("org-1", "user-1", {
      limit: 2,
      position: null,
    });
    expect(first.items.map((entry) => entry.id)).toEqual(["doc-a", "doc-b"]);
    const position = TEST_CURSOR_CODEC.decode<readonly string[]>(
      first.nextCursor ?? "",
      USER_ACCESS_BINDING,
    );
    expect(position).toEqual(["2", "key-b", "doc-b"]);

    // Revoke doc-b's grant between pages; the next page simply does not include it.
    const index = tuples.findIndex(
      (tuple) => tuple.namespace === "Document" && tuple.objectId === "org-1:doc-b",
    );
    if (index >= 0) tuples.splice(index, 1);
    const second = await scope.listUserAccessPage("org-1", "user-1", {
      limit: 2,
      position,
    });
    expect(second.items.map((entry) => entry.id)).toEqual(["doc-c"]);
    expect(second.nextCursor).toBeNull();
    expect(fixture.findDocumentsByIds).not.toHaveBeenCalled();
  });

  it("orders non-ASCII slugs the way the SQL C collation does", () => {
    const slugs = ["zeta", "éclair", "alpha", "Über", "日本語", "😀", "\uE000", "a-b", "a_b"];
    const jsOrder = slugs
      .slice()
      .sort((left, right) => compareTeamKey({ slug: left }, { slug: right }));
    const byteOrder = slugs
      .slice()
      .sort((left, right) => Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8")));
    expect(jsOrder).toEqual(byteOrder);

    // The shared UTF-16 comparator still agrees with C on non-ASCII BMP text; the SQL-backed merge
    // uses byte order so astral characters (😀 vs U+E000) also stay in the database's order.
    const bmp = slugs.filter((slug) => slug !== "😀" && slug !== "\uE000");
    expect(bmp.slice().sort((left, right) => compareCursorPositions([left], [right]))).toEqual(
      bmp
        .slice()
        .sort((left, right) =>
          Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8")),
        ),
    );
  });
});
