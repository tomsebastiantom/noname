import type { Database } from "../../drizzle";
import type { AuthorizationPort } from "../../kernel/auth/ports";
import { teamRoleAssignments } from "../../kernel/auth/zitadel/authorizations";
import type {
  AssetDocumentService,
  ContentDocumentService,
  DocumentStorage,
  TenantSettingsService,
} from "../../kernel/documents/ports";
import type { ContentTeamScopePort } from "../../kernel/documents/ports/content-scope";
import { zitadelProjectId } from "../../kernel/runtime/zitadel-project-id";
import type { AuthProviderSecretStore } from "../documents/contracts";
import type { CommsContactStorage } from "../notifications/contacts";
import type { NotificationsService } from "../notifications/ports";
import { createAuthRoutes } from "./http/api";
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
  /**
   * The scope service reads its own scope tables, so it needs the handle; what it must not do is build the documents adapter (SRV-C-08).
   */
  db: Database;
  /** Built by the composition root (`bootstrap.ts`). */
  authorization: AuthorizationPort;
  tenantSettings: TenantSettingsService;
  assets: AssetDocumentService;
  content: Pick<ContentDocumentService, "findByType">;
  storage: DocumentStorage;
  /** The secret store, for the provider publish handler (SRV-ID-04). */
  secretStore: AuthProviderSecretStore;
  /** Chosen by the composition root: a domain may depend on the content-scope port, never on the documents adapter (SRV-C-08). */
  teams: ContentTeamScopePort;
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
    // Injected, not constructed: the adapter is the composition root's choice (SRV-C-08).
    teams: deps.teams,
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
    secretStore: deps.secretStore,
  });
  return { service, routes, scope, onAuthProviderPublished };
}

// Factories travel with composition, not with the barrel: this is the same audience as `createAuthDomain` (the composition root), even though other code
// re-exports it from the barrel today. (SRV-ID-05)
export { createAuthorization } from "./adapters/create-authorization";
