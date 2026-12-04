import { describe, expect, it } from "vitest";
import { assetUrlFromData, iconUrlFromAsset } from "./asset-url";

function asset(data: Record<string, unknown>): { data: unknown } {
  return { data };
}

describe("assetUrlFromData", () => {
  it("reads the minted original url", () => {
    expect(assetUrlFromData({ original: { url: "https://cdn.example/icon.svg" } })).toBe(
      "https://cdn.example/icon.svg",
    );
  });

  it("falls back to the minted variants.original url", () => {
    expect(
      assetUrlFromData({ variants: { original: { url: "https://cdn.example/variant.png" } } }),
    ).toBe("https://cdn.example/variant.png");
  });

  it("never invents a URL from a storage key", () => {
    // EXT-02: a stored row's key is not a link. A row that carries only a key projects to no URL at all,
    // which is why this package no longer has a key→URL constructor.
    expect(assetUrlFromData({ storageKey: "assets/v1/org-1/abc/icon.svg" })).toBeNull();
    expect(
      assetUrlFromData({ storageKey: "assets/v1/org-1/abc/icon.svg", variants: {} }),
    ).toBeNull();
  });

  it("returns null for an empty payload", () => {
    expect(assetUrlFromData({})).toBeNull();
    expect(assetUrlFromData(null)).toBeNull();
  });
});

describe("iconUrlFromAsset", () => {
  it("reads the projected url from the row", () => {
    expect(iconUrlFromAsset(asset({ original: { url: "https://cdn.example/icon.svg" } }))).toBe(
      "https://cdn.example/icon.svg",
    );
  });

  it("returns null when the asset is missing or carries no minted url", () => {
    expect(iconUrlFromAsset(null)).toBeNull();
    expect(iconUrlFromAsset(asset({}))).toBeNull();
    expect(iconUrlFromAsset(asset({ storageKey: "assets/v1/org-1/abc/icon.svg" }))).toBeNull();
  });
});
