import { describe, expect, it } from "vitest";
import { assetUrlFromData } from "./asset-url";

describe("assetUrlFromData", () => {
  it("reads the minted original url", () => {
    expect(assetUrlFromData({ original: { url: "https://cdn.example/icon.png" } })).toBe(
      "https://cdn.example/icon.png",
    );
  });

  it("falls back to the minted variants.original url", () => {
    expect(
      assetUrlFromData({
        variants: { original: { url: "https://cdn.example/signed.png?sig=abc" } },
      }),
    ).toBe("https://cdn.example/signed.png?sig=abc");
  });

  it("never builds a URL from a storage key", () => {
    // EXT-02: the browser is not an authority on where private bytes live.
    expect(assetUrlFromData({ storageKey: "assets/v1/org-1/abc/icon.png" })).toBeNull();
  });

  it("returns null when no url source exists", () => {
    expect(assetUrlFromData({})).toBeNull();
  });
});
