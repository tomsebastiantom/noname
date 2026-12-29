import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AssetDocumentStore,
  DocumentDTO,
  DocumentRowStore,
} from "../../../kernel/documents/ports";
import { grantAssetRead } from "../assets/access";
import type { AssetBinaryStorage } from "../assets/binary";
import { createDocumentsService } from "../service";
import { documentRow, ORG } from "../test-helpers";

const ASSET_ID = "asset-row-1";
const CATEGORY_ID = "cat-row-1";
const DIGEST = "b".repeat(64);
const ORIGINAL_KEY = `assets/v1/${ORG}/${DIGEST}/original`;

function mockAssetsStorage(
  docs: Record<string, DocumentDTO>,
): AssetDocumentStore & DocumentRowStore {
  return {
    findDocumentById: async (orgId, id) => {
      const doc = docs[id];
      return doc && doc.orgId === orgId ? doc : null;
    },
  } as AssetDocumentStore & DocumentRowStore;
}

function fakeBinary(overrides: Partial<AssetBinaryStorage> = {}): AssetBinaryStorage {
  return {
    put: vi.fn(async () => ({ key: ORIGINAL_KEY, digest: DIGEST })),
    signedUrl: vi.fn(
      (key: string, _grant, ttlSeconds?: number) =>
        `https://s3.test/${key}?X-Amz-Signature=deadbeef&X-Amz-Expires=${ttlSeconds ?? 300}`,
    ),
    deliveryUrl: vi.fn((key: string) => `https://cdn.test/${key}`),
    promote: vi.fn(async () => undefined),
    ...overrides,
  };
}

function assetRow(status: "draft" | "published" | "archived" = "draft"): DocumentDTO {
  const row = documentRow(ASSET_ID, "asset");
  return {
    ...row,
    status,
    data: {
      fileName: "icon.svg",
      mimeType: "image/svg+xml",
      storageKey: ORIGINAL_KEY,
      keySchemeVersion: 2,
      variants: { original: { key: ORIGINAL_KEY, width: null, height: null } },
    },
  };
}

describe("assets.get projection", () => {
  beforeEach(() => {
    vi.stubEnv("ASSET_PUBLIC_BASE_URL", "https://cdn.test");
  });

  it("returns the row without a key-derived URL and without the object key", async () => {
    const { assets } = createDocumentsService(
      mockAssetsStorage({ [ASSET_ID]: assetRow() }),
      undefined,
      { assetBinary: fakeBinary() },
    );
    const found = await assets.get(ORG, ASSET_ID);
    expect(found?.id).toBe(ASSET_ID);
    expect(found?.data).not.toHaveProperty("storageKey");
    // Draft + no grant: the response carries no URL at all (EXT-02).
    expect(found?.data.variants).toEqual({});
  });

  it("mints a short-TTL URL for a granted read", async () => {
    const binary = fakeBinary();
    const { assets } = createDocumentsService(
      mockAssetsStorage({ [ASSET_ID]: assetRow() }),
      undefined,
      { assetBinary: binary },
    );
    const grant = grantAssetRead({ orgId: ORG, actorId: "user-editor-1" });
    const found = await assets.get(ORG, ASSET_ID, grant);
    const variants = found?.data.variants as Record<string, { url: string }>;
    expect(variants.original?.url).toContain("X-Amz-Signature=deadbeef");
    expect(binary.signedUrl).toHaveBeenCalledWith(ORIGINAL_KEY, grant, 300);
  });

  it("refuses a grant minted for another organisation", async () => {
    const { assets } = createDocumentsService(
      mockAssetsStorage({ [ASSET_ID]: assetRow() }),
      undefined,
      { assetBinary: fakeBinary() },
    );
    const foreign = grantAssetRead({ orgId: "org-2", actorId: "user-other" });
    await expect(assets.get(ORG, ASSET_ID, foreign)).rejects.toMatchObject({
      code: "FORBIDDEN",
      httpStatus: 403,
    });
  });

  it("returns null when row is not an asset", async () => {
    const { assets } = createDocumentsService(
      mockAssetsStorage({ [CATEGORY_ID]: documentRow(CATEGORY_ID, "category") }),
      undefined,
      { assetBinary: fakeBinary() },
    );
    expect(await assets.get(ORG, CATEGORY_ID)).toBeNull();
  });
});

describe("assets.publish", () => {
  it("copies the objects to the public bucket before the row is marked published", async () => {
    const calls: string[] = [];
    const promote = vi.fn(async () => {
      calls.push("promote");
    });
    const row = assetRow();
    const storage = {
      findDocumentById: async (orgId: string, id: string) =>
        id === ASSET_ID && orgId === ORG ? row : null,
      publishDocument: vi.fn(async () => {
        calls.push("publish");
        return { ...row, status: "published" as const };
      }),
    } as unknown as DocumentStorage;
    const { assets } = createDocumentsService(storage, undefined, {
      assetBinary: fakeBinary({ promote }),
    });

    const published = await assets.publish(
      ORG,
      ASSET_ID,
      grantAssetRead({ orgId: ORG, actorId: "u" }),
    );

    expect(promote).toHaveBeenCalledWith([ORIGINAL_KEY]);
    expect(calls).toEqual(["promote", "publish"]);
    // Published rows read from the public delivery base, unsigned.
    expect((published.data.variants as Record<string, { url: string }>).original?.url).toBe(
      `https://cdn.test/${ORIGINAL_KEY}`,
    );
  });
});

describe("archived assets are read-only", () => {
  it("refuses update and publish without promoting bytes or updating the row", async () => {
    vi.stubEnv("ASSET_PUBLIC_BASE_URL", "https://cdn.test");
    const row = assetRow("archived");
    const promote = vi.fn(async () => undefined);
    const updateDocument = vi.fn(async () => row);
    const publishDocument = vi.fn(async () => row);
    const storage = {
      findDocumentById: async (orgId: string, id: string) =>
        id === ASSET_ID && orgId === ORG ? row : null,
      updateDocument,
      publishDocument,
    } as unknown as DocumentStorage;
    const { assets } = createDocumentsService(storage, undefined, {
      assetBinary: fakeBinary({ promote }),
    });
    const grant = grantAssetRead({ orgId: ORG, actorId: "u" });

    await expect(assets.update(ORG, ASSET_ID, { altText: "Blocked" }, grant)).rejects.toThrow(
      "Archived documents are read-only",
    );
    await expect(assets.publish(ORG, ASSET_ID, grant)).rejects.toThrow(
      "Archived documents are read-only",
    );
    expect(updateDocument).not.toHaveBeenCalled();
    expect(publishDocument).not.toHaveBeenCalled();
    expect(promote).not.toHaveBeenCalled();
  });
});
