import { describe, expect, it, vi } from "vitest";
import { existingIconDocumentId, resolvePublishableKey } from "./idempotency";

describe("resolvePublishableKey", () => {
  it("reuses an existing key instead of rotating it", async () => {
    const rotate = vi.fn(async () => "pk_new");

    const result = await resolvePublishableKey("pk_existing", rotate);

    // Rotation invalidates every open storefront; a re-run must not do that.
    expect(result).toEqual({ key: "pk_existing", rotated: false });
    expect(rotate).not.toHaveBeenCalled();
  });

  it("issues a key when the tenant has none", async () => {
    const rotate = vi.fn(async () => "pk_new");

    expect(await resolvePublishableKey(null, rotate)).toEqual({ key: "pk_new", rotated: true });
    expect(await resolvePublishableKey("  ", rotate)).toEqual({ key: "pk_new", rotated: true });
  });
});

describe("existingIconDocumentId", () => {
  it("reads an existing icon id", () => {
    expect(existingIconDocumentId({ documentId: "doc-1" })).toBe("doc-1");
  });

  it("returns null for a missing or malformed icon", () => {
    expect(existingIconDocumentId(undefined)).toBeNull();
    expect(existingIconDocumentId({})).toBeNull();
    expect(existingIconDocumentId("doc-1")).toBeNull();
  });
});
