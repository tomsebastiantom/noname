import { describe, expect, it } from "vitest";
import {
  assertValidStoreSlug,
  isPreviewHost,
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

  it("recognises a preview host, and a normal host is not one", () => {
    expect(isPreviewHost("preview.yogastore.localhost:5173")).toBe(true);
    expect(isPreviewHost("yogastore.localhost")).toBe(false);
  });

  it("does not let a tenant claim the preview label", () => {
    expect(() => assertValidStoreSlug("preview")).toThrow(/reserved/i);
  });
});
