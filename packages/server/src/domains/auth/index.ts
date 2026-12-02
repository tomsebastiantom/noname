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

export { createAuthorization, createTupleWriter } from "./adapters/create-authorization";
export { denyUnless } from "./http/deny-unless";
export {
  denyUnlessCollectionAccess,
  denyUnlessDocumentAccess,
} from "./http/deny-unless-document-access";
export {
  authSubjectFromActor,
  requireActorPermission,
  requireAuthenticatedActor,
  requireAuthenticatedUser,
  requireHumanPermission,
  requirePermission,
} from "./http/guards";
export { type PlatformOperator, requirePlatformOperator } from "./http/platform-guard";
export type {
  AuthNamespace,
  AuthorizationPort,
  AuthService,
  AuthSubject,
  LoginCredentials,
  LoginResult,
  RelationTuple,
  ResourcePermission,
} from "./ports";
export { createAuthProviderPublishHandler } from "./providers/publish";
