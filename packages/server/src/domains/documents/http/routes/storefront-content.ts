import { storefrontContentQuerySchema, storefrontContentRouteTable } from "@noname/contracts";
import { canonicalLocaleTag, resolveConfiguredSiteLocales } from "@noname/documents";
import { Hono } from "hono";
import { requirePublicActor } from "../../../../kernel/auth/public-actor";
import type {
  ContentTypeDocumentService,
  DocumentStorage,
  PublicContentSearchField,
  TenantSettingsService,
} from "../../../../kernel/documents/ports";
import {
  type CursorCodec,
  pageFromRows,
  parsePageQuery,
  parsePageRequest,
} from "../../../../kernel/http/pagination";
import { parseWire } from "../../../../kernel/http/parsed-response";
import { error, notFound, ok } from "../../../../kernel/http/respond";
import { getOrgId } from "../../../../platform/org";
import type { PublicSiteReadiness } from "../../../tenant-registry/ports";
import {
  assertTimestampIdCursorPosition,
  lazyDocumentsCursorCodec,
  STOREFRONT_CONTENT_CURSOR_KIND,
  storefrontContentFingerprint,
  type TimestampIdCursorPosition,
} from "../../pagination";

const CONTENT_TYPE_RE = /^[a-z0-9_]{1,64}$/;
const DEFAULT_PAGE_SIZE = 24;
const MAX_PAGE_SIZE = 100;

type StorefrontContentDeps = {
  contentTypes: ContentTypeDocumentService;
  storage: Pick<DocumentStorage, "findCollectionIdBySlug" | "listPublishedContent">;
  tenantSettings: TenantSettingsService;
  /** The public readiness authority: a tenant with no explicit default / not ready serves nothing. */
  readiness: PublicSiteReadiness;
  /** Test/deployment injection; production resolves the shared env codec lazily. */
  cursorCodec?: CursorCodec;
};

export function createStorefrontContentRoutes(deps: StorefrontContentDeps) {
  const routes = new Hono();

  routes.get("/:type", async (c) => {
    const orgId = getOrgId(c);
    if (!orgId) return error(c, "Tenant context required", 401);
    const actor = await requirePublicActor(c, orgId, deps.tenantSettings);
    if (!actor) return error(c, "Valid publishable key required", 401);
    // Public serving gate: the same readiness authority as the edge schema and the worker's public
    // HTML. A not-ready tenant or one with no explicit default answers 404, never an implicit en-US.
    const ready = await deps.readiness.status(actor.orgId);
    if (!ready.ready) return notFound(c);

    const type = c.req.param("type");
    if (!CONTENT_TYPE_RE.test(type)) return error(c, "Invalid content type", 400);
    const definition = await deps.contentTypes.get(actor.orgId, type);
    if (!definition) return notFound(c);

    const parsedQuery = storefrontContentQuerySchema.safeParse(c.req.query());
    if (!parsedQuery.success) {
      if (
        parsedQuery.error.issues.some(
          (issue) => issue.path[0] === "limit" || issue.path[0] === "cursor",
        )
      ) {
        // Named INVALID_PAGE_LIMIT / INVALID_CURSOR errors from the shared parser.
        parsePageQuery(c, { defaultLimit: DEFAULT_PAGE_SIZE, maxLimit: MAX_PAGE_SIZE });
      }
      const issue = parsedQuery.error.issues[0];
      return error(c, issue?.message ?? "Invalid content query", 400, "BAD_REQUEST");
    }

    const settings = await deps.tenantSettings.get(actor.orgId);
    const configured = resolveConfiguredSiteLocales(settings);
    const configuredLocales = configured.locales;
    const defaultLocale = configured.defaultLocale;
    // The readiness gate above proved an explicit default exists; no fallback is synthesised here.
    if (!defaultLocale) return notFound(c);
    const requestedLocale = canonicalLocaleTag(parsedQuery.data.locale);
    const locale =
      requestedLocale && configuredLocales.includes(requestedLocale)
        ? requestedLocale
        : defaultLocale;

    const basePage = { nextCursor: null as string | null, locale };

    const requestedCollection = parsedQuery.data.collection?.trim();
    let collectionId: string | undefined;
    if (requestedCollection) {
      collectionId =
        (await deps.storage.findCollectionIdBySlug(actor.orgId, requestedCollection)) ?? undefined;
      if (!collectionId) {
        return ok(
          c,
          parseWire(
            storefrontContentRouteTable.list.response,
            { ...basePage, items: [] },
            "storefront content page",
          ),
        );
      }
    }

    const query = parsedQuery.data.q?.trim() ?? "";
    const publicFields = definition.schema.fields.filter((field) =>
      field.permissions?.read?.includes("public"),
    );
    const searchFields: PublicContentSearchField[] = publicFields.map((field) => ({
      key: field.key,
      isLocalizable: field.isLocalizable,
    }));
    const fields = publicFields.map((field) => ({
      key: field.key,
      isLocalizable: field.isLocalizable,
    }));
    const codec = deps.cursorCodec ?? lazyDocumentsCursorCodec();
    const fingerprint = storefrontContentFingerprint({
      orgId: actor.orgId,
      type,
      ...(collectionId ? { collectionId } : {}),
      locale,
      defaultLocale,
      ...(query ? { query } : {}),
      fields: searchFields,
    });
    const request = parsePageRequest<TimestampIdCursorPosition>(c, {
      codec,
      kind: STOREFRONT_CONTENT_CURSOR_KIND,
      fingerprint,
      defaultLimit: DEFAULT_PAGE_SIZE,
      maxLimit: MAX_PAGE_SIZE,
    });
    const decoded =
      request.position === null ? null : assertTimestampIdCursorPosition(request.position);
    const records = await deps.storage.listPublishedContent({
      orgId: actor.orgId,
      type,
      collectionId,
      locale,
      defaultLocale,
      query: query || undefined,
      searchFields,
      // The adapter composes these fields from published slices only (shared + locale + default).
      fields,
      limit: request.limit + 1,
      ...(decoded ? { cursor: { createdAt: decoded[0], id: decoded[1] } } : {}),
    });
    const page = pageFromRows(
      records,
      request.limit,
      (record) => [record.cursorCreatedAt, record.id] as const,
      { codec, kind: STOREFRONT_CONTENT_CURSOR_KIND, fingerprint },
    );
    const items = page.items.map((record) => {
      const data: Record<string, unknown> = {};
      for (const field of publicFields) {
        if (Object.hasOwn(record.data, field.key) && record.data[field.key] !== undefined) {
          data[field.key] = record.data[field.key];
        }
      }
      return { id: record.id, data };
    });

    return ok(
      c,
      parseWire(
        storefrontContentRouteTable.list.response,
        { items, nextCursor: page.nextCursor, locale },
        "storefront content page",
      ),
    );
  });

  return routes;
}
