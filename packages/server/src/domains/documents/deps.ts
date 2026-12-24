import type { PreviewDecisionTrace } from "@noname/contracts/edge";
import type { AuthorizationPort } from "../../kernel/auth/ports";
import type {
  DocumentService,
  DocumentStorage,
  SiteSlugClaimInput,
  TenantSettingsUpsert,
  TenantSettingsView,
} from "../../kernel/documents/ports";
import type { CursorCodec } from "../../kernel/http/pagination";

export interface DocumentsRouteDeps {
  service: DocumentService;
  storage: DocumentStorage;
  /** Test/deployment injection; production resolves the shared env codec lazily. */
  cursorCodec?: CursorCodec;
  authorization: AuthorizationPort;
  /**
   * The preview **promotion guard**: the decision trace (one source of blockers, shared with the editor's
   * trace read) and the audit sink that names who promoted.
   *
   * Required for promotion: with no guard mounted the promote route answers 503 rather than promoting a
   * changeset nobody approved. Structural on purpose — the documents domain does not import the preview
   * domain, only the contract shape it answers with.
   */
  preview?: {
    trace(orgId: string, snapshotId: string): Promise<PreviewDecisionTrace | null>;
    audit(input: {
      orgId: string;
      action: string;
      actorType: "user";
      actorId: string;
      subjectType: string;
      subjectId: string;
      metadata?: Record<string, unknown>;
    }): Promise<unknown>;
  };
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
    /**
     * Claims/repairs an absent slug through the site-domain chain (directory match, audit,
     * `slug:<new>` purge, directory sync) for locale initial-set/repair. Absent means a locale write
     * that carries a slug is refused (503) rather than becoming a second, unaudited slug writer.
     */
    claim?(input: SiteSlugClaimInput): Promise<{ settings: TenantSettingsView }>;
  };
}
