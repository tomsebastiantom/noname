import type { AuthorizationPort } from "../../../../kernel/auth/ports";
import type { DocumentService, DocumentStorage } from "../../../../kernel/documents/ports";

export interface DocumentsRouteDeps {
  service: DocumentService;
  storage: DocumentStorage;
  authorization: AuthorizationPort;
  /**
   * The site-domain service, reduced to the one operation a settings write needs.
   *
   * `slug` lives on this document, and it is the only field whose change has to be validated against
   * the reserved vocabulary, checked for a competing claim, audited and purged from the edge's cache.
   * The settings route delegates it rather than writing it inline, so there is one writer and one
   * place those rules live. Structural so `documents` does not import the tenant domain.
   */
  siteDomain?: {
    change(input: {
      orgId: string;
      actorOrgId: string;
      slug: string;
      actorId: string;
      actorType: "user";
      via: "tenant";
    }): Promise<{ orgId: string; slug: string | null }>;
  };
}
