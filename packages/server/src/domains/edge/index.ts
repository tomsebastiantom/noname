import type { ProjectAuthorizationsPort } from "../../kernel/auth/project-authorizations";
import type {
  ContentDocumentService,
  LayoutDocumentService,
  PageTreeService,
  TenantSettingsService,
} from "../../kernel/documents/ports";
import type { AnalyticsService } from "../analytics/ports";
import type {
  AudienceExperienceDeliveryService,
  AudienceMembershipService,
} from "../audiences/ports";
import type { FlagService } from "../flags/ports";
import { createEdgeRoutes } from "./http/api";
import { createEdgeService } from "./service";

export interface EdgeDomainDeps {
  layout: LayoutDocumentService;
  content: ContentDocumentService;
  tenantSettings: TenantSettingsService;
  pages: PageTreeService;
  audiences: AudienceMembershipService & AudienceExperienceDeliveryService;
  flags: FlagService;
  analytics: AnalyticsService;
  /** The platform-role lookup, chosen by the composition root (SRV-C-08). */
  authorizations: Pick<ProjectAuthorizationsPort, "listProjectAuthorizations">;
}

export function createEdgeDomain(deps: EdgeDomainDeps) {
  const service = createEdgeService(
    deps.layout,
    deps.content,
    deps.tenantSettings,
    deps.audiences,
    deps.flags,
    deps.analytics,
    deps.pages,
  );
  const routes = createEdgeRoutes(service, deps.tenantSettings, deps.authorizations);
  return { service, routes };
}
