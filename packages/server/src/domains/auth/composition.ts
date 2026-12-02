import type { Database } from "../../drizzle";
import { zitadelProjectId } from "../../platform/zitadel-project-id";
import { createContentTeamScope } from "../documents/adapters/content-scope";
import type {
  AssetDocumentService,
  ContentDocumentService,
  DocumentStorage,
  TenantSettingsService,
} from "../documents/ports";
import type { CommsContactStorage } from "../notifications/contacts";
import type { NotificationsService } from "../notifications/ports";
import { teamRoleAssignments } from "./adapters/zitadel/authorizations";
import { createAuthRoutes } from "./http/api";
import type { AuthorizationPort } from "./ports";
import { createAuthProviderPublishHandler } from "./providers/publish";
import { createScopeService } from "./scope/service";
import { createAuthService } from "./service";

/**
 * Builds the auth domain: the service, its routes, the scope service and the provider-publish handler.
 *
 * Kept out of `index.ts` on purpose (SRV-ID-05): the barrel is the utility library dozens of files import, while composition is what the composition root imports.
 * Mixing them made every consumer of a guard depend on the whole domain graph.
 */
export function createAuthDomain(deps: {
  db: Database;
  /** Built by the composition root (`bootstrap.ts`). */
  authorization: AuthorizationPort;
  tenantSettings: TenantSettingsService;
  assets: AssetDocumentService;
  content: Pick<ContentDocumentService, "findByType">;
  storage: DocumentStorage;
  notifications?: Pick<NotificationsService, "notify">;
  /** RFC-COMMS-001: user creation writes through to the comms contact. */
  contacts?: Pick<CommsContactStorage, "upsertContact">;
  audit?: (input: {
    orgId: string;
    action: string;
    actorId: string;
    subjectId: string;
    metadata?: Record<string, unknown>;
  }) => Promise<void>;
}) {
  const service = createAuthService(deps);
  const authorization = deps.authorization;
  const scope = createScopeService({
    db: deps.db,
    storage: deps.storage,
    // Teams come from the documents domain's adapter, not its table (SRV-C-04).
    teams: createContentTeamScope(deps.db),
    tupleWriter: authorization,
    tupleReader: authorization,
    resolveUserStaffRole: async (orgId, userId) => {
      const roleMap = await teamRoleAssignments(orgId, zitadelProjectId());
      return roleMap.get(userId) ?? null;
    },
  });
  const routes = createAuthRoutes(service, deps.tenantSettings, scope, deps.audit);
  const onAuthProviderPublished = createAuthProviderPublishHandler({
    storage: deps.storage,
    tenantSettings: deps.tenantSettings,
  });
  return { service, routes, scope, onAuthProviderPublished };
}

// Factories travel with composition, not with the barrel: this is the same audience as `createAuthDomain` (the composition root), even though other code
// re-exports it from the barrel today. (SRV-ID-05)
export { createAuthorization } from "./adapters/create-authorization";
