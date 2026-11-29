import { describe, expect, it } from "vitest";
import { iconUrlFromAsset } from "./asset-url";

function asset(data: Record<string, unknown>): { data: unknown } {
  return { data };
}

describe("iconUrlFromAsset", () => {
  it("prefers storageKey with public base URL", () => {
    expect(iconUrlFromAsset(asset({ storageKey: "org-1/hash/icon.svg" }))).toBe(
      "https://assets.noname.dev/org-1/hash/icon.svg",
    );
  });

  it("falls back to original.url", () => {
    expect(iconUrlFromAsset(asset({ original: { url: "https://cdn.example/icon.svg" } }))).toBe(
      "https://cdn.example/icon.svg",
    );
  });

  it("returns null when asset is missing or has no URL fields", () => {
    expect(iconUrlFromAsset(null)).toBeNull();
    expect(iconUrlFromAsset(asset({}))).toBeNull();
  });
});
