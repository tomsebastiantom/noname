import { describe, expect, it } from "vitest";
import { resolveProviderIconUrls } from "./asset-url";

describe("resolveProviderIconUrls", () => {
  it("resolves the URL the asset service projected (EXT-02: no key-derived URL)", async () => {
    const icons = await resolveProviderIconUrls(
      "org-1",
      ["google"],
      { google: { documentId: "asset-1" } },
      {
        get: async () => ({
          id: "asset-1",
          orgId: "org-1",
          type: "asset",
          key: "asset-1",
          version: 1,
          segment: "default",
          status: "published",
          baseVersion: null,
          // `/auth/config` is unauthenticated, so it can only ever see published (delivery) URLs — the draft
          // case below proves a key alone no longer produces an icon.
          data: { original: { url: "https://cdn.test/org-1/hash/google.svg" } },
          meta: {},
          collectionId: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        }),
        create: async () => {
          throw new Error("not used");
        },
        findByHash: async () => null,
        list: async () => [],
        update: async () => {
          throw new Error("not used");
        },
        archive: async () => {
          throw new Error("not used");
        },
        delete: async () => {},
        publish: async () => {
          throw new Error("not used");
        },
      },
    );

    expect(icons.google).toBe("https://cdn.test/org-1/hash/google.svg");
  });

  it("skips a draft asset that carries only a storage key", async () => {
    const icons = await resolveProviderIconUrls(
      "org-1",
      ["google"],
      { google: { documentId: "asset-1" } },
      {
        get: async () => ({
          id: "asset-1",
          orgId: "org-1",
          type: "asset",
          key: "asset-1",
          version: 1,
          segment: "default",
          status: "draft",
          baseVersion: null,
          data: { storageKey: "assets/v1/org-1/abc/google.svg" },
          meta: {},
          collectionId: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        }),
        create: async () => {
          throw new Error("not used");
        },
        findByHash: async () => null,
        list: async () => [],
        update: async () => {
          throw new Error("not used");
        },
        archive: async () => {
          throw new Error("not used");
        },
        delete: async () => {},
        publish: async () => {
          throw new Error("not used");
        },
      },
    );

    expect(icons).toEqual({});
  });

  it("skips providers without an asset ref", async () => {
    const icons = await resolveProviderIconUrls(
      "org-1",
      ["github"],
      {},
      {
        get: async () => null,
        create: async () => {
          throw new Error("not used");
        },
        findByHash: async () => null,
        list: async () => [],
        update: async () => {
          throw new Error("not used");
        },
        archive: async () => {
          throw new Error("not used");
        },
        delete: async () => {},
        publish: async () => {
          throw new Error("not used");
        },
      },
    );

    expect(icons).toEqual({});
  });
});
