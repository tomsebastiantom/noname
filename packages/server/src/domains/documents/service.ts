import type { DocumentService, DocumentStorage } from "../../kernel/documents/ports";
import { findInboundRefs as collectInboundRefs } from "../../kernel/documents/refs/inbound";
import { resolveDocumentRefs } from "../../kernel/documents/refs/resolve";
import type { AssetBinaryStorage } from "./assets/binary";
import { unconfiguredAssetBinary } from "./assets/binary";
import { createAssetsService } from "./services/assets.service";
import { DEFAULT_DEFAULT_LOCALE } from "./services/constants";
import type { ContentServiceOptions } from "./services/content.service";
import { createContentService } from "./services/content.service";
import { createContentTypesService } from "./services/content-types.service";
import { createLayoutService } from "./services/layouts.service";
import { createRoutesService, normalizeRoutePath, routePathFromUrl } from "./services/routes.service";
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
}

export function createDocumentsService(
  storage: DocumentStorage,
  validator: typeof contentValidator = contentValidator,
  options: DocumentsServiceOptions = {},
): DocumentService {
  const contentTypes = createContentTypesService(storage);
  const tenantSettings = createTenantSettingsService(storage);
  const assets = createAssetsService(storage, options.assetBinary ?? unconfiguredAssetBinary());
  const getSettings = (orgId: string) => tenantSettings.get(orgId);
  const content = createContentService(storage, validator, {
    ...options,
    getAsset: (orgId, documentId) => assets.get(orgId, documentId),
    getSettings,
  });
  const layout = createLayoutService(storage);
  const routes = createRoutesService(storage, getSettings);

  return {
    contentTypes,
    tenantSettings,
    content,
    layout,
    assets,
    routes,
    async resolveRefs(orgId, ids, locale, refOptions) {
      const ts = await getSettings(orgId);
      const defaultLocale = ts?.defaultLocale ?? DEFAULT_DEFAULT_LOCALE;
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

    async findInboundRefs(orgId, documentId) {
      const trimmed = documentId.trim();
      if (!trimmed) return [];
      const candidates = await storage.findDocumentsWithDataMentioning(orgId, trimmed);
      return collectInboundRefs(candidates, trimmed);
    },
  };
}
