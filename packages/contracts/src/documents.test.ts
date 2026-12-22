import { describe, expect, it } from "vitest";
import {
  assetDtoSchema,
  contentEntryDtoSchema,
  contentPublishRequestSchema,
  contentPublishResultDtoSchema,
  contentRouteTable,
  contentTypeDtoSchema,
  contentTypeRouteTable,
  documentAssetRouteTable,
  documentDtoSchema,
  documentOpRouteTable,
  documentRefRouteTable,
  documentSnapshotRouteTable,
  layoutDtoSchema,
  layoutListPageDtoSchema,
  layoutListQuerySchema,
  layoutRouteTable,
  resolvedContentDtoSchema,
  resolvedLayoutDtoSchema,
  routeDtoSchema,
  routeListPageDtoSchema,
  routeListQuerySchema,
  routeRouteTable,
  storefrontContentRouteTable,
  tenantSettingsDtoSchema,
  tenantSettingsRouteTable,
} from "./documents";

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
  version: 1,
  schemaVersion: 1,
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

  it("accepts a content entry whose type is a tenant content type", () => {
    // "product" is not in the platform vocabulary, which is why content entries use their own row schema.
    expect(
      contentEntryDtoSchema.safeParse({
        ...ASSET,
        type: "product",
        revision: 3,
        data: { title: "Mug" },
      }).success,
    ).toBe(true);
    // The platform row refuses it, and the content row refuses a name the server could not have created.
    expect(documentDtoSchema.safeParse({ ...ASSET, type: "product" }).success).toBe(false);
    expect(contentEntryDtoSchema.safeParse({ ...ASSET, type: "Not A Type" }).success).toBe(false);
    // A content entry without its draft revision cannot drive the optimistic publish gate.
    expect(contentEntryDtoSchema.safeParse({ ...ASSET, type: "product" }).success).toBe(false);
  });

  it("accepts exactly one publish selection plus the reviewed revision", () => {
    expect(
      contentPublishRequestSchema.safeParse({ locales: ["fr-FR"], expectedRevision: 4 }).success,
    ).toBe(true);
    expect(contentPublishRequestSchema.safeParse({ all: true, expectedRevision: 4 }).success).toBe(
      true,
    );
    expect(
      contentPublishRequestSchema.safeParse({
        locales: ["fr-FR"],
        all: true,
        expectedRevision: 4,
      }).success,
    ).toBe(false);
    expect(contentPublishRequestSchema.safeParse({ expectedRevision: 4 }).success).toBe(false);
    expect(contentPublishRequestSchema.safeParse({ all: true }).success).toBe(false);
  });

  it("describes a publish result with the entry's per-locale publication state", () => {
    const entry = {
      ...ASSET,
      type: "product",
      revision: 4,
      publication: {
        defaultLocale: "en-US",
        revision: 4,
        locales: [
          {
            locale: "fr-FR",
            enabled: true,
            state: "published",
            published: true,
            hasDraftChanges: false,
            canPublish: true,
            changedFields: [],
            missingRequiredFields: [],
            errors: [],
            publishedAt: "2026-12-16T12:00:00.000Z",
            publishedRevision: 4,
          },
        ],
        shared: {
          published: true,
          hasDraftChanges: false,
          changedFields: [],
          missingRequiredFields: [],
          errors: [],
          publishedAt: "2026-12-16T12:00:00.000Z",
          publishedRevision: 4,
        },
      },
    };
    expect(
      contentPublishResultDtoSchema.safeParse({
        entry,
        publishedLocales: ["fr-FR"],
        sharedPublished: false,
      }).success,
    ).toBe(true);
  });

  it("describes the content and content-type paths", () => {
    expect(contentTypeRouteTable.create.path).toBe("/api/documents/content-types");
    expect(contentRouteTable.list.path).toBe("/api/documents/:type");
    expect(contentRouteTable.resolve.path).toBe("/api/documents/:type/:id/resolve");
  });

  it("accepts a content type and a resolved payload", () => {
    expect(
      contentTypeDtoSchema.safeParse({
        id: "ct-1",
        orgId: "org-1",
        name: "product",
        schema: { fields: [] },
        createdAt: "2026-11-30T10:00:00.000Z",
        updatedAt: "2026-11-30T10:00:00.000Z",
      }).success,
    ).toBe(true);
    // Resolution is schema-driven, so the field values are open — but the payload always names the entry's type.
    expect(
      resolvedContentDtoSchema.safeParse({ type: "product", id: "e-1", title: "Mug" }).success,
    ).toBe(true);
    expect(resolvedContentDtoSchema.safeParse({ id: "e-1", title: "Mug" }).success).toBe(false);
    expect(resolvedContentDtoSchema.safeParse("nope").success).toBe(false);
  });

  it("describes the layout and route paths", () => {
    expect(layoutRouteTable.resolve.path).toBe("/api/documents/layout/:templateName/resolve");
    // Declared POST once while the router registers PUT — the method is asserted, not just the path.
    expect(layoutRouteTable.addVariant).toMatchObject({
      method: "PUT",
      path: "/api/documents/layout/:id/variants",
    });
    // Routes are their own resource: never `/:type/:id` for the authored `page` content type.
    expect(routeRouteTable.list).toMatchObject({ method: "GET", path: "/api/documents/routes" });
    expect(routeRouteTable.resolve.path).toBe("/api/documents/routes/resolve");
    expect(routeRouteTable.update).toMatchObject({
      method: "PUT",
      path: "/api/documents/routes/:id",
    });
    expect(routeRouteTable.update.path).not.toBe("/api/documents/page/:id");
  });

  it("accepts a route document and requires the public route fields", () => {
    const route = {
      ...ASSET,
      type: "route",
      data: { path: "/about", locale: "en-US", layoutRef: "home", contentRef: null },
    };
    expect(routeDtoSchema.safeParse(route).success).toBe(true);
    expect(
      routeDtoSchema.safeParse({ ...route, data: { ...route.data, contentRef: undefined } })
        .success,
    ).toBe(false);
    // `page` is authored content now; a platform row may not claim it, and `route` may not be a content row's type.
    expect(routeDtoSchema.safeParse({ ...route, type: "page" }).success).toBe(false);
  });

  it("accepts a layout document and a resolved layout", () => {
    expect(layoutDtoSchema.safeParse({ ...ASSET, type: "layout", data: {} }).success).toBe(true);
    expect(layoutDtoSchema.safeParse({ ...ASSET, type: "page", data: {} }).success).toBe(false);

    const resolved = {
      templateName: "home",
      segment: "default",
      version: 3,
      schemaVersion: 1,
      spec: { root: "r" },
      contentRef: null,
      renderAs: "standalone",
      shellRef: null,
      conflicts: ["mobile"],
    };

    expect(resolvedLayoutDtoSchema.safeParse(resolved).success).toBe(true);
    // The render target is a closed vocabulary, and the conflicts list is required (the resolver reports them).
    expect(resolvedLayoutDtoSchema.safeParse({ ...resolved, renderAs: "iframe" }).success).toBe(
      false,
    );
    const { conflicts: _dropped, ...withoutConflicts } = resolved;
    expect(resolvedLayoutDtoSchema.safeParse(withoutConflicts).success).toBe(false);
  });

  it("wraps layout and route lists in the standard cursor page and validates their filters", () => {
    const layout = { ...ASSET, type: "layout", data: {} };
    const route = {
      ...ASSET,
      type: "route",
      data: { path: "/about", locale: "en-US", layoutRef: "home", contentRef: null },
    };

    expect(layoutListPageDtoSchema.safeParse({ items: [layout], nextCursor: null }).success).toBe(
      true,
    );
    expect(layoutListPageDtoSchema.safeParse([layout]).success).toBe(false);
    expect(
      layoutRouteTable.list.response.safeParse({ items: [layout], nextCursor: null }).success,
    ).toBe(true);
    expect(layoutRouteTable.list.response.safeParse([layout]).success).toBe(false);
    expect(routeListPageDtoSchema.safeParse({ items: [route], nextCursor: "opaque" }).success).toBe(
      true,
    );
    expect(routeListPageDtoSchema.safeParse({ items: [route] }).success).toBe(false);
    expect(
      routeRouteTable.list.response.safeParse({ items: [route], nextCursor: null }).success,
    ).toBe(true);

    expect(
      layoutListQuerySchema.parse({
        limit: "999",
        q: "  home ",
        status: "",
        segment: "default",
      }),
    ).toMatchObject({ limit: 200, q: "home", status: undefined, segment: "default" });
    expect(
      routeListQuerySchema.parse({
        limit: "10",
        q: " about ",
        status: "published",
        layoutRef: "home",
      }),
    ).toMatchObject({ limit: 10, q: "about", status: "published", layoutRef: "home" });
    expect(routeListQuerySchema.safeParse({ limit: "0" }).success).toBe(false);
    expect(routeListQuerySchema.safeParse({ unknown: "x" }).success).toBe(false);
  });

  it("describes the support surfaces with their methods", () => {
    expect(documentRefRouteTable.backrefs).toMatchObject({
      method: "GET",
      path: "/api/documents/ref-backrefs",
    });
    expect(documentSnapshotRouteTable.publishSnapshot).toMatchObject({
      method: "POST",
      path: "/api/documents/snapshots/:id/publish",
    });
    expect(documentOpRouteTable.documentOps.path).toBe("/api/documents/document/:id/ops");
    expect(tenantSettingsRouteTable.updateTenantSettings).toMatchObject({
      method: "PUT",
      path: "/api/documents/tenant_settings/default",
    });
    // The storefront does not live under /api/documents; its mount is separate.
    expect(storefrontContentRouteTable.list.path).toBe("/api/storefront/content/:type");
  });

  it("accepts tenant settings for an org that has never saved them", () => {
    // The read synthesises defaults with a null id; requiring a string made every fresh org answer 500.
    const settings = {
      id: null,
      orgId: "org-1",
      slug: null,
      locales: ["en-US"],
      defaultLocale: "en-US",
      seo: {},
      integrations: {},
      auth: { providers: ["password"], idpIds: {}, allowPassword: true },
      branding: {},
      extensions: ["commerce"],
      publishableKey: null,
    };

    expect(tenantSettingsDtoSchema.safeParse(settings).success).toBe(true);
    // The login configuration's required members are pinned: losing them would disable sign-in while validating green.
    expect(
      tenantSettingsDtoSchema.safeParse({ ...settings, auth: { providers: [] } }).success,
    ).toBe(false);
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
