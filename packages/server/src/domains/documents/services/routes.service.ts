import { randomUUID } from "node:crypto";
import {
  canonicalLocaleTag,
  localePrefixOwner,
  localeUrlPrefix,
  localizedRouteUrl,
  normalizeLocalizedPath,
  parseLocalizedRoutePath,
  resolveSiteLocaleConfig,
  type SiteLocaleConfig,
  stripLocalePrefix,
} from "@noname/documents";
import { layoutEntry, orgMayOwnLayout } from "@noname/layout-defaults";
import type {
  CreateRouteInput,
  DocumentDTO,
  DocumentRowStore,
  ResolvedRoute,
  ResolveRouteOptions,
  RouteCursorPosition,
  RouteData,
  RouteDocumentStore,
  RouteDTO,
  RouteListFilter,
  RouteListPageQuery,
  RouteResolution,
  RouteService,
  TenantSettingsStore,
  UpdateRouteInput,
} from "../../../kernel/documents/ports";
import { ConflictError, NotFoundError, ValidationError } from "../../../kernel/errors/domain-error";
import {
  type CursorCodec,
  cursorCodecFromEnv,
  InvalidCursorError,
  pageCursorFingerprint,
  pageFromRows,
} from "../../../kernel/http/pagination";
import { noteSwallowed } from "../../../platform/swallowed";
import { RouteEvents } from "../events";
import { assertDocumentWritable, isPublished } from "../shared/document-status";
import type { SettingsReader } from "../shared/settings-reader";
import { storageSettingsReader } from "../shared/settings-reader";
import { isReservedRoutePath } from "./reserved-paths";

/** RouteStores: the shared row store, the indexed route lookup and tenant locale settings. */
type RouteStores = DocumentRowStore &
  RouteDocumentStore &
  Pick<TenantSettingsStore, "getTenantSettings">;

/**
 * Normalize a URL path for route matching ("/about/" -> "/about", "about" -> "/about").
 *
 * The storefront and the route API both use this one spelling, so a rule written as `/about/` is found when the
 * request asks for `/about`. Write-time validation is stricter (`canonicalRoutePath`); this function stays total
 * because the edge passes arbitrary request URLs through it.
 */
export function normalizeRoutePath(url: string): string {
  return normalizeLocalizedPath(url);
}

/** The raw path part of a URL-shaped string, before WHATWG URL dot-segment normalization. */
function rawPathOf(url: string): string {
  const withoutQuery = url.split(/[?#]/, 1)[0] ?? "";
  const scheme = /^[a-zA-Z][a-zA-Z\d+.-]*:\/\//.exec(withoutQuery);
  if (!scheme) return withoutQuery;
  const rest = withoutQuery.slice(scheme[0].length);
  const slash = rest.indexOf("/");
  return slash === -1 ? "/" : rest.slice(slash);
}

/**
 * Whether a raw path or URL contains a `.` or `..` segment (including percent-encoded spellings).
 *
 * `new URL()` silently collapses those segments, so a route written as `/a/../b` would be stored
 * literally but looked up as `/b` — or, worse, let a crafted lookup escape its intended prefix.
 * Dot segments are therefore not route identities: writes refuse them and lookups answer "no route".
 */
export function hasDotSegmentPath(raw: string): boolean {
  return rawPathOf(raw)
    .split("/")
    .some((segment) => {
      let decoded = segment;
      try {
        decoded = decodeURIComponent(segment);
      } catch (cause) {
        noteSwallowed("documents.route-dot-segment-decode", cause);
      }
      return decoded === "." || decoded === "..";
    });
}

/** The request URL may be absolute or relative: match by its pathname, never its query or hash. */
export function routePathFromUrl(url: string): string {
  try {
    return normalizeRoutePath(new URL(url, "http://localhost").pathname);
  } catch (cause) {
    noteSwallowed("documents.route-path-from-url", cause);
    return normalizeRoutePath(url.split(/[?#]/, 1)[0] ?? "/");
  }
}

/**
 * Validate and canonicalize the operator-supplied path before it is stored or compared.
 *
 * Leading slash is added and trailing/duplicate slashes are removed; query strings, fragments, whitespace and
 * backslashes are rejected because they are not part of a route's path identity. The DB unique index is over this
 * canonical value, so `/about` and `/about/` cannot become two routes.
 */
export function canonicalRoutePath(raw: unknown): string {
  if (typeof raw !== "string") throw new ValidationError("path", "path must be a string");
  const trimmed = raw.trim();
  if (!trimmed) throw new ValidationError("path", "path is required");
  if (/[?#\s\\]/.test(trimmed)) {
    throw new ValidationError(
      "path",
      "path must be a URL path without query, fragment, whitespace or backslashes",
    );
  }
  if (hasDotSegmentPath(trimmed)) {
    throw new ValidationError("path", "path must not contain dot segments");
  }
  return normalizeRoutePath(trimmed);
}

/** Canonical BCP 47 locale (the same spelling the edge resolves), or the tenant's default locale when omitted. */
export function canonicalRouteLocale(raw: unknown, fallback: string): string {
  const candidate = typeof raw === "string" && raw.trim() ? raw.trim() : fallback;
  const canonical = canonicalLocaleTag(candidate);
  if (!canonical) throw new ValidationError("locale", `'${candidate}' is not a valid locale`);
  return canonical;
}

function canonicalLayoutRef(raw: unknown): string {
  if (typeof raw !== "string" || !raw.trim()) {
    throw new ValidationError("layoutRef", "layoutRef must be a non-empty string");
  }
  return raw.trim();
}

function canonicalContentRef(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "string") {
    throw new ValidationError("contentRef", "contentRef must be a string or null");
  }
  const trimmed = raw.trim();
  return trimmed ? trimmed : null;
}

function validateRouteShape(
  input: {
    path: unknown;
    locale: unknown;
    layoutRef: unknown;
    contentRef: unknown;
    translationKey?: unknown;
    site: SiteLocaleConfig;
  },
  options: { allowReservedPath?: boolean } = {},
): RouteData {
  const path = canonicalRoutePath(input.path);
  if (!options.allowReservedPath && isReservedRoutePath(path)) {
    throw new ValidationError("path", "path is reserved by the platform");
  }
  const locale = canonicalRouteLocale(input.locale, input.site.defaultLocale);
  if (!input.site.locales.includes(locale)) {
    throw new ValidationError("locale", `locale '${locale}' is not enabled for this tenant`);
  }
  // A route stores its path within the locale. The URL prefix is never typed or stored, for either
  // the default locale or a non-default one: an enabled locale's prefix would make the route
  // unreachable (or double-prefixed).
  const conflict = localePrefixOwner(path, input.site.locales);
  if (conflict) {
    throw new ValidationError(
      "path",
      `path must be relative to the locale — '/${localeUrlPrefix(conflict)}' is a reserved locale prefix`,
    );
  }
  return {
    path,
    locale,
    layoutRef: canonicalLayoutRef(input.layoutRef),
    contentRef: canonicalContentRef(input.contentRef),
    translationKey:
      typeof input.translationKey === "string" && input.translationKey.trim()
        ? input.translationKey.trim()
        : randomUUID(),
  };
}

/** Parse `product:uuid` into type + document id. Malformed refs are a validation error, never a skipped target. */
function routeContentTarget(ref: string): { type: string; id: string } | null {
  const colon = ref.indexOf(":");
  if (colon <= 0 || colon === ref.length - 1) return null;
  return { type: ref.slice(0, colon), id: ref.slice(colon + 1) };
}

/**
 * Route targets must exist, have the right type, and be live+published when a route is written.
 *
 * - `layoutRef` is a layout template name: a build-owned catalogue layout is always available;
 *   an org-owned/tenant-created layout needs a published `layout` row for the default segment.
 * - `contentRef` is `type:id`: the row must be that content type, live and published.
 *
 * Retirement is deliberately not cascaded: deleting/archiving/unpublishing a target later leaves
 * the route row unchanged. The storefront then resolves the layout or content as missing (layout:
 * no page; optional content: layout renders without the content merge). A later route update
 * re-runs this validation, so a retired target cannot be saved as-is.
 */
async function assertRouteTargets(
  storage: RouteStores,
  orgId: string,
  data: RouteData,
): Promise<void> {
  const builtInProductLayout =
    layoutEntry(data.layoutRef) !== undefined && !orgMayOwnLayout(data.layoutRef);
  if (!builtInProductLayout) {
    const layout = await storage.findDocument(orgId, "layout", data.layoutRef, "default", "live");
    if (!layout || layout.orgId !== orgId || layout.type !== "layout" || !isPublished(layout)) {
      throw new ValidationError(
        "layoutRef",
        `layout '${data.layoutRef}' does not exist as a published live layout`,
      );
    }
  }
  if (data.contentRef) {
    const target = routeContentTarget(data.contentRef);
    if (!target) {
      throw new ValidationError("contentRef", "contentRef must be the form '<type>:<document id>'");
    }
    const content = await storage.findDocumentById(orgId, target.id);
    if (
      !content ||
      content.orgId !== orgId ||
      content.type !== target.type ||
      content.environment !== "live" ||
      !isPublished(content)
    ) {
      throw new ValidationError(
        "contentRef",
        `content '${data.contentRef}' does not exist as a published live entry of type '${target.type}'`,
      );
    }
  }
}

/** Reads a stored route's validated data. A row whose stored shape is not a route is a server bug, not a miss. */
function routeData(row: DocumentDTO): RouteData {
  const data = row.data;
  if (
    typeof data.path !== "string" ||
    typeof data.locale !== "string" ||
    typeof data.layoutRef !== "string"
  ) {
    throw new ValidationError("route", `route document ${row.id} has an invalid data shape`);
  }
  return {
    path: data.path,
    locale: data.locale,
    layoutRef: data.layoutRef,
    contentRef: typeof data.contentRef === "string" ? data.contentRef : null,
    translationKey:
      typeof data.translationKey === "string" && data.translationKey.trim()
        ? data.translationKey
        : row.id,
  };
}

function toRouteDTO(row: DocumentDTO): RouteDTO {
  return { ...row, type: "route", data: routeData(row) };
}

/** Stable collection kind for admin route-list cursors. */
export const ROUTE_LIST_CURSOR_KIND = "documents.routes.list";

/**
 * Canonical cursor binding: every filter/search in a fixed key order. `limit` and `cursor` are
 * deliberately absent (limit may change between pages; a cursor cannot include itself).
 */
export function routeListFingerprint(filter: RouteListFilter): string {
  return pageCursorFingerprint({
    filters: {
      q: filter.q,
      status: filter.status,
      layoutRef: filter.layoutRef,
      locale: filter.locale,
    },
    sort: "updatedAt:desc,id:desc",
  });
}

const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The codec authenticates primitives; this collection owns `[updatedAtMicros, id]`. */
export function assertRouteCursorPosition(raw: readonly unknown[]): RouteCursorPosition {
  if (raw.length !== 2) throw new InvalidCursorError("malformed");
  const [updatedAtMicros, id] = raw;
  if (typeof updatedAtMicros !== "string" || !/^\d{1,20}$/.test(updatedAtMicros)) {
    throw new InvalidCursorError("malformed");
  }
  if (typeof id !== "string" || !UUID_SHAPE.test(id)) throw new InvalidCursorError("malformed");
  return [updatedAtMicros, id] as const;
}

function toResolvedRoute(row: DocumentDTO): ResolvedRoute {
  const data = routeData(row);
  return {
    routeId: row.id,
    path: data.path,
    locale: data.locale,
    layoutRef: data.layoutRef,
    contentRef: data.contentRef,
    translationKey: data.translationKey,
  };
}

export function createRoutesService(
  storage: RouteStores,
  readSettings: SettingsReader = storageSettingsReader(storage),
  options: { cursorCodec?: CursorCodec } = {},
): RouteService {
  let processCodec: CursorCodec | null = options.cursorCodec ?? null;
  const resolveCodec = (): CursorCodec => {
    if (!processCodec) processCodec = cursorCodecFromEnv();
    return processCodec;
  };

  async function siteLocales(orgId: string): Promise<SiteLocaleConfig> {
    const settings = await readSettings(orgId);
    return resolveSiteLocaleConfig(settings ?? {});
  }

  async function requireRoute(orgId: string, id: string): Promise<DocumentDTO> {
    const row = await storage.findDocumentById(orgId, id);
    if (!row || row.orgId !== orgId || row.type !== "route") {
      throw new NotFoundError("Route", id);
    }
    return row;
  }

  return {
    codec: resolveCodec,

    async resolveUrl(orgId, url, options: ResolveRouteOptions = {}): Promise<RouteResolution> {
      const site = await siteLocales(orgId);
      // URL normalization would turn `/a/../b` into `/b`; dot-segment input is not a route.
      if (hasDotSegmentPath(url)) {
        const path = routePathFromUrl(url);
        return { kind: "not_found", locale: site.defaultLocale, path, reason: "missing_route" };
      }
      const rawPath = rawPathOf(url);
      const parsed = parseLocalizedRoutePath(rawPath, {
        locales: site.locales,
        defaultLocale: site.defaultLocale,
      });
      const override = canonicalLocaleTag(options.localeOverride);
      const locale = override ?? parsed.locale;
      let path = parsed.path;
      if (override) {
        // Preview may name a locale that is no longer enabled. Strip that locale's prefix explicitly,
        // otherwise its canonical URL would be looked up as a path under the default locale.
        path = stripLocalePrefix(rawPath, override) ?? parsed.path;
      }
      const redirects = options.redirects !== false && !override;
      const row = await storage.findPublishedRouteByPath(orgId, path, locale);
      const canonicalUrl = localizedRouteUrl(path, locale, site.defaultLocale);

      if (row) {
        if (redirects && parsed.needsCanonicalRedirect) {
          return {
            kind: "redirect",
            to: parsed.canonicalPath,
            status: 301,
            reason: "canonical",
            locale,
            path,
          };
        }
        return {
          kind: "route",
          route: toResolvedRoute(row),
          locale,
          path,
          canonicalUrl,
        };
      }

      if (redirects && locale !== site.defaultLocale && site.missingLocalePolicy === "redirect") {
        const fallback = await storage.findPublishedRouteByPath(orgId, path, site.defaultLocale);
        if (fallback) {
          return {
            kind: "redirect",
            to: localizedRouteUrl(path, site.defaultLocale, site.defaultLocale),
            status: 302,
            reason: "missing_locale",
            locale,
            path,
          };
        }
      }
      return { kind: "not_found", locale, path, reason: "missing_route" };
    },

    async listRoutes(orgId, filter, page: RouteListPageQuery) {
      const rows = await storage.listRouteRows(orgId, filter, page);
      const built = pageFromRows(
        rows,
        page.limit,
        (row) => [row.cursorUpdatedAt, row.id] as const,
        {
          codec: resolveCodec(),
          kind: ROUTE_LIST_CURSOR_KIND,
          fingerprint: routeListFingerprint(filter),
        },
      );
      return { items: built.items.map(toRouteDTO), nextCursor: built.nextCursor };
    },

    async getRoute(orgId, id) {
      const row = await storage.findDocumentById(orgId, id);
      if (!row || row.orgId !== orgId || row.type !== "route") return null;
      return toRouteDTO(row);
    },

    async createRoute(orgId, input: CreateRouteInput) {
      const site = await siteLocales(orgId);
      const data = validateRouteShape({
        path: input.path,
        locale: input.locale,
        layoutRef: input.layoutRef,
        contentRef: input.contentRef,
        translationKey: input.translationKey,
        site,
      });
      await assertRouteTargets(storage, orgId, data);
      const duplicate = await storage.findPublishedRouteByPath(orgId, data.path, data.locale);
      if (duplicate) {
        throw new ConflictError(`A route already exists for ${data.path} (${data.locale})`, {
          path: data.path,
          locale: data.locale,
        });
      }
      const created = await storage.createDocument(
        {
          orgId,
          type: "route",
          // The row key is an opaque stable id: path+locale is the route's identity and is enforced by the unique
          // expression index, so editing either field never needs a row-key rewrite (and never collides on it).
          key: randomUUID(),
          segment: "default",
          data: { ...data },
          status: "published",
        },
        (row) => ({
          topic: RouteEvents.CREATED,
          payload: { orgId, id: row.id, path: data.path, locale: data.locale },
        }),
      );
      return toRouteDTO(created);
    },

    async updateRoute(orgId, id, input: UpdateRouteInput) {
      const existing = await requireRoute(orgId, id);
      assertDocumentWritable(existing);
      const current = routeData(existing);
      const site = await siteLocales(orgId);
      const data = validateRouteShape(
        {
          path: input.path === undefined ? current.path : input.path,
          locale: input.locale === undefined ? current.locale : input.locale,
          layoutRef: input.layoutRef === undefined ? current.layoutRef : input.layoutRef,
          contentRef: input.contentRef === undefined ? current.contentRef : input.contentRef,
          translationKey: current.translationKey,
          site,
        },
        {
          // Existing rows may predate the reserved rule. Only a path change can violate it; editing
          // another field on a legacy row must continue to work.
          allowReservedPath:
            input.path === undefined || canonicalRoutePath(input.path) === current.path,
        },
      );
      await assertRouteTargets(storage, orgId, data);
      if (data.path !== current.path || data.locale !== current.locale) {
        const duplicate = await storage.findPublishedRouteByPath(orgId, data.path, data.locale);
        if (duplicate && duplicate.id !== existing.id) {
          throw new ConflictError(`A route already exists for ${data.path} (${data.locale})`, {
            path: data.path,
            locale: data.locale,
          });
        }
      }
      const updated = await storage.updateDocument(
        orgId,
        existing.id,
        { ...data },
        existing.meta,
        undefined,
        {
          topic: RouteEvents.UPDATED,
          payload: { orgId, id: existing.id, path: data.path, locale: data.locale },
        },
      );
      if (updated.status !== "published") {
        const published = await storage.publishDocument(orgId, existing.id, {
          topic: RouteEvents.PUBLISHED,
          payload: { orgId, id: existing.id, path: data.path, locale: data.locale },
        });
        return toRouteDTO(published);
      }
      return toRouteDTO(updated);
    },

    async deleteRoute(orgId, id) {
      const existing = await requireRoute(orgId, id);
      await storage.deleteDocument(orgId, existing.id);
    },
  };
}
