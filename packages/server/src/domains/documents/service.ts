import { DEFAULT_CONTENT_LOCALE } from "@noname/documents";
import type {
  DocumentService,
  DocumentStorage,
  SiteSlugClaimer,
} from "../../kernel/documents/ports";
import { findInboundRefs as collectInboundRefs } from "../../kernel/documents/refs/inbound";
import { resolveDocumentRefs } from "../../kernel/documents/refs/resolve";
import type { CursorCodec } from "../../kernel/http/pagination";
import type { AssetBinaryStorage } from "./assets/binary";
import { unconfiguredAssetBinary } from "./assets/binary";
import { createAssetsService } from "./services/assets.service";
import type { ContentServiceOptions } from "./services/content.service";
import { createContentService } from "./services/content.service";
import { createContentTypesService } from "./services/content-types.service";
import { createLayoutService } from "./services/layouts.service";
import { createSiteLocaleSettingsService } from "./services/locale-settings.service";
import {
  createRoutesService,
  normalizeRoutePath,
  routePathFromUrl,
} from "./services/routes.service";
import { createTenantSettingsService } from "./services/tenant-settings.service";
import { contentValidator } from "./validation/validator";

export { normalizeRoutePath, routePathFromUrl };

export interface DocumentsServiceOptions {
  onContentPublished?: (orgId: string, type: string, id: string) => Promise<void>;
  /** Forwarded to the content service; the auth-provider type uses it to move credentials (SRV-ID-04). */
  beforePersist?: ContentServiceOptions["beforePersist"];
  /**
   * The asset binary port (`EXT-02`). Required in a real composition (the domain root passes it); omitted only
   * by compositions without object storage, which then refuse to mint any asset URL rather than invent one.
   */
  assetBinary?: AssetBinaryStorage;
  /** Test/deployment cursor codec shared by the paged document collections. */
  cursorCodec?: CursorCodec;
  /** Claims/repairs an absent tenant slug through the site-domain chain (locale initial-set/repair). */
  claimSlug?: SiteSlugClaimer;
}

export function createDocumentsService(
  storage: DocumentStorage,
  validator: typeof contentValidator = contentValidator,
  options: DocumentsServiceOptions = {},
): DocumentService {
  const contentTypes = createContentTypesService(storage, {
    ...(options.cursorCodec ? { cursorCodec: options.cursorCodec } : {}),
  });
  const tenantSettings = createTenantSettingsService(storage);
  const assets = createAssetsService(storage, options.assetBinary ?? unconfiguredAssetBinary());
  const getSettings = (orgId: string) => tenantSettings.get(orgId);
  const content = createContentService(storage, validator, {
    ...options,
    getAsset: (orgId, documentId) => assets.get(orgId, documentId),
    getSettings,
  });
  const layout = createLayoutService(storage, {
    ...(options.cursorCodec ? { cursorCodec: options.cursorCodec } : {}),
  });
  const routes = createRoutesService(storage, getSettings);
  const siteLocales = createSiteLocaleSettingsService(storage, tenantSettings, {
    countPublishedContentByLocale: async (orgId, locale) =>
      storage.countPublishedContentByLocale?.(orgId, locale) ?? 0,
    ...(options.claimSlug ? { claimSlug: options.claimSlug } : {}),
  });

  return {
    contentTypes,
    tenantSettings,
    siteLocales,
    content,
    layout,
    assets,
    routes,
    async resolveRefs(orgId, ids, locale, refOptions) {
      const ts = await getSettings(orgId);
      // Admin/authoring read: a tenant with no configured default still resolves refs against the
      // requested locale or the product content locale. Public serving gates before it ever gets here.
      const defaultLocale = ts?.defaultLocale ?? locale?.trim() ?? DEFAULT_CONTENT_LOCALE;
      const resolvedLocale = locale?.trim() || defaultLocale;
      return resolveDocumentRefs(
        storage,
        orgId,
        ids,
        resolvedLocale,
        defaultLocale,
        (oid, documentId, grant) => assets.get(oid, documentId, grant),
        refOptions,
      );
    },

    async findInboundRefs(orgId, documentId, page) {
      const trimmed = documentId.trim();
      if (!trimmed) return [];
      const hits: ReturnType<typeof collectInboundRefs> = [];
      const batchSize = Math.max(page.limit + 1, 50);
      const boundary = page.position;
      let fromId: string | null = boundary ? boundary[0] : null;
      let skipId: string | null = null;
      while (hits.length <= page.limit) {
        const candidates = await storage.findDocumentsWithDataMentioning(orgId, trimmed, {
          limit: batchSize,
          fromId,
        });
        if (candidates.length === 0) break;
        let lastId: string | null = null;
        for (const candidate of candidates) {
          lastId = candidate.id;
          if (candidate.id === skipId) continue;
          if (candidate.id === trimmed) continue;
          const candidateHits = collectInboundRefs([candidate], trimmed)
            .filter((hit) => !(boundary && hit.id === boundary[0] && hit.fieldPath <= boundary[1]))
            .sort((left, right) =>
              left.id === right.id
                ? left.fieldPath < right.fieldPath
                  ? -1
                  : left.fieldPath > right.fieldPath
                    ? 1
                    : 0
                : left.id < right.id
                  ? -1
                  : 1,
            );
          hits.push(...candidateHits);
          if (hits.length > page.limit) break;
        }
        // A short batch is the final candidate page. A full batch may have more candidates.
        if (hits.length > page.limit || candidates.length < batchSize || !lastId) break;
        fromId = lastId;
        skipId = lastId;
      }
      return hits.slice(0, page.limit + 1);
    },
  };
}
