import { sql } from "drizzle-orm";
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
import { createPostgresOutboxStore } from "../../kernel/outbox/adapters/postgres";
import { r2ConfigFromEnv } from "../../kernel/runtime/r2";
import { zitadelProjectId } from "../../kernel/runtime/zitadel-project-id";
import type { AuthProviderSecretStore } from "../documents/contracts";
import type { CommsContactStorage } from "../notifications/contacts";
import type { NotificationsService } from "../notifications/ports";
import { type AvatarPointerDatabase, createAvatarPointerStore } from "./adapters/avatar-pointers";
import { createAvatarStorage, unconfiguredAvatarStorage } from "./adapters/r2-avatars";
import { createAuthorizationService } from "./authorization-service";
import {
  type AvatarRateCounter,
  createAvatarAnonymousReadRateLimit,
  createAvatarUploadRateLimit,
} from "./avatar-rate-limit";
import { createAuthRoutes } from "./http/api";
import type { IdentityRouteDeps, OrgLock } from "./http/routes/deps";
import { createIdentityService } from "./identity-service";
import type { AvatarStorage } from "./ports";
import { createAuthProviderPublishHandler } from "./providers/publish";

/**
 * Namespace for the per-org admin-policy lock.
 *
 * The two-key advisory-lock form is deliberate: the evidence chain already locks `hashtext(orgId)` for the per-org
 * audit chain (`evidence/adapters/postgres.ts`), and reusing that key would make every audit write for the org wait
 * behind a lifecycle action's IdP round-trips. Same locking pattern, separate keyspace.
 */
export const ADMIN_LOCK_NAMESPACE = "noname:auth:admin-lifecycle";

/**
 * The cross-replica lock the lifecycle routes run their roster read → guard → write inside (L57 review R1).
 *
 * `pg_advisory_xact_lock` is transaction-scoped: it is held until the transaction commits or rolls back, so a refused
 * or failed action releases it. A transaction holds one pool connection for the duration, including the IdP calls
 * inside it — that is the cost of serializing an external aggregate, and it is bounded by how often an admin changes
 * someone's account.
 */
export function createOrgLock(db: Database): OrgLock {
  const outbox = createPostgresOutboxStore(db);
  return async (orgId, work) =>
    db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext(${ADMIN_LOCK_NAMESPACE}), hashtext(${orgId}))`,
      );
      // The pointer store is bound to this transaction: the upload's replace-read + upsert run on the connection the
      // lock already holds, so they cannot borrow a second pooled connection while the lock is held. The audit row
      // travels on the same connection, so a committed avatar change always has a durable audit event.
      return work({
        avatarPointers: createAvatarPointerStore(tx as unknown as AvatarPointerDatabase),
        enqueueAudit: (event) =>
          outbox.enqueue(tx, {
            orgId: event.orgId,
            topic: "auth.audit",
            payload: event,
          }),
      });
    });
}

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
   * The pool the cross-replica org lock is built from (`createOrgLock`). Auth's tables are still reached through
   * ports, but the last-admin guard needs a lock the database arbitrates, and this is the handle that provides it.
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
  /**
   * The private avatar bucket, chosen by the composition root exactly like `teams`: the auth domain depends on its own
   * `AvatarStorage` port and never on the documents asset pipeline (RFC D2). A deployment without R2 passes the
   * refusing adapter, so the rest of auth still builds.
   */
  avatarStorage?: AvatarStorage;
  /** Optional fixed-window counter for upload admission; absent means no limit (a fake or a Redis-less deployment). */
  avatarRateCounter?: AvatarRateCounter;
  notifications?: Pick<NotificationsService, "notify">;
  /** RFC-COMMS-001: user creation writes through to the comms contact. */
  contacts?: Pick<CommsContactStorage, "upsertContact">;
  /**
   * Required at the composition boundary: a lifecycle action must never run unaudited, so a deployment that forgot
   * the sink fails to build rather than silently changing accounts. The route layer keeps its defensive refusal.
   */
  audit: NonNullable<IdentityRouteDeps["audit"]>;
}) {
  // The composition default for the private avatar bucket: one place, so bootstrap keeps its line ratchet.
  const avatarConfig = r2ConfigFromEnv();
  const avatarStorage =
    deps.avatarStorage ??
    (avatarConfig ? createAvatarStorage(avatarConfig) : unconfiguredAvatarStorage());
  const identity = createIdentityService({
    ...deps,
    avatarPointers: createAvatarPointerStore(deps.db),
    avatarStorage,
  });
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
  const auditOutbox = createPostgresOutboxStore(deps.db);
  const enqueueAudit = async (
    event: Parameters<NonNullable<IdentityRouteDeps["enqueueAudit"]>>[0],
  ) => {
    await deps.db.transaction((tx) =>
      auditOutbox.enqueue(tx, { orgId: event.orgId, topic: "auth.audit", payload: event }),
    );
  };
  const routes = createAuthRoutes({
    identity,
    authorization,
    tenantSettings: deps.tenantSettings,
    // One lock per org, arbitrated by Postgres, shared by every lifecycle route in every replica.
    withOrgLock: createOrgLock(deps.db),
    audit: deps.audit,
    enqueueAudit,
    auditOutbox,
    // Upload admission is a route concern, but the counter implementation is the composition root's (Redis in prod).
    avatarUploadRateLimit: createAvatarUploadRateLimit(deps.avatarRateCounter),
    // Anonymous public reads are bounded by the address the edge forwards, not by a person (H1).
    avatarAnonymousReadRateLimit: createAvatarAnonymousReadRateLimit(deps.avatarRateCounter),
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
