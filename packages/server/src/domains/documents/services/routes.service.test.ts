import { describe, expect, it } from "vitest";
import type { DocumentDTO } from "../../../kernel/documents/ports";
import { ConflictError, ValidationError } from "../../../kernel/errors/domain-error";
import { createCursorCodec } from "../../../kernel/http/pagination";
import { documentRow, ORG } from "../test-helpers";
import { validateContentTypeName } from "./content-type-validation";
import {
  assertRouteCursorPosition,
  canonicalRouteLocale,
  canonicalRoutePath,
  createRoutesService,
  normalizeRoutePath,
  ROUTE_LIST_CURSOR_KIND,
  routeListFingerprint,
} from "./routes.service";

const testCodec = createCursorCodec({ keys: [{ version: "k1", secret: "a".repeat(64) }] });

function row(
  id: string,
  type: string,
  data: Record<string, unknown>,
  patch: Partial<DocumentDTO> = {},
): DocumentDTO {
  return { ...documentRow(id, type), data, status: "published", ...patch };
}

function routeStorage(
  initial: DocumentDTO[] = [],
  layoutStates: Record<string, "published" | "draft" | "archived" | "missing"> = {},
  settings: {
    locales?: string[];
    defaultLocale?: string;
    missingLocalePolicy?: "redirect" | "not_found";
  } = {},
) {
  const rows = new Map(initial.map((entry) => [entry.id, entry]));
  let sequence = 0;
  const lookups: Array<{ orgId: string; path: string; locale: string }> = [];

  const storage = {
    getTenantSettings: async () => ({
      locales: ["en-US", "fr-FR", "de-DE"],
      defaultLocale: "en-US",
      missingLocalePolicy: "redirect",
      ...settings,
    }),
    async findPublishedRouteByPath(orgId: string, path: string, locale: string) {
      lookups.push({ orgId, path, locale });
      return (
        [...rows.values()].find(
          (entry) =>
            entry.orgId === orgId &&
            entry.type === "route" &&
            entry.status === "published" &&
            entry.environment === "live" &&
            entry.data.path === path &&
            entry.data.locale === locale,
        ) ?? null
      );
    },
    async findDocumentById(orgId: string, id: string) {
      const entry = rows.get(id);
      return entry && entry.orgId === orgId ? entry : null;
    },
    async findDocument(
      orgId: string,
      type: string,
      key: string,
      segment = "default",
      environment = "live",
    ) {
      if (type !== "layout") return null;
      const state = layoutStates[key] ?? "published";
      if (state === "missing") return null;
      return row(
        `layout-${key}`,
        "layout",
        { spec: { root: "", elements: {} } },
        { orgId, key, segment, environment, status: state },
      );
    },
    async listDocuments(orgId: string, filters?: { type?: string }) {
      return [...rows.values()].filter(
        (entry) =>
          entry.orgId === orgId &&
          (!filters?.type || entry.type === filters.type) &&
          (filters?.limit === undefined || filters.limit > 0),
      );
    },
    async listRouteRows(
      orgId: string,
      filter: {
        q: string | null;
        status: string | null;
        layoutRef: string | null;
        locale?: string | null;
      },
      page: { limit: number; position: readonly [string, string] | null },
    ) {
      const needle = filter.q?.toLowerCase() ?? null;
      const cursorValue = (entry: DocumentDTO) => String(entry.updatedAt.getTime() * 1000);
      const matches = [...rows.values()]
        .filter(
          (entry) =>
            entry.orgId === orgId &&
            entry.type === "route" &&
            (!filter.status || entry.status === filter.status) &&
            (!filter.layoutRef || entry.data.layoutRef === filter.layoutRef) &&
            (!filter.locale || entry.data.locale === filter.locale) &&
            (!needle ||
              [entry.data.path, entry.data.layoutRef, entry.data.contentRef ?? ""].some((value) =>
                String(value).toLowerCase().includes(needle),
              )),
        )
        .map((entry) => ({ ...entry, cursorUpdatedAt: cursorValue(entry) }))
        .sort(
          (left, right) =>
            right.cursorUpdatedAt.localeCompare(left.cursorUpdatedAt) ||
            right.id.localeCompare(left.id),
        );
      const after = page.position
        ? matches.filter((entry) => {
            const [boundary, id] = page.position as readonly [string, string];
            return (
              entry.cursorUpdatedAt < boundary ||
              (entry.cursorUpdatedAt === boundary && entry.id < id)
            );
          })
        : matches;
      return after.slice(0, page.limit + 1);
    },
    async createDocument(
      input: {
        orgId: string;
        type: string;
        key: string;
        data: Record<string, unknown>;
        status?: string;
      },
      announce?: (created: DocumentDTO) => unknown,
    ) {
      const created = row(`route-${++sequence}`, input.type, input.data, {
        orgId: input.orgId,
        key: input.key,
        status: (input.status as DocumentDTO["status"]) ?? "draft",
      });
      rows.set(created.id, created);
      announce?.(created);
      return created;
    },
    async updateDocument(_orgId: string, id: string, data: Record<string, unknown>) {
      const existing = rows.get(id);
      if (!existing) throw new Error(`no row ${id}`);
      const next = { ...existing, data, updatedAt: new Date() };
      rows.set(id, next);
      return next;
    },
    async publishDocument(_orgId: string, id: string) {
      const existing = rows.get(id);
      if (!existing) throw new Error(`no row ${id}`);
      const next = { ...existing, status: "published" as const };
      rows.set(id, next);
      return next;
    },
    async deleteDocument(_orgId: string, id: string) {
      rows.delete(id);
    },
  };
  return {
    rows,
    lookups,
    storage: storage as unknown as Parameters<typeof createRoutesService>[0],
  };
}

describe("route path and locale canonicalization", () => {
  it("normalizes leading/trailing and duplicate slashes; keeps root", () => {
    expect(normalizeRoutePath("about/")).toBe("/about");
    expect(normalizeRoutePath("/about/")).toBe("/about");
    expect(normalizeRoutePath("/a//b")).toBe("/a/b");
    expect(canonicalRoutePath("/about/")).toBe("/about");
    expect(canonicalRoutePath(" /products//demo/ ")).toBe("/products/demo");
    expect(canonicalRoutePath("/a//b")).toBe("/a/b");
    expect(canonicalRoutePath("/")).toBe("/");
  });

  it("rejects query, fragment, whitespace and backslashes", () => {
    for (const bad of [
      "",
      "   ",
      "/about?x=1",
      "/about#top",
      "/a b",
      "\\about",
      "/a/../b",
      "/a/./b",
      "/..",
    ]) {
      expect(() => canonicalRoutePath(bad)).toThrow(ValidationError);
    }
  });

  it("canonicalizes locale tags and rejects malformed ones", () => {
    expect(canonicalRouteLocale("en-us", "en-US")).toBe("en-US");
    expect(canonicalRouteLocale(undefined, "de-DE")).toBe("de-DE");
    expect(() => canonicalRouteLocale("not a locale", "en-US")).toThrow(ValidationError);
  });
});

describe("reserved document namespace", () => {
  it("refuses tenant content types named like platform kinds, but keeps authored `page`", () => {
    for (const reserved of [
      "route",
      "layout",
      "page_tree",
      "redirect",
      "asset",
      "tenant_settings",
    ]) {
      expect(() => validateContentTypeName(reserved)).toThrow(ValidationError);
    }
    expect(() => validateContentTypeName("page")).not.toThrow();
    expect(() => validateContentTypeName("product")).not.toThrow();
    // Platform-seeded schema content types: specialised rules/runtime, but registrable through the ordinary API.
    expect(() => validateContentTypeName("auth_provider")).not.toThrow();
    expect(() => validateContentTypeName("notification_email")).not.toThrow();
  });
});

describe("createRoutesService", () => {
  it("creates a published reserved `route` document and never writes a content `page` row", async () => {
    const page = row("content-page-1", "page", {
      title: { "en-US": "Authored page" },
      body: { "en-US": "Body" },
    });
    const { storage, rows } = routeStorage([page]);
    const routes = createRoutesService(storage);

    const created = await routes.createRoute(ORG, {
      path: "about/",
      locale: "en-us",
      layoutRef: "home",
      contentRef: " page:content-page-1 ",
    });

    expect(created.type).toBe("route");
    expect(created.status).toBe("published");
    expect(created.data).toEqual({
      path: "/about",
      locale: "en-US",
      layoutRef: "home",
      contentRef: "page:content-page-1",
      translationKey: expect.any(String),
    });
    expect(created.key).not.toBe("/about");
    expect(rows.size).toBe(2);
    // The authored page row is untouched: route writes cannot alias a content entry.
    expect(rows.get("content-page-1")?.data).toEqual(page.data);
    expect(rows.get("content-page-1")?.type).toBe("page");
  });

  it("defaults the locale to the tenant default and rejects invalid input", async () => {
    const { storage } = routeStorage();
    const routes = createRoutesService(storage);
    const created = await routes.createRoute(ORG, { path: "/", layoutRef: "home" });
    expect(created.data.locale).toBe("en-US");

    await expect(
      routes.createRoute(ORG, { path: "/a?b=1", layoutRef: "home" }),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      routes.createRoute(ORG, { path: "/ok", locale: "not a locale", layoutRef: "home" }),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(routes.createRoute(ORG, { path: "/ok", layoutRef: "  " })).rejects.toBeInstanceOf(
      ValidationError,
    );
  });

  it("assigns a stable translation key and keeps it when a variant is added", async () => {
    const { storage } = routeStorage();
    const routes = createRoutesService(storage);
    const en = await routes.createRoute(ORG, {
      path: "/about",
      locale: "en-US",
      layoutRef: "home",
    });
    const key = en.data.translationKey;
    expect(key).toBeTruthy();

    const renamed = await routes.updateRoute(ORG, en.id, { path: "/company" });
    expect(renamed.data.translationKey).toBe(key);

    const fr = await routes.createRoute(ORG, {
      path: "/a-propos",
      locale: "fr-FR",
      layoutRef: "home",
      translationKey: key,
    });
    expect(fr.data.translationKey).toBe(key);
  });

  it("refuses paths reserved by the platform or the layout catalogue for every route caller", async () => {
    const { storage } = routeStorage();
    const routes = createRoutesService(storage);

    for (const path of [
      "/admin/settings",
      "/api/l87",
      "/account/security",
      "/login",
      "/signup",
      "/f/form",
    ]) {
      await expect(routes.createRoute(ORG, { path, layoutRef: "home" })).rejects.toMatchObject({
        details: { field: "path" },
      });
    }
    // `/account` itself is storefront, matching the client authority; only the catalogue's declared
    // account pages are reserved.
    const storefront = await routes.createRoute(ORG, { path: "/account", layoutRef: "home" });
    expect(storefront.data.path).toBe("/account");
  });

  it("keeps editing legacy reserved-path rows without a path change, but refuses moving to a reserved path", async () => {
    const legacy = row("legacy-route", "route", {
      path: "/login",
      locale: "en-US",
      layoutRef: "home",
      contentRef: null,
    });
    const { storage } = routeStorage([legacy]);
    const routes = createRoutesService(storage);

    const updated = await routes.updateRoute(ORG, "legacy-route", { layoutRef: "home" });
    expect(updated.data.path).toBe("/login");
    await expect(
      routes.updateRoute(ORG, "legacy-route", { path: "/admin/other", layoutRef: "home" }),
    ).rejects.toMatchObject({ details: { field: "path" } });
  });

  it("refuses a duplicate canonical path+locale across trailing-slash spellings", async () => {
    const { storage, rows } = routeStorage();
    const routes = createRoutesService(storage);
    await routes.createRoute(ORG, { path: "/about", layoutRef: "home" });
    await expect(
      routes.createRoute(ORG, { path: "/about/", layoutRef: "other" }),
    ).rejects.toBeInstanceOf(ConflictError);
    expect(rows.size).toBe(1);
  });

  it("lists only `route` documents and can never see a legacy routing-shaped `page` row", async () => {
    const legacy = row("legacy-routing", "page", { layoutRef: "home", contentRef: "" });
    const { storage } = routeStorage([legacy]);
    const routes = createRoutesService(storage, undefined, { cursorCodec: testCodec });
    await routes.createRoute(ORG, { path: "/b", layoutRef: "home" });
    await routes.createRoute(ORG, { path: "/a", layoutRef: "home", locale: "fr-FR" });

    const listed = await routes.listRoutes(
      ORG,
      { q: null, status: null, layoutRef: null, locale: null },
      { limit: 50, position: null },
    );
    expect(listed.items.map((entry) => `${entry.data.locale}:${entry.data.path}`).sort()).toEqual([
      "en-US:/b",
      "fr-FR:/a",
    ]);
    expect(listed.items.some((entry) => entry.id === legacy.id)).toBe(false);
    expect(listed.nextCursor).toBeNull();
    expect(await routes.getRoute(ORG, legacy.id)).toBeNull();
  });

  it("resolves the URL's locale prefix and falls back to the default page only as a redirect", async () => {
    const aboutPage = row("about", "page", { title: { "en-US": "About" } });
    const { storage, lookups } = routeStorage([aboutPage]);
    const routes = createRoutesService(storage);
    await routes.createRoute(ORG, {
      path: "/about",
      locale: "en-US",
      layoutRef: "about-layout",
      contentRef: "page:about",
    });
    await routes.createRoute(ORG, { path: "/a-propos", locale: "fr-FR", layoutRef: "fr-layout" });

    const exact = await routes.resolveUrl(ORG, "/fr-fr/a-propos?utm=1");
    expect(exact).toMatchObject({
      kind: "route",
      path: "/a-propos",
      locale: "fr-FR",
      canonicalUrl: "/fr-fr/a-propos",
      route: { layoutRef: "fr-layout", contentRef: null },
    });

    // An enabled locale with no variant does not serve the default layout under the localized URL: it
    // redirects to the default-language canonical URL.
    const fallback = await routes.resolveUrl(ORG, "/de-de/about");
    expect(fallback).toMatchObject({
      kind: "redirect",
      status: 302,
      to: "/about",
      reason: "missing_locale",
    });
    expect(lookups).toContainEqual({ orgId: ORG, path: "/about", locale: "en-US" });

    expect(await routes.resolveUrl(ORG, "/missing")).toMatchObject({
      kind: "not_found",
      path: "/missing",
    });
  });

  it("redirects non-canonical prefixes and path spellings to the canonical URL", async () => {
    const { storage } = routeStorage();
    const routes = createRoutesService(storage);
    await routes.createRoute(ORG, { path: "/a/b", layoutRef: "home" });
    await routes.createRoute(ORG, { path: "/about", layoutRef: "home" });
    await routes.createRoute(ORG, { path: "/a-propos", locale: "fr-FR", layoutRef: "fr" });

    expect(await routes.resolveUrl(ORG, "/a//b")).toMatchObject({
      kind: "redirect",
      status: 301,
      to: "/a/b",
    });
    expect(await routes.resolveUrl(ORG, "/en-us/about")).toMatchObject({
      kind: "redirect",
      status: 301,
      to: "/about",
    });
    expect(await routes.resolveUrl(ORG, "/FR-fr/a-propos")).toMatchObject({
      kind: "redirect",
      status: 301,
      to: "/fr-fr/a-propos",
    });
  });

  it("rejects dot-segment routes and never resolves them through URL normalization", async () => {
    const { storage } = routeStorage();
    const routes = createRoutesService(storage);
    await expect(
      routes.createRoute(ORG, { path: "/a/../b", layoutRef: "home" }),
    ).rejects.toMatchObject({ details: { field: "path" } });

    await routes.createRoute(ORG, { path: "/b", layoutRef: "home" });
    expect(await routes.resolveUrl(ORG, "/b")).toMatchObject({ kind: "route", path: "/b" });
    expect(await routes.resolveUrl(ORG, "/a/../b")).toMatchObject({ kind: "not_found" });
    expect(await routes.resolveUrl(ORG, "https://shop.test/a/../b")).toMatchObject({
      kind: "not_found",
    });
    expect(await routes.resolveUrl(ORG, "/a/%2e%2e/b")).toMatchObject({ kind: "not_found" });
  });

  it("honors the missing-locale policy and never falls back for the default locale", async () => {
    const { storage } = routeStorage([], {}, { missingLocalePolicy: "not_found" });
    const routes = createRoutesService(storage);
    await routes.createRoute(ORG, { path: "/about", layoutRef: "home" });

    expect(await routes.resolveUrl(ORG, "/fr-fr/about")).toMatchObject({
      kind: "not_found",
      locale: "fr-FR",
    });
    expect(await routes.resolveUrl(ORG, "/about")).toMatchObject({ kind: "route" });
  });

  it("validates route locales and reserves locale prefixes under every locale", async () => {
    const { storage } = routeStorage();
    const routes = createRoutesService(storage);

    await expect(
      routes.createRoute(ORG, { path: "/es", locale: "es-ES", layoutRef: "home" }),
    ).rejects.toMatchObject({ details: { field: "locale" } });
    await expect(
      routes.createRoute(ORG, { path: "/fr-fr/about", layoutRef: "home" }),
    ).rejects.toMatchObject({ details: { field: "path" } });
    // A non-default locale stores the same locale-relative path; the URL prefix is derived, never stored.
    await expect(
      routes.createRoute(ORG, { path: "/fr-fr/about", locale: "fr-FR", layoutRef: "home" }),
    ).rejects.toMatchObject({ details: { field: "path" } });
    await expect(
      routes.createRoute(ORG, { path: "/about", locale: "fr-FR", layoutRef: "home" }),
    ).resolves.toMatchObject({ data: { path: "/about", locale: "fr-FR" } });
  });

  it("preview locale overrides resolve a localized variant without navigating", async () => {
    const { storage } = routeStorage();
    const routes = createRoutesService(storage);
    await routes.createRoute(ORG, { path: "/about", locale: "en-US", layoutRef: "en" });
    await routes.createRoute(ORG, { path: "/about", locale: "fr-FR", layoutRef: "fr" });

    expect(await routes.resolveUrl(ORG, "/about", { localeOverride: "fr-FR" })).toMatchObject({
      kind: "route",
      locale: "fr-FR",
      path: "/about",
      canonicalUrl: "/fr-fr/about",
      route: { layoutRef: "fr" },
    });
  });

  it("rejects missing or unpublished layout/content targets on create and update", async () => {
    const page = row("page-1", "page", { title: { "en-US": "Live" } });
    const draftPage = row(
      "page-draft",
      "page",
      { title: { "en-US": "Draft" } },
      { status: "draft" },
    );
    const archivedPage = row(
      "page-archived",
      "page",
      { title: { "en-US": "Archived" } },
      { status: "archived" },
    );
    const product = row("product-1", "product", { title: { "en-US": "Product" } });
    const { storage } = routeStorage([page, draftPage, archivedPage, product], {
      "missing-layout": "missing",
      "draft-layout": "draft",
    });
    const routes = createRoutesService(storage);

    await expect(
      routes.createRoute(ORG, { path: "/missing-layout", layoutRef: "missing-layout" }),
    ).rejects.toMatchObject({ details: { field: "layoutRef" } });
    await expect(
      routes.createRoute(ORG, { path: "/draft-layout", layoutRef: "draft-layout" }),
    ).rejects.toMatchObject({ details: { field: "layoutRef" } });
    await expect(
      routes.createRoute(ORG, {
        path: "/missing-content",
        layoutRef: "home",
        contentRef: "page:nope",
      }),
    ).rejects.toMatchObject({ details: { field: "contentRef" } });
    await expect(
      routes.createRoute(ORG, {
        path: "/wrong-type",
        layoutRef: "home",
        contentRef: "page:product-1",
      }),
    ).rejects.toMatchObject({ details: { field: "contentRef" } });
    await expect(
      routes.createRoute(ORG, {
        path: "/draft-content",
        layoutRef: "home",
        contentRef: "page:page-draft",
      }),
    ).rejects.toMatchObject({ details: { field: "contentRef" } });
    await expect(
      routes.createRoute(ORG, {
        path: "/archived-content",
        layoutRef: "home",
        contentRef: "page:page-archived",
      }),
    ).rejects.toMatchObject({ details: { field: "contentRef" } });
    await expect(
      routes.createRoute(ORG, { path: "/malformed", layoutRef: "home", contentRef: "page-only" }),
    ).rejects.toMatchObject({ details: { field: "contentRef" } });

    const created = await routes.createRoute(ORG, {
      path: "/live",
      layoutRef: "home",
      contentRef: "page:page-1",
    });
    await expect(
      routes.updateRoute(ORG, created.id, { contentRef: "page:page-draft" }),
    ).rejects.toMatchObject({ details: { field: "contentRef" } });
    expect((await routes.getRoute(ORG, created.id))?.data.contentRef).toBe("page:page-1");
  });

  it("leaves a route row intact when its target is retired later; resolution reports the binding", async () => {
    const page = row("page-1", "page", { title: { "en-US": "Live" } });
    const { storage, rows } = routeStorage([page]);
    const routes = createRoutesService(storage);
    const created = await routes.createRoute(ORG, {
      path: "/retired",
      layoutRef: "home",
      contentRef: "page:page-1",
    });
    // Retirement is a later lifecycle event, not cascaded into the route table.
    rows.set("page-1", { ...page, status: "archived" });
    const resolved = await routes.resolveUrl(ORG, "/retired");
    expect(resolved).toMatchObject({
      kind: "route",
      route: { routeId: created.id, contentRef: "page:page-1" },
    });
    // A later save is refused until the reference is repaired.
    await expect(routes.updateRoute(ORG, created.id, { path: "/retired-2" })).rejects.toMatchObject(
      {
        details: { field: "contentRef" },
      },
    );
  });

  it("updates in place without changing the opaque key and rejects a move onto another route", async () => {
    const { storage, rows } = routeStorage();
    const routes = createRoutesService(storage);
    const first = await routes.createRoute(ORG, { path: "/one", layoutRef: "home" });
    await routes.createRoute(ORG, { path: "/two", layoutRef: "home" });

    const updated = await routes.updateRoute(ORG, first.id, {
      path: "/one-renamed/",
      locale: "fr-fr",
      contentRef: null,
    });
    expect(updated.id).toBe(first.id);
    expect(updated.key).toBe(first.key);
    expect(updated.data).toMatchObject({ path: "/one-renamed", locale: "fr-FR", contentRef: null });

    await expect(
      routes.updateRoute(ORG, first.id, { path: "/two", locale: "en-US" }),
    ).rejects.toBeInstanceOf(ConflictError);
    expect(rows.get(first.id)?.data.path).toBe("/one-renamed");
    await expect(routes.updateRoute(ORG, "missing", { path: "/x" })).rejects.toThrow(
      "Route not found",
    );
  });

  it("deletes a route row and leaves content pages alone", async () => {
    const page = row("content-page-1", "page", { title: { "en-US": "Authored page" } });
    const { storage, rows } = routeStorage([page]);
    const routes = createRoutesService(storage);
    const created = await routes.createRoute(ORG, { path: "/x", layoutRef: "home" });
    await routes.deleteRoute(ORG, created.id);
    expect(await routes.getRoute(ORG, created.id)).toBeNull();
    expect(rows.get(page.id)).toEqual(page);
  });

  it("pages the route list by updatedAt DESC then id DESC with a factual nextCursor", async () => {
    const updatedAt = new Date("2026-12-16T12:00:00.000Z");
    const micros = String(updatedAt.getTime() * 1000);
    const seeded = ["r-c", "r-a", "r-b"].map((id) =>
      row(
        id,
        "route",
        { path: `/${id}`, locale: "en-US", layoutRef: "home", contentRef: null },
        { updatedAt },
      ),
    );
    const { storage, rows } = routeStorage(seeded);
    const routes = createRoutesService(storage, undefined, { cursorCodec: testCodec });
    const filter = { q: null, status: null, layoutRef: null, locale: null };

    const first = await routes.listRoutes(ORG, filter, { limit: 2, position: null });
    expect(first.items.map((entry) => entry.id)).toEqual(["r-c", "r-b"]);
    expect(first.nextCursor).not.toBeNull();
    expect(
      testCodec.decode<readonly [string, string]>(first.nextCursor as string, {
        kind: ROUTE_LIST_CURSOR_KIND,
        fingerprint: routeListFingerprint(filter),
      }),
    ).toEqual([micros, "r-b"]);

    // A different filter/query cannot reuse the cursor position.
    expect(() =>
      testCodec.decode(first.nextCursor as string, {
        kind: ROUTE_LIST_CURSOR_KIND,
        fingerprint: routeListFingerprint({ ...filter, status: "published" }),
      }),
    ).toThrow();

    const second = await routes.listRoutes(ORG, filter, {
      limit: 2,
      position: [micros, "r-b"],
    });
    expect(second.items.map((entry) => entry.id)).toEqual(["r-a"]);
    expect(second.nextCursor).toBeNull();
    expect(rows.size).toBe(3);
  });

  it("applies q/status/layout filters and refuses malformed cursor positions", async () => {
    const seeded = [
      row("r-1", "route", {
        path: "/products/sneakers",
        locale: "en-US",
        layoutRef: "product-detail",
        contentRef: "product:blue-sneakers",
      }),
      row(
        "r-2",
        "route",
        {
          path: "/about",
          locale: "en-US",
          layoutRef: "about",
          contentRef: null,
        },
        { status: "draft" },
      ),
    ];
    const { storage } = routeStorage(seeded);
    const routes = createRoutesService(storage, undefined, { cursorCodec: testCodec });
    const page = { limit: 50, position: null };

    expect(
      (
        await routes.listRoutes(
          ORG,
          { q: "sneakers", status: null, layoutRef: null, locale: null },
          page,
        )
      ).items.map((entry) => entry.id),
    ).toEqual(["r-1"]);
    expect(
      (
        await routes.listRoutes(
          ORG,
          { q: "product-detail", status: null, layoutRef: null, locale: null },
          page,
        )
      ).items,
    ).toHaveLength(1);
    expect(
      (
        await routes.listRoutes(
          ORG,
          { q: null, status: null, layoutRef: "about", locale: null },
          page,
        )
      ).items.map((entry) => entry.id),
    ).toEqual(["r-2"]);
    expect(
      (
        await routes.listRoutes(
          ORG,
          { q: null, status: "draft", layoutRef: null, locale: null },
          page,
        )
      ).items.map((entry) => entry.id),
    ).toEqual(["r-2"]);

    expect(() => assertRouteCursorPosition(["not-micros", "r-1"])).toThrow(/cursor/);
    expect(() => assertRouteCursorPosition([microsForTest(), "not-a-uuid"])).toThrow(/cursor/);
  });
});

function microsForTest(): string {
  return "1797000000000000";
}

describe("archived routes are read-only", () => {
  it("refuses an update that would otherwise auto-publish the row", async () => {
    const archived = row(
      "route-archived",
      "route",
      { path: "/archived", locale: "en-US", layoutRef: "home" },
      { status: "archived" },
    );
    const { storage, rows } = routeStorage([archived]);
    const routes = createRoutesService(storage);

    await expect(routes.updateRoute(ORG, archived.id, { path: "/renamed" })).rejects.toThrow(
      "Archived documents are read-only",
    );
    expect(rows.get(archived.id)?.status).toBe("archived");
    expect(rows.get(archived.id)?.data.path).toBe("/archived");
  });
});
