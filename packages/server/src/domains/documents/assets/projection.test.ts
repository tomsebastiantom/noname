import { describe, expect, it, vi } from "vitest";
import type { AssetDTO, AssetReadGrant } from "../../../kernel/documents/ports";
import { documentRow, ORG } from "../test-helpers";
import { grantAssetRead } from "./access";
import type { AssetBinaryStorage } from "./binary";
import { projectAssetUrls, storedVariantEntries } from "./enrich";

const DIGEST = "a".repeat(64);
const NEW_KEY = `assets/v1/${ORG}/${DIGEST}/original`;
const THUMB_KEY = `assets/v1/${ORG}/${DIGEST}/thumbnail`;

function fakeBinary(): AssetBinaryStorage {
  return {
    put: vi.fn(async () => ({ key: NEW_KEY, digest: DIGEST })),
    signedUrl: vi.fn(
      (key: string, _grant: AssetReadGrant, ttlSeconds?: number) =>
        `https://s3.test/private/${key}?X-Amz-Signature=deadbeef&X-Amz-Expires=${ttlSeconds ?? 300}`,
    ),
    deliveryUrl: vi.fn((key: string) => `https://cdn.test/${key}`),
    promote: vi.fn(async () => undefined),
  };
}

function assetRow(
  data: Record<string, unknown>,
  status: "draft" | "published" = "draft",
): AssetDTO {
  return {
    ...documentRow("asset-1", "asset"),
    status,
    data: { fileName: "hero.png", mimeType: "image/png", ...data },
  } as AssetDTO;
}

const NEW_SHAPE = {
  storageKey: NEW_KEY,
  keySchemeVersion: 2,
  variants: {
    original: { key: NEW_KEY, width: null, height: null },
    thumbnail: { key: THUMB_KEY, width: 150, height: null },
  },
};

const LEGACY_SHAPE = {
  storageKey: `${ORG}/oldhash/hero.png`,
  variants: {
    original: {
      url: `https://assets.noname.dev/${ORG}/oldhash/hero.png`,
      width: null,
      height: null,
    },
    thumbnail: {
      url: `https://assets.noname.dev/${ORG}/oldhash/hero.png__thumbnail`,
      width: 150,
      height: null,
    },
  },
};

describe("projectAssetUrls: drafts are private", () => {
  it("projects no URL for a draft without a grant, and leaks no key", () => {
    const binary = fakeBinary();
    const projected = projectAssetUrls(assetRow(NEW_SHAPE), binary);

    expect(projected.data.variants).toEqual({});
    expect(projected.data.original).toBeUndefined();
    expect(binary.signedUrl).not.toHaveBeenCalled();
    expect(binary.deliveryUrl).not.toHaveBeenCalled();

    const wire = JSON.stringify(projected.data);
    expect(wire).not.toContain("http");
    // The object key is an address: it must not survive the projection.
    expect(wire).not.toContain("assets/v1");
    expect(projected.data).not.toHaveProperty("storageKey");
  });

  it("mints a short-TTL signed URL per variant for a granted read", () => {
    const binary = fakeBinary();
    const grant = grantAssetRead({ orgId: ORG, actorId: "user-editor-1" });
    const projected = projectAssetUrls(assetRow(NEW_SHAPE), binary, { grant, ttlSeconds: 60 });

    expect(projected.data.variants).toEqual({
      original: {
        url: `https://s3.test/private/${NEW_KEY}?X-Amz-Signature=deadbeef&X-Amz-Expires=60`,
        width: null,
        height: null,
      },
      thumbnail: {
        url: `https://s3.test/private/${THUMB_KEY}?X-Amz-Signature=deadbeef&X-Amz-Expires=60`,
        width: 150,
        height: null,
      },
    });
    expect(projected.data.original).toEqual(
      (projected.data.variants as Record<string, unknown>).original,
    );
    expect(binary.signedUrl).toHaveBeenCalledTimes(2);
  });

  it("reads rows written before EXT-02 through the legacy key convention", () => {
    const binary = fakeBinary();
    const grant = grantAssetRead({ orgId: ORG, actorId: "user-editor-1" });
    const projected = projectAssetUrls(assetRow(LEGACY_SHAPE), binary, { grant });

    const variants = projected.data.variants as Record<string, { url: string }>;
    expect(variants.original?.url).toContain(`${ORG}/oldhash/hero.png?`);
    expect(variants.thumbnail?.url).toContain(`${ORG}/oldhash/hero.png__thumbnail?`);
    // The old public URL is not echoed: it was the thing EXT-02 removed.
    expect(JSON.stringify(projected.data)).not.toContain("assets.noname.dev");
  });
});

describe("projectAssetUrls: published assets read from the public delivery bucket", () => {
  it("projects the CDN URL for every variant and mints nothing", () => {
    const binary = fakeBinary();
    // Even with a grant in hand, public bytes are public: no signature is issued for them.
    const grant = grantAssetRead({ orgId: ORG, actorId: "user-editor-1" });
    const projected = projectAssetUrls(assetRow(NEW_SHAPE, "published"), binary, { grant });

    const variants = projected.data.variants as Record<string, { url: string }>;
    expect(variants.original?.url).toBe(`https://cdn.test/${NEW_KEY}`);
    expect(variants.thumbnail?.url).toBe(`https://cdn.test/${THUMB_KEY}`);
    expect(binary.signedUrl).not.toHaveBeenCalled();
  });
});

describe("storedVariantEntries", () => {
  it("prefers an explicit key and falls back to the legacy name suffix", () => {
    expect(storedVariantEntries(NEW_SHAPE)).toMatchObject({
      original: { key: NEW_KEY, width: null },
      thumbnail: { key: THUMB_KEY, width: 150 },
    });
    expect(storedVariantEntries(LEGACY_SHAPE).thumbnail?.key).toBe(
      `${ORG}/oldhash/hero.png__thumbnail`,
    );
  });

  it("synthesises the original from storageKey when variants are absent", () => {
    expect(storedVariantEntries({ storageKey: NEW_KEY })).toEqual({
      original: { key: NEW_KEY, width: null, height: null },
    });
  });

  it("yields nothing for a row with neither keys nor a storage key", () => {
    expect(storedVariantEntries({})).toEqual({});
    expect(storedVariantEntries({ variants: { original: {} } })).toEqual({});
  });
});
