import type { InboundRefHit } from "../refs/inbound";
import type { ResolvedDocumentRef } from "../refs/resolve";
import type { AssetDocumentService, AssetReadGrant } from "./assets";
import type { DocumentEnvironment } from "./common";
import type { ContentDocumentService, ContentTypeDocumentService } from "./content-services";
import type { LayoutDocumentService } from "./layout";
import type { SiteLocaleSettingsService } from "./locale-settings";
import type { RouteService } from "./routes";
import type { TenantSettingsService } from "./tenant-service";

export interface DocumentService {
  contentTypes: ContentTypeDocumentService;
  tenantSettings: TenantSettingsService;
  siteLocales: SiteLocaleSettingsService;
  content: ContentDocumentService;
  layout: LayoutDocumentService;
  assets: AssetDocumentService;
  routes: RouteService;
  resolveRefs(
    orgId: string,
    ids: string[],
    locale?: string,
    /** Preview resolves from the snapshot; the default (live) never returns a preview row. */
    options?: {
      environment?: DocumentEnvironment;
      snapshotId?: string | null;
      /** Present only for an authorised read; it is what lets a draft asset resolve to a signed URL (EXT-02). */
      grant?: AssetReadGrant;
    },
  ): Promise<Record<string, ResolvedDocumentRef | null>>;
  /**
   * At most `limit + 1` inbound reference hits ordered by `(documentId, fieldPath)`; the HTTP
   * route builds the cursor page with the shared codec/page builder.
   */
  findInboundRefs(
    orgId: string,
    documentId: string,
    page: {
      limit: number;
      position: readonly [documentId: string, fieldPath: string] | null;
    },
  ): Promise<InboundRefHit[]>;
}
