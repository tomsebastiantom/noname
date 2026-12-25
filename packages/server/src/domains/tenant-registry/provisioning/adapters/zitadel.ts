import { randomBytes } from "node:crypto";
import { FIRST_ADMIN_ROLE_KEYS } from "@noname/auth";
import {
  listProjectAuthorizations,
  upsertUserProjectRoles,
} from "../../../../kernel/auth/zitadel/authorizations";
import {
  ConflictError,
  ContractError,
  DomainError,
  ServiceUnavailableError,
} from "../../../../kernel/errors/domain-error";
import { zitadelAdminPat, zitadelProjectId } from "../../../../kernel/runtime/zitadel-credentials";
import { zitadelIssuer } from "../../../../kernel/runtime/zitadel-issuer";
import { noteSwallowed } from "../../../../platform/swallowed";

/**
 * IdP provisioning for phases 2–3 of the tenant RFC.
 *
 * Every call here needs **instance-level** authority: creating a ZITADEL org, granting a project into another org,
 * and creating a machine user inside that org. The API's own service account is admin in its own org only, so this
 * adapter authenticates with `ZITADEL_ADMIN_PAT` and **fails closed** when it is absent — a tenant must never be
 * recorded as `ready` because the IdP half was silently skipped.
 */
// One definition of the port, in the service that drives it; the adapter asserted its own copy, so a member added there did not reach here.
import type { ProvisionerPort } from "../service";

export type { ProvisionerPort };

/** What `ensureOrg` resolves to: the tenant's org id, and whether this run created it. */
export type ProvisionedOrg = { orgId: string; created: boolean };

type AdminConfig = { issuer: string; pat: string; projectId: string };

function config(): AdminConfig {
  const issuer = zitadelIssuer();
  const pat = zitadelAdminPat() ?? "";
  const projectId = zitadelProjectId() ?? "";
  if (!pat) {
    throw new ServiceUnavailableError(
      "ZITADEL_ADMIN_PAT is required for tenant provisioning (instance-level admin); refusing to record a ready tenant without it",
    );
  }
  if (!projectId)
    throw new ServiceUnavailableError("ZITADEL_PROJECT_ID is required for tenant provisioning");
  return { issuer, pat, projectId };
}

async function call<T>(
  admin: AdminConfig,
  method: "GET" | "POST" | "PUT",
  path: string,
  orgId: string | null,
  body?: unknown,
): Promise<T> {
  const response = await fetch(`${admin.issuer}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${admin.pat}`,
      "Content-Type": "application/json",
      ...(orgId ? { "x-zitadel-orgid": orgId } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  if (!response.ok) {
    // ZITADEL answers with gRPC status codes in the body; `6` is Already Exists. Carried as data so retry classification does not read prose (SRV-ID-08).
    let code: number | undefined;
    try {
      code = (JSON.parse(text) as { code?: number }).code;
    } catch (cause) {
      // Expected for a non-JSON body (a proxy's HTML error page, an empty 502). Counted rather than swallowed: a rate of these is a fact an operator should see.
      noteSwallowed("zitadel.error-body-not-json", cause);
      code = undefined;
    }
    throw new ServiceUnavailableError(
      `${method} ${path} → ${response.status}: ${text.slice(0, 300)}`,
      { status: response.status, ...(code === undefined ? {} : { code }) },
    );
  }
  return (text ? JSON.parse(text) : {}) as T;
}

/**
 * Whether a failed call means "this already exists", which provisioning treats as success.
 *
 * The adapter classified retries by matching the message text — `/already exists|409|Conflict/i` — which is the root cause SRV-ID-08 names: a wording change in
 * ZITADEL, or a tenant name that happens to contain "conflict", would reclassify a real failure as a retry. The status and ZITADEL's own gRPC code are data now.
 */
export function isAlreadyExists(cause: unknown): boolean {
  const details = (cause as { details?: { status?: number; code?: number } } | null)?.details;
  if (!details) return false;
  // 409 is HTTP's own "already exists"; 6 is ZITADEL's gRPC Already Exists (which some endpoints report with a 400).
  return details.status === 409 || details.code === 6;
}

const ORG_SEARCH_PAGE = 100;
/** Bounded: a misbehaving IdP that never reports exhaustion cannot loop forever. */
const ORG_SEARCH_MAX_PAGES = 50;
/**
 * Create-conflict recovery: the request thread already ensured the org, and ZITADEL's org search can
 * lag the create, so a run can miss it in the initial search and then get Already-Exists on create.
 * Re-search briefly before giving up; the org exists, this run only has to find its id.
 */
const ORG_CONFLICT_RETRIES = 5;
const ORG_CONFLICT_RETRY_MS = 150;
/**
 * Grant read-back lag: after `POST /grants` the grant search index can lag, so an immediate read-back
 * sees the grant absent or with no `grantedRoleKeys` yet. That used to fail `identity` with
 * "active but carries no role" on every fresh onboarding and only succeed on the BullMQ retry.
 * Poll briefly for the roles the create asked for; the grant already exists, so never create again.
 */
const GRANT_READBACK_RETRIES = 6;
const GRANT_READBACK_RETRY_MS = 250;
/**
 * User-create conflict recovery: an Already-Exists on `POST /v2/users/human` means either the search index
 * lagged a retried create, or the email exists in **another** org — ZITADEL usernames are instance-wide
 * (live probe 2026-12-24: creating the same email in a second org answered 409 code 6 "User already
 * exists"). Re-search **this** org a few times; only a user in this org is reusable. Finding none is a
 * typed cross-org conflict, never "already exists ⇒ success".
 */
const USER_CONFLICT_RETRIES = 5;
const USER_CONFLICT_RETRY_MS = 150;
/**
 * Role-grant propagation lag: after `ensureProjectGrant` read back the union, ZITADEL can still answer
 * `Project role not found` on the authorization write for a moment. Retry boundedly. This is prose-matched
 * only because the authorization API exposes no typed code for it — the same exception the eval-account
 * grant already records for `Project Grant not found`.
 */
const ROLE_GRANT_RETRIES = 5;
const ROLE_GRANT_RETRY_MS = 500;
const ORG_OWNER_ROLE = "ORG_OWNER";
const REPAIR_FIRST_ADMINS_COMMAND = "pnpm platform:repair-first-admins --apply";

/**
 * Typed refusal for a first-admin invite that found an existing user in a state other than ACTIVE (D9).
 *
 * `USER_STATE_INITIAL` is the legacy first-admin state: embedded login and password reset both refuse it,
 * so the invite must not pretend to reuse it and must never delete/recreate the user in the request path.
 * The repair command converts it explicitly.
 */
export class FirstAdminUserStateError extends DomainError {
  constructor(input: { email: string; userId: string; state: string }) {
    const initial = input.state === "USER_STATE_INITIAL";
    super(
      initial
        ? `first-admin invite for ${input.email} found an existing user (${input.userId}) in state USER_STATE_INITIAL: INITIAL users cannot sign in or reset a password; run \`${REPAIR_FIRST_ADMINS_COMMAND}\` to convert it to ACTIVE`
        : `first-admin invite for ${input.email} found an existing user (${input.userId}) in state ${input.state}, not USER_STATE_ACTIVE; refusing to reuse an account that cannot sign in`,
      initial ? "FIRST_ADMIN_INITIAL_USER" : "FIRST_ADMIN_USER_NOT_ACTIVE",
      409,
      {
        reason: initial ? "INITIAL_USER" : "USER_NOT_ACTIVE",
        email: input.email,
        userId: input.userId,
        state: input.state,
        ...(initial ? { repairCommand: REPAIR_FIRST_ADMINS_COMMAND } : {}),
      },
    );
    this.name = "FirstAdminUserStateError";
  }
}

export type ZitadelProvisionerOptions = {
  /** Test seam: bounded re-search attempts after an Already-Exists create conflict. */
  orgConflictRetries?: number;
  orgConflictRetryMs?: number;
  /** Test seam: bounded read-back retries after a grant create while the grant search index lags. */
  grantReadbackRetries?: number;
  grantReadbackRetryMs?: number;
  /**
   * Test seam: bounded re-search attempts after an Already-Exists conflict on a human create (retried
   * create in this org vs an email owned by another org) or on an org-member add (the existing member row
   * whose roles must be unioned with `ORG_OWNER`).
   */
  userConflictRetries?: number;
  userConflictRetryMs?: number;
  /** Test seam: bounded retries when the authorization write lags the project-grant readback. */
  roleGrantRetries?: number;
  roleGrantRetryMs?: number;
  /** Test seam: bootstrap password generator for a newly created ACTIVE first admin. */
  newPassword?: () => string;
};

function delay(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function findOrgByName(
  admin: ReturnType<typeof config>,
  name: string,
): Promise<{ id: string; name: string } | null> {
  for (let page = 0; page < ORG_SEARCH_MAX_PAGES; page += 1) {
    const response = await call<{ result?: Array<{ id: string; name: string }> }>(
      admin,
      "POST",
      "/v2/organizations/_search",
      null,
      { queries: [], limit: ORG_SEARCH_PAGE, offset: page * ORG_SEARCH_PAGE },
    );
    const rows = response.result ?? [];
    const match = rows.find((org) => org.name === name);
    if (match) return match;
    if (rows.length < ORG_SEARCH_PAGE) return null;
  }
  return null;
}

type ProjectGrantRow = {
  /** The grant's id — `grantId`, not `id` (ZITADEL management v1 `grants/_search`, live probe 2026-12-24). */
  grantId?: string;
  grantedOrgId?: string;
  grantedRoleKeys?: string[];
};

type OrgMemberRow = { userId?: string; roles?: string[] };

/**
 * Find the user with this email **inside this org**, with its ZITADEL state, for the first-admin rules (D9).
 *
 * Management v1 with `x-zitadel-orgid` is org-scoped; `POST /v2/users` with the admin PAT is not (a live
 * probe returned other orgs' users), so it must never be used to classify whether this org already has a
 * user with the email. A missing state is reported as `USER_STATE_UNSPECIFIED`, which fails closed.
 */
async function findOrgUserByEmail(
  admin: AdminConfig,
  orgId: string,
  email: string,
): Promise<{ id: string; state: string } | null> {
  const search = await call<{ result?: Array<{ id?: string; state?: string }> }>(
    admin,
    "POST",
    "/management/v1/users/_search",
    orgId,
    {
      queries: [{ emailQuery: { emailAddress: email, method: "TEXT_QUERY_METHOD_EQUALS" } }],
      limit: 1,
    },
  );
  const row = search.result?.[0];
  if (!row?.id) return null;
  return { id: row.id, state: row.state ?? "USER_STATE_UNSPECIFIED" };
}

async function findTenantGrant(admin: AdminConfig, orgId: string): Promise<ProjectGrantRow | null> {
  const grants = await call<{ result?: ProjectGrantRow[] }>(
    admin,
    "POST",
    `/management/v1/projects/${admin.projectId}/grants/_search`,
    null,
    {},
  );
  return grants.result?.find((grant) => grant.grantedOrgId === orgId) ?? null;
}

async function findOrgMember(
  admin: AdminConfig,
  orgId: string,
  userId: string,
): Promise<OrgMemberRow | null> {
  const members = await call<{ result?: OrgMemberRow[] }>(
    admin,
    "POST",
    "/management/v1/orgs/me/members/_search",
    orgId,
    { queries: [{ userIdQuery: { userId } }] },
  );
  return members.result?.find((member) => member.userId === userId) ?? null;
}

/** Trim, drop blanks and deduplicate role keys, preserving order. */
function uniqueRoleKeys(keys: Array<string | undefined>): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const key of keys) {
    const trimmed = key?.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

/**
 * Ensure the user is an `ORG_OWNER` member of the tenant org (D4/D9).
 *
 * Adding `ORG_OWNER` must actually hold for an existing ACTIVE user who is already an org member with
 * another role (`ORG_OWNER_VIEWER`, say): `POST /orgs/me/members` for an existing member answers
 * Already-Exists, so the membership is read first and the owner role is **unioned** through
 * `PUT /orgs/me/members/{userId}`. Never drop an existing org role; never add `ORG_OWNER` twice.
 */
async function ensureOrgOwnerMember(
  admin: AdminConfig,
  orgId: string,
  userId: string,
  conflictRetries: number,
  conflictRetryMs: number,
): Promise<void> {
  const ensureOwnerIn = async (member: OrgMemberRow): Promise<void> => {
    const roles = uniqueRoleKeys([...(member.roles ?? []), ORG_OWNER_ROLE]);
    if ((member.roles ?? []).includes(ORG_OWNER_ROLE)) return;
    await call(admin, "PUT", `/management/v1/orgs/me/members/${userId}`, orgId, { roles });
  };

  const member = await findOrgMember(admin, orgId, userId);
  if (member) {
    await ensureOwnerIn(member);
    return;
  }
  try {
    await call(admin, "POST", "/management/v1/orgs/me/members", orgId, {
      userId,
      roles: [ORG_OWNER_ROLE],
    });
  } catch (cause) {
    if (!isAlreadyExists(cause)) throw cause;
    // Already a member: the member search raced the membership write. Re-read and union ORG_OWNER rather
    // than treating the conflict as proof the user owns the org.
    for (let attempt = 0; attempt < conflictRetries; attempt += 1) {
      if (attempt > 0) await delay(conflictRetryMs);
      const again = await findOrgMember(admin, orgId, userId);
      if (again) {
        await ensureOwnerIn(again);
        return;
      }
    }
    // The membership exists (the POST conflicted) but is not readable yet: tolerate as the documented
    // already-exists outcome; a re-invite re-reads and applies the union.
  }
}

/** Classify a searched user: only ACTIVE is reusable; INITIAL (and any other state) fails typed. */
function requireActiveUser(user: { id: string; state: string }, email: string): string {
  if (user.state === "USER_STATE_ACTIVE") return user.id;
  throw new FirstAdminUserStateError({ email, userId: user.id, state: user.state });
}

/**
 * Platform-operator human path, kept on its existing shape (RFC §4 non-goal): a passwordless INITIAL
 * human in the platform org plus `ORG_OWNER`. Tenant first admins never use this path (D1: new tenants
 * never create `INITIAL` users).
 */
async function ensurePlatformHumanAdmin(
  admin: AdminConfig,
  orgId: string,
  email: string,
): Promise<{ userId: string }> {
  const search = await call<{ result?: Array<{ id: string }> }>(
    admin,
    "POST",
    "/management/v1/users/_search",
    orgId,
    {
      queries: [{ emailQuery: { emailAddress: email, method: "TEXT_QUERY_METHOD_EQUALS" } }],
      limit: 1,
    },
  );
  let userId = search.result?.[0]?.id;
  if (!userId) {
    const created = await call<{ userId: string }>(
      admin,
      "POST",
      "/management/v1/users/human",
      orgId,
      {
        userName: email,
        // `email` is a top-level field of AddHumanUserRequest; nesting it under `profile` is rejected with
        // "value is required" — learned from the live run, not from the docs.
        email: { email },
        profile: { firstName: "Tenant", lastName: "Owner" },
      },
    );
    userId = created.userId;
  }
  // AddOrgMember takes a single `userId` (not `userIds`) — the plural form is rejected with
  // "UserId: value length must be between 1 and 200 runes" because the field never binds.
  await call(admin, "POST", "/management/v1/orgs/me/members", orgId, {
    userId,
    roles: [ORG_OWNER_ROLE],
  }).catch((cause) => {
    if (!isAlreadyExists(cause)) throw cause;
  });
  return { userId };
}

/** Prose classification for the one lag the authorization API exposes no typed code for (see constant). */
function isTransientRoleGrantError(cause: unknown): boolean {
  const message = cause instanceof Error ? cause.message : String(cause);
  return /Project (?:role|grant) not found/i.test(message);
}

export function createZitadelProvisioner(options: ZitadelProvisionerOptions = {}): ProvisionerPort {
  const conflictRetries = options.orgConflictRetries ?? ORG_CONFLICT_RETRIES;
  const conflictRetryMs = options.orgConflictRetryMs ?? ORG_CONFLICT_RETRY_MS;
  const grantReadbackRetries = options.grantReadbackRetries ?? GRANT_READBACK_RETRIES;
  const grantReadbackRetryMs = options.grantReadbackRetryMs ?? GRANT_READBACK_RETRY_MS;
  const userConflictRetries = options.userConflictRetries ?? USER_CONFLICT_RETRIES;
  const userConflictRetryMs = options.userConflictRetryMs ?? USER_CONFLICT_RETRY_MS;
  const roleGrantRetries = options.roleGrantRetries ?? ROLE_GRANT_RETRIES;
  const roleGrantRetryMs = options.roleGrantRetryMs ?? ROLE_GRANT_RETRY_MS;
  const newPassword = options.newPassword ?? (() => randomBytes(32).toString("base64url"));
  return {
    async ensureOrg(name) {
      const admin = config();
      // Paged: a single page of 100 made the lookup miss once the deployment had more orgs, so a re-run created a
      // duplicate instead of finding the existing one (SRV-ID-08).
      const found = await findOrgByName(admin, name);
      if (found) return { orgId: found.id, created: false };
      try {
        const created = await call<{ organizationId: string }>(
          admin,
          "POST",
          "/v2/organizations",
          null,
          {
            name,
          },
        );
        return { orgId: created.organizationId, created: true };
      } catch (cause) {
        if (!isAlreadyExists(cause)) throw cause;
        // Already Exists: the org was created (typically by the request thread before the run) but the
        // first search raced ZITADEL's search index. Re-search with short bounded retries and return
        // it as pre-existing — `created: false` is critical: compensation must not retire an org this
        // run did not create.
        for (let attempt = 0; attempt < conflictRetries; attempt += 1) {
          await delay(conflictRetryMs);
          const existing = await findOrgByName(admin, name);
          if (existing) return { orgId: existing.id, created: false };
        }
        throw cause;
      }
    },

    async retireOrg(orgId) {
      const admin = config();
      try {
        await call(admin, "POST", `/management/v1/orgs/${orgId}/_deactivate`, null);
        return { retired: true };
      } catch (cause) {
        // Already inactive is the outcome we wanted; anything else must reach the caller, which records it on the row.
        if (isAlreadyExists(cause)) return { retired: false };
        throw cause;
      }
    },

    async ensureProjectGrant(orgId, roleKeys) {
      const admin = config();
      // A grant may only name roles that exist on the project. Ensure each role first — idempotently.
      // (The tenant project used to carry only `eval_reader`; a staff role grant then failed with
      // `Errors.Project.Role.NotFound` — live probe 2026-12-24.)
      for (const roleKey of roleKeys) {
        await call(admin, "POST", `/management/v1/projects/${admin.projectId}/roles`, null, {
          roleKey,
          displayName: roleKey.replace(/_/g, " "),
          group: "Tenant",
        }).catch((cause) => {
          if (!isAlreadyExists(cause)) throw cause;
        });
      }
      const grantsPath = `/management/v1/projects/${admin.projectId}/grants`;
      const find = () => findTenantGrant(admin, orgId);

      // A grant is a fact, not a counter: search first, then create only when absent and **union-update**
      // when present. The old shape POSTed with `roleKeys` and ignored Already-Exists, so an existing
      // narrow grant (`["eval_reader"]`) was never expanded and every staff role grant failed.
      let grant = await find();
      if (!grant) {
        try {
          await call(admin, "POST", grantsPath, null, {
            projectId: admin.projectId,
            grantedOrgId: orgId,
            roleKeys,
          });
        } catch (cause) {
          if (!isAlreadyExists(cause)) throw cause;
          // Another writer (the queued identity run vs the invite thread) created the grant between the
          // search and the create. Never POST a second grant: re-find it and expand it below.
          grant = await find();
        }
      }
      if (grant) {
        const existing = grant.grantedRoleKeys ?? [];
        const missing = roleKeys.filter((key) => !existing.includes(key));
        if (missing.length === 0) {
          // The search that found the grant already read every requested role back: nothing to write and
          // the grant is visible for the role assignment that follows.
          return;
        }
        if (!grant.grantId) {
          throw new ContractError(`project grant for ${orgId}`, [
            `existing grant for ${orgId} has no grantId; cannot expand roles: ${missing.join(", ")}`,
          ]);
        }
        // ZITADEL replaces the whole role set on PUT, so the payload is the union of the existing roles
        // and the requested ones — never drop an existing role (RFC §7.2).
        const union = uniqueRoleKeys([...existing, ...roleKeys]);
        await call(admin, "PUT", `${grantsPath}/${grant.grantId}`, null, { roleKeys: union });
      }

      // Read it back. A grant with no roles is a bridge with no lanes: the tenant org can see the project but none of
      // its users can ever hold a role. The read-back is **eventually consistent** (ZITADEL's grant search lags the
      // create/update), so an immediate read after the write can see the grant absent or without its roles even though
      // the write committed — that was the real first-attempt `identity` failure ("active but carries no role"),
      // retried successfully by the queue. Poll the read-back boundedly for the requested roles. A thrown read error
      // is not a consistency lag and propagates immediately.
      const missingRoles = async (): Promise<string[]> => {
        const current = await find();
        const present = current?.grantedRoleKeys ?? [];
        return roleKeys.filter((key) => !present.includes(key));
      };

      let missing = await missingRoles();
      for (let attempt = 0; attempt < grantReadbackRetries && missing.length > 0; attempt += 1) {
        await delay(grantReadbackRetryMs);
        missing = await missingRoles();
      }
      if (missing.length > 0) {
        throw new ContractError(`project grant for ${orgId}`, [
          `active but carries no role: ${missing.join(", ")}`,
        ]);
      }
    },

    /**
     * Platform operator invite path (RFC §4 non-goal): unchanged — a passwordless INITIAL human in the
     * platform org, made ORG_OWNER, with `platform_operator` on the platform project. Kept separate from
     * the tenant first-admin path so platform human invites keep their existing behaviour.
     */
    async ensurePlatformOperator({ orgId, email }) {
      const admin = config();
      const projectId = process.env.ZITADEL_PLATFORM_PROJECT_ID?.trim();
      if (!projectId)
        throw new ServiceUnavailableError(
          "ZITADEL_PLATFORM_PROJECT_ID is required to grant platform_operator",
        );
      const { userId } = await ensurePlatformHumanAdmin(admin, orgId, email);
      await call(admin, "POST", `/management/v1/users/${userId}/grants`, orgId, {
        projectId,
        roleKeys: ["platform_operator"],
      }).catch((cause) => {
        if (!isAlreadyExists(cause)) throw cause;
      });
      return { userId };
    },

    /**
     * First-admin human (D1/D9, Option A): create the account **ACTIVE** inside the tenant org with a
     * 32-byte random bootstrap password (generated in memory, passed once to ZITADEL, never stored/logged/
     * mailed) and a verified email, or reuse an existing ACTIVE user. A legacy INITIAL user is a typed
     * refusal naming INITIAL and the repair command — never a silent reuse, never delete/recreate in the
     * request path.
     */
    async ensureActiveHumanAdmin({ orgId, email }) {
      const admin = config();
      const existing = await findOrgUserByEmail(admin, orgId, email);
      if (existing) return { userId: requireActiveUser(existing, email) };

      const password = newPassword();
      try {
        const created = await call<{ userId?: string }>(admin, "POST", "/v2/users/human", orgId, {
          // Same ACTIVE payload `registerHumanUser` uses (live-probed 2026-12-24): v2 accepts the admin
          // PAT with `x-zitadel-orgid`. `isVerified` is true because the set-password link proves the
          // mailbox (RFC §9.4); `changeRequired: false` because the invitee sets the password through
          // the reset code, not a forced-change login.
          organization: { orgId },
          username: email,
          profile: { givenName: "Tenant", familyName: "Owner", displayName: "Tenant Owner" },
          email: { email, isVerified: true },
          password: { password, changeRequired: false },
        });
        if (!created.userId) {
          throw new ServiceUnavailableError("ZITADEL did not return a user id");
        }
        return { userId: created.userId };
      } catch (cause) {
        if (!isAlreadyExists(cause)) throw cause;
        // Already-Exists on the create: either the search index lagged a prior/racing create in this org,
        // or the email belongs to a user in another org — ZITADEL usernames are instance-wide (live probe:
        // same email in a second org → 409 code 6 "User already exists"). Re-search THIS org; only a user
        // in this org may be reused. Finding none is a typed cross-org conflict, never success.
        for (let attempt = 0; attempt < userConflictRetries; attempt += 1) {
          if (attempt > 0) await delay(userConflictRetryMs);
          const again = await findOrgUserByEmail(admin, orgId, email);
          if (again) return { userId: requireActiveUser(again, email) };
        }
        throw new ConflictError(
          `cannot invite ${email}: email already exists in another organization (no user with that email exists in org ${orgId})`,
          { reason: "EMAIL_IN_ANOTHER_ORGANIZATION", email, orgId },
        );
      }
    },

    /**
     * First tenant admin (D1/D4/D9): ACTIVE human + `ORG_OWNER` org membership (unioned) + `FIRST_ADMIN_ROLE_KEYS`
     * project roles (unioned with the user's existing project roles; never dropped). The caller must ensure
     * the tenant project grant carries the catalog before this — the service does so first (D6).
     */
    async ensureFirstAdmin({ orgId, email }) {
      const admin = config();
      const { userId } = await this.ensureActiveHumanAdmin({ orgId, email });
      await ensureOrgOwnerMember(admin, orgId, userId, userConflictRetries, userConflictRetryMs);

      // Assign through the existing AuthorizationService writer (the same one Team invites and seeding use):
      // ZITADEL's UpdateAuthorization/CreateAuthorization replace the whole role set, so the payload is the
      // union of the user's current project roles and FIRST_ADMIN_ROLE_KEYS. Reusing the one writer keeps
      // role semantics in a single place (no second grant path to drift).
      const reconcileRoles = async (): Promise<void> => {
        const rows = await listProjectAuthorizations(orgId, admin.projectId);
        const row = rows.find((candidate) => candidate.user?.id === userId);
        const current = uniqueRoleKeys((row?.roles ?? []).map((role) => role.key));
        if (FIRST_ADMIN_ROLE_KEYS.every((key) => current.includes(key))) return;
        const union = uniqueRoleKeys([...current, ...FIRST_ADMIN_ROLE_KEYS]);
        await upsertUserProjectRoles(orgId, admin.projectId, userId, union);
      };
      let lastError: unknown;
      for (let attempt = 0; attempt < roleGrantRetries; attempt += 1) {
        try {
          await reconcileRoles();
          lastError = undefined;
          break;
        } catch (cause) {
          lastError = cause;
          if (!isTransientRoleGrantError(cause)) break;
          if (attempt < roleGrantRetries - 1) await delay(roleGrantRetryMs);
        }
      }
      if (lastError) throw lastError;
      return { userId };
    },

    async deactivateEvalAccount({ orgId, accountName }) {
      const admin = config();
      const search = await call<{ result?: Array<{ id: string; state?: string }> }>(
        admin,
        "POST",
        "/management/v1/users/_search",
        orgId,
        {
          queries: [
            { userNameQuery: { userName: accountName, method: "TEXT_QUERY_METHOD_EQUALS" } },
          ],
          limit: 1,
        },
      );
      const user = search.result?.[0];
      if (!user) return { deactivated: false };
      if (user.state === "USER_STATE_INACTIVE") return { deactivated: false };
      await call(admin, "POST", `/management/v1/users/${user.id}/_deactivate`, orgId, {});
      return { deactivated: true };
    },

    async ensureEvalAccount({ orgId, roleKey, accountName }) {
      const admin = config();
      const search = await call<{
        result?: Array<{ id: string; userName: string; aggregate?: unknown }>;
      }>(admin, "POST", "/management/v1/users/_search", orgId, {
        queries: [{ userNameQuery: { userName: accountName, method: "TEXT_QUERY_METHOD_EQUALS" } }],
        limit: 1,
      });
      let userId = search.result?.find(
        (user) => user.userName === accountName && user.aggregate,
      )?.id;

      if (!userId) {
        const created = await call<{ userId: string }>(
          admin,
          "POST",
          "/management/v1/users/machine",
          orgId,
          {
            userName: accountName,
            name: accountName,
            description: "Tenant eval runner (service account)",
            accessTokenType: "ACCESS_TOKEN_TYPE_JWT",
          },
        );
        userId = created.userId;
      }

      // ZITADEL projects an org's project grant asynchronously. Granting the role to the account immediately after
      // creating that grant can answer "Project Grant not found" — a race, not a bad request. Retry briefly, then fail.
      const grantRole = () =>
        call(admin, "POST", `/management/v1/users/${userId}/grants`, orgId, {
          projectId: admin.projectId,
          roleKeys: [roleKey],
        });
      let lastError: unknown;
      for (let attempt = 0; attempt < 5; attempt += 1) {
        try {
          await grantRole();
          lastError = undefined;
          break;
        } catch (cause) {
          lastError = cause;
          if (isAlreadyExists(cause)) {
            lastError = undefined;
            break;
          }
          // Still prose, and only here: "Project Grant not found" is a transient read-after-write on a resource ZITADEL has just created, and the API exposes no
          // typed code for it. Named in the register rather than dressed up as typed.
          if (!/Project Grant not found/i.test(String(cause))) break;
          await new Promise((resolve) => setTimeout(resolve, 800));
        }
      }
      if (lastError) throw lastError;

      return { userId };
    },
  };
}
