import { sql } from "drizzle-orm";
import type { Database } from "../../drizzle";
import type { AuditWriter } from "../../kernel/audit/ports";
import type { AuthorizationPort } from "../../kernel/auth/ports";
import { teamRoleAssignments } from "../../kernel/auth/zitadel/authorizations";
import type {
  AssetDocumentService,
  ContentDocumentService,
  DocumentStorage,
  TenantSettingsService,
} from "../../kernel/documents/ports";
import type { ContentTeamScopePort } from "../../kernel/documents/ports/content-scope";
import type { CursorCodec } from "../../kernel/http/pagination";
import { r2ConfigFromEnv } from "../../kernel/runtime/r2";
import { zitadelProjectId } from "../../kernel/runtime/zitadel-project-id";
import type { AuthProviderSecretStore } from "../documents/contracts";
import type { CommsContactStorage } from "../notifications/contacts";
import type { NotificationsService } from "../notifications/ports";
import { type AvatarPointerDatabase, createAvatarPointerStore } from "./adapters/avatar-pointers";
import { createPostgresLifecycleAttemptStore } from "./adapters/lifecycle-attempts";
import { createAvatarStorage, unconfiguredAvatarStorage } from "./adapters/r2-avatars";
import { createAuthorizationService } from "./authorization-service";
import {
  type AvatarRateCounter,
  createAvatarAnonymousReadRateLimit,
  createAvatarUploadRateLimit,
} from "./avatar-rate-limit";
import { createAuthRoutes } from "./http/api";
import type { IdentityRouteDeps, OrgLock, OrgLockTransaction } from "./http/routes/deps";
import { createIdentityService } from "./identity-service";
import type { AvatarStorage } from "./ports";
import { createAuthProviderPublishHandler } from "./providers/publish";
import type { SetPasswordLinks } from "./set-password-link";

/**
 * Namespace for the per-org admin-policy lock.
 *
 * The two-key advisory-lock form is deliberate: the evidence chain already locks `hashtext(orgId)` for the per-org
 * audit chain (`evidence/adapters/postgres.ts`), and reusing that key would make every audit write for the org wait
 * behind a lifecycle action's IdP round-trips. Same locking pattern, separate keyspace.
 */
export const ADMIN_LOCK_NAMESPACE = "noname:auth:admin-lifecycle";

/**
 * Dedicated connections for the org lock, separate from the request pool.
 *
 * A lifecycle transaction holds its connection across IdP round-trips. Reusing the main pool made every slow provider
 * call compete with ordinary reads and with the pointer/settings writes that can deadlock behind it (D-021 residual
 * 5). Two connections per API replica is enough: the in-process queue below keeps at most one active lock per org and
 * the advisory lock arbitrates across replicas.
 */
export const AUTH_LOCK_POOL_SIZE = 2;

/** Delay between try-lock polls for a replica waiting on another replica's org lock. */
export const AUTH_LOCK_RETRY_MS = 25;

/**
 * The cross-replica lock the lifecycle routes run their roster read → guard → write inside (L57 review R1).
 *
 * `pg_try_advisory_xact_lock` is tried in a short transaction: if another replica owns the org lock, that transaction
 * commits without work and the caller waits **without holding a lock-pool connection** before polling again. Once the
 * lock is acquired, the transaction stays open for the work (roster read → guard → IdP write) and rollback/commit
 * releases it. The transaction runs on the dedicated lock pool (`lockDb`), not the main request pool, so an IdP call
 * inside it cannot starve ordinary database work. A per-org in-process queue (the same per-key shape Temporal uses for
 * task queues) additionally orders same-replica waiters; cross-replica waiters poll rather than pin a pool slot.
 */
export function createOrgLock(lockDb: Database): OrgLock {
  const tails = new Map<string, Promise<void>>();

  type LockAttempt<T> = { acquired: true; value: T } | { acquired: false };
  const waitForLock = async <T>(
    orgId: string,
    work: (tx: OrgLockTransaction) => Promise<T>,
  ): Promise<T> => {
    for (;;) {
      const attempt = await lockDb.transaction(async (tx): Promise<LockAttempt<T>> => {
        const rows = await tx.execute(
          sql`select pg_try_advisory_xact_lock(hashtext(${ADMIN_LOCK_NAMESPACE}), hashtext(${orgId})) as acquired`,
        );
        const acquired = Boolean(
          (rows as unknown as Array<{ acquired?: boolean | string }>)[0]?.acquired,
        );
        if (!acquired) return { acquired: false };
        return {
          acquired: true,
          value: await work({
            avatarPointers: createAvatarPointerStore(tx as unknown as AvatarPointerDatabase),
          }),
        };
      });
      if (attempt.acquired) return attempt.value;
      await new Promise((resolve) => setTimeout(resolve, AUTH_LOCK_RETRY_MS));
    }
  };

  const enqueue = <T>(orgId: string, task: () => Promise<T>): Promise<T> => {
    const previous = tails.get(orgId) ?? Promise.resolve();
    // Run after the previous same-org task settles (success or failure): a refused action must not wedge its queue.
    const run = previous.then(task, task);
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    tails.set(orgId, tail);
    void tail.then(() => {
      if (tails.get(orgId) === tail) tails.delete(orgId);
    });
    return run;
  };

  return (orgId, work) => enqueue(orgId, () => waitForLock(orgId, work));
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
  /** The main request pool: identity/authorization reads and the lifecycle-attempt store. Not the org lock pool. */
  db: Database;
  /**
   * Dedicated lock connections, built by the composition root from the same database URL with
   * `AUTH_LOCK_POOL_SIZE`. Kept separate from `db` so a lifecycle transaction holding its connection across IdP calls
   * cannot starve the main pool.
   */
  lockDb: Database;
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
  /**
   * The RFC D5 set-password mechanism (ZITADEL `returnCode` link + branded Noname mail), built once by the
   * composition root (`composition/auth-mail.ts`) and shared with provisioning and signup. Required here: a
   * production auth domain must never invite or reset a password with no delivery path.
   */
  setPasswordLinks: SetPasswordLinks;
  /** RFC-COMMS-001: user creation writes through to the comms contact. */
  contacts?: Pick<CommsContactStorage, "upsertContact">;
  /**
   * Required at the composition boundary: a lifecycle action must never run unaudited, so a deployment that forgot
   * the sink fails to build rather than silently changing accounts. The route layer keeps its defensive refusal.
   */
  audit: NonNullable<IdentityRouteDeps["audit"]>;
  /** Shared transaction-bound audit writer; absent only in structural fakes. */
  auditWriter?: AuditWriter;
  /** Deployment cursor codec for the auth list pages (defaults to the env-backed lazy codec). */
  cursorCodec?: CursorCodec;
}) {
  // The composition default for the private avatar bucket: one place, so bootstrap keeps its line ratchet.
  const avatarConfig = r2ConfigFromEnv();
  const avatarStorage =
    deps.avatarStorage ??
    (avatarConfig ? createAvatarStorage(avatarConfig) : unconfiguredAvatarStorage());
  const identity = createIdentityService(
    {
      ...deps,
      avatarPointers: createAvatarPointerStore(deps.db),
      avatarStorage,
    },
    deps.cursorCodec ? { cursorCodec: deps.cursorCodec } : {},
  );
  const tuples = deps.authorization;
  const authorization = createAuthorizationService(
    {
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
    },
    deps.cursorCodec ? { cursorCodec: deps.cursorCodec } : {},
  );
  const routes = createAuthRoutes({
    identity,
    authorization,
    tenantSettings: deps.tenantSettings,
    // One lock per org, arbitrated by Postgres, shared by every lifecycle route in every replica.
    withOrgLock: createOrgLock(deps.lockDb),
    audit: deps.audit,
    lifecycleAttempts: createPostgresLifecycleAttemptStore(deps.db),
    auditWriter: deps.auditWriter,
    ...(deps.cursorCodec ? { cursorCodec: deps.cursorCodec } : {}),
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
