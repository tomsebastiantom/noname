import { describe, expect, it, vi } from "vitest";
import type { DocumentDTO, DocumentStorage } from "../ports";
import { parseRefIdsParam, resolveDocumentRefs, resolveLabelForRow } from "./resolve";

function row(
  id: string,
  type: string,
  key: string,
  data: Record<string, unknown> = {},
): DocumentDTO {
  return {
    id,
    orgId: "org-1",
    type,
    key,
    version: 1,
    segment: "default",
    environment: "live",
    snapshotId: null,
    status: "published",
    baseVersion: null,
    data,
    meta: {},
    collectionId: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

function mockStorage(docs: Record<string, DocumentDTO>): DocumentStorage {
  return {
    findDocumentById: async (orgId, id) => {
      const doc = docs[id];
      return doc && doc.orgId === orgId ? doc : null;
    },
    findDocumentsByIds: vi.fn(async (orgId, ids) =>
      ids
        .map((id) => docs[id])
        .filter((doc): doc is DocumentDTO => Boolean(doc && doc.orgId === orgId)),
    ),
    findSnapshotDocument: vi.fn(async () => null),
    findSnapshotDocuments: vi.fn(async () => []),
    findContentTypeByName: async (_orgId, name) =>
      name === "category"
        ? {
            id: "ct-1",
            orgId: "org-1",
            name: "category",
            schema: {
              fields: [
                {
                  key: "title",
                  type: "text",
                  required: true,
                  isLocalizable: false,
                  label: "Title",
                },
              ],
            },
            createdAt: new Date(),
            updatedAt: new Date(),
          }
        : null,
    createContentType: vi.fn(),
    findContentTypes: vi.fn(),
    updateContentType: vi.fn(),
    getTenantSettings: vi.fn(),
    findOrgIdByStoreSlug: vi.fn(),
    findOrgIdByOAuthConnectionId: vi.fn(),
    upsertTenantSettings: vi.fn(),
    createDocument: vi.fn(),
    listDocuments: vi.fn(),
    findDocument: vi.fn(),
    updateDocument: vi.fn(),
    publishDocument: vi.fn(),
    archiveDocument: vi.fn(),
    deleteDocument: vi.fn(),
    findAssetByHash: vi.fn(),
    findDocumentsWithDataMentioning: vi.fn(async () => []),
    findDocumentsBySearchText: vi.fn(async () => []),
    findCollectionSlug: vi.fn(async () => null),
    findCollectionIdBySlug: vi.fn(async () => null),
    recordDocumentOp: vi.fn(async () => ({ serverVersion: 1 })),
    listDocumentOps: vi.fn(async () => []),
  };
}

describe("resolveDocumentRefs", () => {
  it("fetches referenced documents in one batch instead of one query per id", async () => {
    const docs = {
      "doc-a": row("doc-a", "category", "a", { title: "A" }),
      "doc-b": row("doc-b", "category", "b", { title: "B" }),
      "doc-c": row("doc-c", "category", "c", { title: "C" }),
    };
    const storage = mockStorage(docs);

    await resolveDocumentRefs(
      storage,
      "org-1",
      ["doc-a", "doc-b", "doc-c", "doc-a"],
      "en-US",
      "en-US",
      async () => null,
    );

    expect(storage.findDocumentsByIds).toHaveBeenCalledTimes(1);
    expect(vi.mocked(storage.findDocumentsByIds).mock.calls[0]?.[1]).toEqual([
      "doc-a",
      "doc-b",
      "doc-c",
    ]);
  });

  it("resolves content entry label from schema title field", async () => {
    const catId = "cat-1";
    const storage = mockStorage({
      [catId]: row(catId, "category", "yoga-mats", { title: "Yoga Mats" }),
    });

    const resolved = await resolveDocumentRefs(
      storage,
      "org-1",
      [catId],
      "en-US",
      "en-US",
      async () => null,
    );

    expect(resolved[catId]).toEqual({
      documentId: catId,
      type: "category",
      key: "yoga-mats",
      status: "published",
      label: "Yoga Mats",
      imageUrl: null,
    });
  });

  it("resolves asset label and imageUrl", async () => {
    const assetId = "asset-1";
    const storage = mockStorage({
      [assetId]: row(assetId, "asset", "icon-key", {
        fileName: "google.svg",
        // EXT-02: a resolved reference reads the URL the asset service projected, not a key-derived one.
        original: { url: "https://cdn.test/assets/v1/org-1/hash/google.svg" },
        mimeType: "image/svg+xml",
      }),
    });

    const resolved = await resolveDocumentRefs(
      storage,
      "org-1",
      [assetId],
      "en-US",
      "en-US",
      async (orgId, documentId) => storage.findDocumentById(orgId, documentId) as Promise<never>,
    );

    expect(resolved[assetId]?.label).toBe("google.svg");
    expect(resolved[assetId]?.imageUrl).toContain("google.svg");
  });

  it("returns null for missing or wrong-org ids", async () => {
    const storage = mockStorage({});
    const resolved = await resolveDocumentRefs(
      storage,
      "org-1",
      ["missing"],
      "en-US",
      "en-US",
      async () => null,
    );
    expect(resolved.missing).toBeNull();
  });

  it("preview resolves a reference from the snapshot's copy, not the live one", async () => {
    const liveId = "doc-live";
    const liveRow = row(liveId, "category", "yoga-mats", { title: "Live product" });
    const snapshotRow = {
      ...row("doc-preview", "category", "yoga-mats", { title: "Snapshot product" }),
      environment: "preview" as const,
      snapshotId: "snap-1",
    };
    const storage = mockStorage({ [liveId]: liveRow });
    storage.findSnapshotDocuments = vi.fn(async () => [snapshotRow]);

    const resolved = await resolveDocumentRefs(
      storage,
      "org-1",
      [liveId],
      "en-US",
      "en-US",
      async () => null,
      { environment: "preview", snapshotId: "snap-1" },
    );

    expect(storage.findSnapshotDocuments).toHaveBeenCalledWith("org-1", "snap-1", [
      { type: "category", key: "yoga-mats", segment: "default" },
    ]);
    expect(resolved[liveId]?.label).toBe("Snapshot product");
  });

  it("a live read never resolves a preview row, even by id", async () => {
    const previewId = "doc-preview";
    const storage = mockStorage({
      [previewId]: {
        ...row(previewId, "category", "yoga-mats", { title: "Preview product" }),
        environment: "preview" as const,
        snapshotId: "snap-1",
      },
    });

    const resolved = await resolveDocumentRefs(
      storage,
      "org-1",
      [previewId],
      "en-US",
      "en-US",
      async () => null,
    );

    expect(resolved[previewId]).toBeNull();
  });

  it("preview falls back to live for a reference the snapshot did not include", async () => {
    const liveId = "doc-live";
    const storage = mockStorage({
      [liveId]: row(liveId, "category", "yoga-mats", { title: "Live product" }),
    });

    const resolved = await resolveDocumentRefs(
      storage,
      "org-1",
      [liveId],
      "en-US",
      "en-US",
      async () => null,
      { environment: "preview", snapshotId: "snap-1" },
    );

    expect(resolved[liveId]?.label).toBe("Live product");
  });
});

describe("parseRefIdsParam", () => {
  it("parses comma-separated ids with dedupe cap", () => {
    expect(parseRefIdsParam(" a, b ,a")).toEqual(["a", "b"]);
  });
});

describe("resolveLabelForRow", () => {
  it("falls back to document key when no title field", () => {
    expect(resolveLabelForRow(row("x", "page", "home-page", {}), null, "en-US", "en-US")).toBe(
      "home-page",
    );
  });
});

describe("draft assets in rich text (EXT-02)", () => {
  const draftRow = (id: string) => ({
    id,
    orgId: "org-1",
    type: "asset",
    key: "icon-key",
    status: "draft",
    // The live resolver refuses a row without these two: it uses them for the preview guard and the identity lookup.
    environment: "live",
    segment: "default",
    data: {
      fileName: "draft.svg",
      storageKey: "assets/v1/org-1/hash/original",
      mimeType: "image/svg+xml",
    },
  });

  const resolveOne = async (options: { grant?: unknown }) => {
    const seen: Array<{ grant?: unknown }> = [];
    const resolved = await resolveDocumentRefs(
      {
        findDocumentsByIds: async () => [draftRow("asset-1")],
        findDocumentById: async () => draftRow("asset-1"),
        findContentTypeByName: async () => null,
      } as never,
      "org-1",
      ["asset-1"],
      "en-US",
      "en-US",
      async (_orgId, _documentId, grant) => {
        seen.push({ grant });
        // A draft projects a URL only because the resolver handed the grant on; without it the service returns no url and the reference carries none.
        return grant
          ? ({
              orgId: "org-1",
              type: "asset",
              status: "draft",
              data: { fileName: "draft.svg" },
              url: "https://signed.test/draft.svg",
            } as never)
          : ({
              orgId: "org-1",
              type: "asset",
              status: "draft",
              data: { fileName: "draft.svg" },
            } as never);
      },
      options as never,
    );
    return { resolved, seen };
  };

  it("hands the grant to the asset read so a draft can project a URL", async () => {
    const grant = { orgId: "org-1", actorId: "user-1" };
    const { resolved, seen } = await resolveOne({ grant });

    // The threading is the change: the resolver hands the grant to the asset reader, which is what lets the service mint for a draft.
    expect(seen).toHaveLength(1);
    expect(seen[0]?.grant).toBe(grant);
    expect(resolved["asset-1"]).not.toBeNull();
  });

  it("passes no grant by default, so an unauthorised read cannot turn a draft into a link", async () => {
    const { seen } = await resolveOne({});

    // Without a grant the reader gets none, so a draft cannot project a URL on an unauthorised read.
    expect(seen).toHaveLength(1);
    expect(seen[0]?.grant).toBeUndefined();
  });
});
