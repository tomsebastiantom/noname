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
import { createAuthorizationService } from "./authorization-service";
import { createAuthRoutes } from "./http/api";
import { createIdentityService } from "./identity-service";
import { createAuthProviderPublishHandler } from "./providers/publish";

/**
 * Builds the auth domain: two services, their routes, and the provider-publish handler.
 *
 * Kept out of `index.ts` on purpose (SRV-ID-05): the barrel is the utility library dozens of files import, while composition is what the composition root imports.
 * Mixing them made every consumer of a guard depend on the whole domain graph.
 *
 * The two services are built here and handed to the routes separately (SRV-ID-05, second half): identity for
 * people, sessions, MFA, login configuration and IdP; authorization for the scope catalog, Keto tuples and the
 * permission projection. Neither factory knows the other exists. `authorization` on the deps object is the
 * kernel's Keto tuple port — the adapter the composition root chose — not the authorization service.
 */
export function createAuthDomain(deps: {
  /**
   * Passed by the composition root, and no auth-domain code reads it: the scope ops reach teams and collections
   * through `ContentTeamScopePort` (SRV-C-04), so the handle is left over from when they queried the tables
   * themselves. Removing the parameter is a `bootstrap.ts` edit, so it is reported with the row rather than
   * carried as a requirement anyone might think is load-bearing.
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
  const identity = createIdentityService(deps);
  const tuples = deps.authorization;
  const authorization = createAuthorizationService({
    db: deps.db,
    storage: deps.storage,
    // Injected, not constructed: the adapter is the composition root's choice (SRV-C-08).
    teams: deps.teams,
    tupleWriter: tuples,
    tupleReader: tuples,
    resolveUserStaffRole: async (orgId, userId) => {
      const roleMap = await teamRoleAssignments(orgId, zitadelProjectId());
      return roleMap.get(userId) ?? null;
    },
  });
  const routes = createAuthRoutes({
    identity,
    authorization,
    tenantSettings: deps.tenantSettings,
    audit: deps.audit,
  });
  const onAuthProviderPublished = createAuthProviderPublishHandler({
    storage: deps.storage,
    tenantSettings: deps.tenantSettings,
    secretStore: deps.secretStore,
  });
  return { identity, authorization, routes, onAuthProviderPublished };
}

// Factories travel with composition, not with the barrel: this is the same audience as `createAuthDomain` (the composition root), even though other code
// re-exports it from the barrel today. (SRV-ID-05)
export { createAuthorization } from "./adapters/create-authorization";
