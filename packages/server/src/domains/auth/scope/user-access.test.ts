import { describe, expect, it, vi } from "vitest";
import type { RelationTuple, RelationTupleFilter } from "../../../kernel/auth/ports";
import type { DocumentDTO } from "../../../kernel/documents/ports";
import type { ContentTeamScopePort } from "../../../kernel/documents/ports/content-scope";
import { createCursorCodec, InvalidCursorError } from "../../../kernel/http/pagination";
import { createAuthorizationService } from "../authorization-service";
import { AUTH_USER_ACCESS_CURSOR_KIND, authUserAccessFingerprint } from "../pagination";
import type { ScopeDeps } from "./deps";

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

function accessFixture(input: {
  tuples: RelationTuple[];
  teams?: { slug: string; label: string }[];
  collections?: { id: string; slug: string; label: string; parentId: string | null }[];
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
  const findDocumentsByIds = vi.fn(async (orgId: string, ids: string[]) =>
    documents.filter((document) => document.orgId === orgId && ids.includes(document.id)),
  );

  const teamsPort: ContentTeamScopePort = {
    listTeams: async () => teams,
    upsertTeam: async () => undefined,
    deleteTeam: async () => undefined,
    teamExists: async (_orgId, slug) => teams.some((team) => team.slug === slug),
    listCollections: async () => collections,
    collectionSlugById: async (_orgId, id) =>
      collections.find((collection) => collection.id === id)?.slug ?? null,
    collectionIdBySlug: async (_orgId, slug) =>
      collections.find((collection) => collection.slug === slug)?.id ?? null,
    upsertCollection: async () => undefined,
    countChildCollections: async () => 0,
    detachDocumentsFromCollection: async () => undefined,
    deleteCollection: async () => undefined,
  };

  const deps: ScopeDeps = {
    db: {} as never,
    storage: { findDocumentsByIds } as never,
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
    findDocumentsByIds,
  };
}

describe("user access summary — subject→object reverse read (D-022)", () => {
  it("includes a direct document grant beside the user's teams and team-bound folders", async () => {
    const fixture = accessFixture({
      tuples: [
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
    expect(fixture.findDocumentsByIds).toHaveBeenCalledTimes(1);
    expect(fixture.findDocumentsByIds).toHaveBeenCalledWith("org-1", ["doc-1"]);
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
    expect(fixture.findDocumentsByIds).toHaveBeenCalledWith("org-1", ["doc-1"]);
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
    expect(fixture.findDocumentsByIds).toHaveBeenCalledWith("org-1", [
      "doc-live",
      "doc-missing",
      "doc-preview",
    ]);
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
    expect(fixture.findDocumentsByIds).toHaveBeenCalledTimes(1);
    expect(fixture.findDocumentsByIds.mock.calls[0]?.[1]).toHaveLength(grantedDocuments.length);
  });
});
