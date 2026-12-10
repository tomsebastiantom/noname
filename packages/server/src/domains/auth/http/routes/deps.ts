import { PERMISSIONS } from "@noname/auth";
import type { Context } from "hono";
import { requirePermission } from "../../../../kernel/auth/http/guards";
import type { TenantSettingsService } from "../../../../kernel/documents/ports";
import type { OutboxStore } from "../../../../kernel/outbox/ports";
import type { AvatarAnonymousReadRateLimit } from "../../avatar-rate-limit";
import type { AuthorizationService, AvatarPointerStore, IdentityService } from "../../ports";

/**
 * Route deps, one per service (SRV-ID-05).
 *
 * Each registrar declares the service it actually calls: the login/config/account/MFA/IdP/team routes take the
 * identity service, the `/scope` routes take the authorization service, and only `/session` takes both — because
 * that is the one response that answers "who you are" and "what you may do" together.
 */

/**
 * The resources bound to the lock's transaction.
 *
 * The self-avatar upload's pointer write must run on the connection the lock already holds. Passing a store built
 * over the transaction (rather than reaching for the pool again) is what keeps a 10-connection pool from deadlocking
 * under concurrent uploads (H1 round 3). Lifecycle callbacks ignore this argument.
 */
export interface OrgLockTransaction {
  avatarPointers: AvatarPointerStore;
  /** Enqueue an audit event on the lock's connection, so the avatar change and its audit commit together. */
  enqueueAudit?: (event: AuthAuditEventInput) => Promise<void>;
}

/** The audit facts an avatar/visibility change owes the evidence chain; also the outbox payload. */
export interface AuthAuditEventInput {
  /** Also the outbox payload shape; the index signature satisfies the generic JSON payload type. */
  [key: string]: unknown;
  orgId: string;
  action: string;
  actorType: "user" | "service" | "provider" | "system";
  actorId: string;
  subjectType: string;
  subjectId: string;
  metadata?: Record<string, unknown>;
  idempotencyKey: string;
}

/**
 * Serialize one org's admin-policy read-check-write **across API replicas**.
 *
 * The last-admin guard is a read-then-write over IdP state, so it needs a lock the database can arbitrate: the API
 * runs 2–6 replicas (`deploy/base/autoscaling.yaml`), and an in-process mutex only orders one pod. The composition
 * root builds this from the pool (`createOrgLock`), and every lifecycle route runs its roster read, guard and write
 * inside it.
 */
export type OrgLock = <T>(
  orgId: string,
  work: (tx: OrgLockTransaction) => Promise<T>,
) => Promise<T>;

export interface IdentityRouteDeps {
  identity: IdentityService;
  tenantSettings?: TenantSettingsService;
  /** Required: a lifecycle write must not run outside the org's cross-replica lock. */
  withOrgLock: OrgLock;
  /**
   * Per-person admission for avatar uploads (RFC §7 "abuse / storage DoS"): a fixed-window counter keyed by org + user.
   *
   * Optional so structural fakes stay valid and a deployment without Redis still accepts uploads (the limiter fails
   * open in composition, like every other counter in this codebase: a cache outage must not become a write outage).
   */
  avatarUploadRateLimit?: (orgId: string, userId: string) => Promise<boolean>;
  /**
   * Per-client-address admission for **anonymous** avatar reads in a public tenant (H1). Optional so structural fakes
   * and a Redis-less deployment still serve the image; composition passes the Redis counter, which fails open.
   */
  avatarAnonymousReadRateLimit?: AvatarAnonymousReadRateLimit;
  /**
   * Records privileged token issuance and user lifecycle actions. Tokens themselves are ZITADEL's; what is worth
   * recording is that a token carrying platform authority was minted, to whom, and when — never the token value.
   *
   * `actorType`/`subjectType` default at the sink to the platform-token pair (`service`/`platform.token`) so the
   * login row stays byte-identical; a human lifecycle action names both explicitly (`user`/`user`) so
   * `evidence.listAudit(org, "user", id)` finds it.
   */
  audit?: (input: {
    orgId: string;
    action: string;
    actorId: string;
    subjectId: string;
    actorType?: "user" | "service" | "provider" | "system";
    subjectType?: string;
    metadata?: Record<string, unknown>;
    idempotencyKey?: string;
  }) => Promise<void>;
  /** Durable audit queue for changes whose state write is not already inside the org lock. */
  enqueueAudit?: (event: AuthAuditEventInput) => Promise<void>;
  /** The same queue, exposed for an atomic enqueue inside the tenant-settings transaction. */
  auditOutbox?: OutboxStore;
}

export interface AuthorizationRouteDeps {
  authorization: AuthorizationService;
  tenantSettings?: TenantSettingsService;
}

export async function requireAuthManage(
  c: Context,
): Promise<Awaited<ReturnType<typeof requirePermission>>> {
  return requirePermission(c, PERMISSIONS.AUTH_MANAGE);
}

/** Access manager or store admin — tags, teams, capped user invite. */
export async function requireScopeOrAuthManage(
  c: Context,
): Promise<Awaited<ReturnType<typeof requirePermission>>> {
  const auth = await requirePermission(c, PERMISSIONS.SCOPE_MANAGE);
  if (!(auth instanceof Response)) return auth;
  return requireAuthManage(c);
}
