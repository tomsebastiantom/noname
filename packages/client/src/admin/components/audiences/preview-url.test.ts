import { describe, expect, it } from "vitest";
import { previewStorefrontUrl } from "./preview-url";

const ORIGIN = "https://shop.example";

describe("previewStorefrontUrl", () => {
  it("builds a same-origin URL with the audience key", () => {
    expect(previewStorefrontUrl("vip_customer", ORIGIN)).toBe(
      "https://shop.example/?previewAudience=vip_customer",
    );
  });

  it("leaves underscores and hyphens untouched", () => {
    const url = new URL(previewStorefrontUrl("repeat-buyers_2026", ORIGIN));
    expect(url.searchParams.get("previewAudience")).toBe("repeat-buyers_2026");
  });

  it("never emits a second previewAudience parameter", () => {
    const first = new URL(previewStorefrontUrl("vip_customer", ORIGIN));
    first.searchParams.append("previewAudience", "someone-else");
    const rebuilt = new URL(
      previewStorefrontUrl(first.searchParams.get("previewAudience") ?? "", ORIGIN),
    );
    expect(rebuilt.searchParams.getAll("previewAudience")).toHaveLength(1);
  });
});
