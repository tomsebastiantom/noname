import type { InboundRefHit } from "../../../domains/documents/refs/inbound";
import type { ResolvedDocumentRef } from "../../../domains/documents/refs/resolve";
import type { AssetDocumentService } from "./assets";
import type { DocumentEnvironment } from "./common";
import type { ContentDocumentService, ContentTypeDocumentService } from "./content-services";
import type { LayoutDocumentService } from "./layout";
import type { PageTreeService } from "./pages";
import type { TenantSettingsService } from "./tenant-service";

export interface DocumentService {
  contentTypes: ContentTypeDocumentService;
  tenantSettings: TenantSettingsService;
  content: ContentDocumentService;
  layout: LayoutDocumentService;
  assets: AssetDocumentService;
  pages: PageTreeService;
  resolveRefs(
    orgId: string,
    ids: string[],
    locale?: string,
    /** Preview resolves from the snapshot; the default (live) never returns a preview row. */
    options?: { environment?: DocumentEnvironment; snapshotId?: string | null },
  ): Promise<Record<string, ResolvedDocumentRef | null>>;
  findInboundRefs(orgId: string, documentId: string): Promise<InboundRefHit[]>;
}
