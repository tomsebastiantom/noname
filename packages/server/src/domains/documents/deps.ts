import type { AuthorizationPort } from "../../kernel/auth/ports";
import type {
  DocumentService,
  DocumentStorage,
  TenantSettingsUpsert,
  TenantSettingsView,
} from "../../kernel/documents/ports";

export interface DocumentsRouteDeps {
  service: DocumentService;
  storage: DocumentStorage;
  authorization: AuthorizationPort;
  /**
   * The site-domain service, reduced to the one operation a settings write needs.
   *
   * `slug` lives on this document, and it is the only field whose change has to be audited and purged
   * from the edge's cache. The settings route delegates the whole write when a slug is present — the
   * rest of the patch travels with it — so there is one upsert and not a second write that restates
   * the slug. Structural so `documents` does not import the tenant domain.
   */
  siteDomain?: {
    change(input: {
      orgId: string;
      actorOrgId: string;
      slug: string;
      actorId: string;
      actorType: "user";
      via: "tenant";
      patch: Omit<TenantSettingsUpsert, "slug">;
    }): Promise<{ domain: { orgId: string; slug: string | null }; settings: TenantSettingsView }>;
  };
}
