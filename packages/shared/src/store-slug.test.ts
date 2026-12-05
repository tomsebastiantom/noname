import { describe, expect, it } from "vitest";
import {
  assertValidStoreSlug,
  InvalidStoreSlugError,
  isReservedStoreSlug,
  isValidStoreSlug,
  normalizeStoreSlug,
  storeSlugFromHost,
} from "./store-slug";

describe("normalizeStoreSlug", () => {
  it("trims and lowercases", () => {
    expect(normalizeStoreSlug("  YogaStore  ")).toBe("yogastore");
  });
});

describe("assertValidStoreSlug", () => {
  it("accepts valid slugs", () => {
    expect(() => assertValidStoreSlug("yoga-store-1")).not.toThrow();
  });

  it("rejects reserved slugs", () => {
    expect(() => assertValidStoreSlug("admin")).toThrow(/reserved/i);
  });

  it("rejects invalid characters", () => {
    expect(() => assertValidStoreSlug("bad_slug")).toThrow(/lowercase/i);
  });

  it("throws a typed error, so a boundary can map it to a 400 on purpose", () => {
    // It used to be a bare `Error`, which became a 500 wherever the caller did not re-wrap it.
    expect(() => assertValidStoreSlug("www")).toThrow(InvalidStoreSlugError);
    try {
      assertValidStoreSlug("bad_slug");
    } catch (cause) {
      expect(cause).toMatchObject({ code: "INVALID_STORE_SLUG" });
    }
  });
});

describe("isValidStoreSlug", () => {
  it("is the one shape rule: no leading/trailing/repeated dashes, 1–63 chars", () => {
    expect(isValidStoreSlug("yoga-store-1")).toBe(true);
    expect(isValidStoreSlug("  YogaStore  ")).toBe(true);
    expect(isValidStoreSlug("a--b")).toBe(false);
    expect(isValidStoreSlug("-a")).toBe(false);
    expect(isValidStoreSlug("a-")).toBe(false);
    expect(isValidStoreSlug("")).toBe(false);
    expect(isValidStoreSlug("a".repeat(64))).toBe(false);
    expect(isValidStoreSlug("bad_slug")).toBe(false);
  });
});

describe("isReservedStoreSlug", () => {
  it("is the claimability half of the rule, so a creation boundary can apply both", () => {
    // `platform` is deliberately absent: the resolver must keep answering `platform.localhost`.
    expect(isReservedStoreSlug("admin")).toBe(true);
    expect(isReservedStoreSlug("  PREVIEW ")).toBe(true);
    expect(isReservedStoreSlug("yogastore")).toBe(false);
    expect(isReservedStoreSlug("platform")).toBe(false);
    // A reserved label is still a valid *shape*; the two questions are different.
    expect(isValidStoreSlug("admin")).toBe(true);
  });
});

describe("storeSlugFromHost", () => {
  it("parses slug from subdomain host", () => {
    expect(storeSlugFromHost("yogastore.localhost:5173")).toBe("yogastore");
  });

  it("returns null for bare localhost", () => {
    expect(storeSlugFromHost("localhost:5173")).toBeNull();
  });

  it("never resolves an infrastructure label to a tenant", () => {
    expect(storeSlugFromHost("www.yoga.example.com")).toBeNull();
    expect(storeSlugFromHost("api.yoga.example.com")).toBeNull();
    expect(storeSlugFromHost("admin.localhost:5173")).toBeNull();
    // A preview host still cannot alias a reserved label.
    expect(storeSlugFromHost("preview.admin.localhost")).toBeNull();
    // The platform host is not reserved.
    expect(storeSlugFromHost("platform.localhost")).toBe("platform");
  });

  it("maps a preview host to the tenant's slug", () => {
    expect(storeSlugFromHost("preview.yogastore.localhost:5173")).toBe("yogastore");
    expect(storeSlugFromHost("preview.yoga.example.com")).toBe("yoga");
  });

  it("does not let a tenant claim the preview label", () => {
    expect(() => assertValidStoreSlug("preview")).toThrow(/reserved/i);
  });
});
