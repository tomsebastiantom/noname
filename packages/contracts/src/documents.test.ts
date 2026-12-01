import { describe, expect, it } from "vitest";
import { assetDtoSchema, documentAssetRouteTable, documentDtoSchema } from "./documents";

/**
 * The documents/assets wire shapes (CON-01).
 *
 * The assets surface is one slice of a larger domain; the rest is listed in `TODO_UNCONTRACTED`. These are **shape pins**: the
 * routes parsed only after this change, so the parent fails on the missing export rather than behaviourally, and no route test drives
 * an asset endpoint yet. Stated plainly rather than dressed up as closure evidence (§48).
 */
const ASSET = {
  id: "asset-1",
  orgId: "org-1",
  type: "asset",
  key: "hero.png",
  version: 2,
  segment: "default",
  environment: "live",
  snapshotId: null,
  status: "published",
  baseVersion: null,
  // The shape `createAssetsService` writes: original + variants, not a flat url.
  data: {
    fileName: "hero.png",
    mimeType: "image/png",
    fileSizeBytes: 2048,
    storageKey: "org-1/abc/hero.png",
    hash: "abc",
    original: { url: "https://cdn.example/hero.png", width: 1200, height: 800 },
    variants: {
      "thumb.webp": { url: "https://cdn.example/hero-thumb.webp", width: 200, height: 133 },
    },
    altText: null,
    caption: null,
    focalPoint: null,
    uploadedAt: "2026-11-30T10:00:00.000Z",
  },
  meta: {},
  collectionId: null,
  createdAt: "2026-11-30T10:00:00.000Z",
  updatedAt: "2026-11-30T10:00:00.000Z",
};

describe("document asset wire shapes", () => {
  it("describes the paths the router registers", () => {
    expect(documentAssetRouteTable.upload.path).toBe("/api/documents/assets/upload");
    expect(documentAssetRouteTable.list.path).toBe("/api/documents/assets");
    expect(documentAssetRouteTable.publish.path).toBe("/api/documents/assets/:assetId/publish");
  });

  it("accepts an asset as a document of type asset", () => {
    expect(assetDtoSchema.safeParse(ASSET).success).toBe(true);
    expect(documentDtoSchema.safeParse({ ...ASSET, type: "layout" }).success).toBe(true);
  });

  it("rejects an asset with another type or an unknown status", () => {
    expect(assetDtoSchema.safeParse({ ...ASSET, type: "layout" }).success).toBe(false);
    expect(assetDtoSchema.safeParse({ ...ASSET, status: "deleted" }).success).toBe(false);
  });

  it("rejects a negative version", () => {
    expect(assetDtoSchema.safeParse({ ...ASSET, version: -1 }).success).toBe(false);
  });

  it("rejects a variant map that is not made of variants", () => {
    // The producer writes `data.variants`; a drifted entry used to pass because `data` is open.
    expect(
      assetDtoSchema.safeParse({
        ...ASSET,
        data: { ...ASSET.data, variants: { thumb: { url: 42 } } },
      }).success,
    ).toBe(false);
    expect(
      assetDtoSchema.safeParse({ ...ASSET, data: { ...ASSET.data, variants: "none" } }).success,
    ).toBe(false);
  });
});
