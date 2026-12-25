import { randomBytes } from "node:crypto";
import { FIRST_ADMIN_ROLE_KEYS, tenantProjectRoleSpec } from "@noname/auth";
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
  method: "GET" | "POST" | "PUT" | "DELETE",
  path: string,
  orgId: string | null,
  body?: unknown,
  options?: {
    /**
     * Do not carry the IdP response body into the thrown error. Set only for a call whose request body
     * carries a one-time secret (the first-admin bootstrap password): ZITADEL normally echoes field names,
     * but a proxy/gateway could reflect the request, and RFC §9.1 forbids the password reaching an error
     * message, a log or Postgres (`steps.invite.error` / `lastError`). Status and the numeric gRPC code stay
     * as data so Already-Exists classification is unaffected.
     */
    redactResponseBody?: boolean;
  },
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
      options?.redactResponseBody
        ? `${method} ${path} → ${response.status}: response body redacted (request carried a one-time secret)`
        : `${method} ${path} → ${response.status}: ${text.slice(0, 300)}`,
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
 * Project-grant search paging. ZITADEL management v1 `ListProjectGrants` has no `grantedOrgId` filter and
 * caps an unpaginated request at `MaxQueryLimit` (1000, TA 10018); after that a tenant whose grant is off
 * page 1 would look absent (create → Already-Exists → re-find miss → readback ContractError loop). The only
 * pagination shape v1 honours is the nested `query: { limit, offset }` (top-level `limit`/`offset` is
 * ignored — live probe 2026-12-24). Paginate client-side until the tenant's grant is found or a short page
 * / `details.totalResult` ends the scan; bounded pages so a misbehaving IdP cannot loop forever.
 */
const GRANT_SEARCH_PAGE = 1000;
const GRANT_SEARCH_MAX_PAGES = 100;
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
  /** Test seam: page size for the paginated project-grant search (defaults to ZITADEL's 1000-row page). */
  grantSearchPageSize?: number;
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
  grantedRoleKeys?: readonly string[];
};

/** External payload: `roles` is `unknown` on purpose so a missing/malformed list fails closed, not as empty. */
type OrgMemberRow = { userId?: string; roles?: unknown };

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

/**
 * Find the tenant's grant across **all** pages of the project's grants.
 *
 * `ListProjectGrants` has no `grantedOrgId` filter and v1 caps an unpaginated request at `MaxQueryLimit`
 * (1000); a grant past the first page used to look absent and send `ensureProjectGrant` into a
 * create → Already-Exists → re-find-miss → readback-ContractError loop. Paginate with the one shape v1
 * honours (`query: { limit, offset }` — top-level `limit`/`offset` is ignored, live probe 2026-12-24) until
 * the tenant's grant is found or a short page / `details.totalResult` ends the scan. Bounded pages keep a
 * misbehaving IdP from looping forever, and exhausting the bound fails typed instead of pretending absent.
 */
async function findTenantGrant(
  admin: AdminConfig,
  orgId: string,
  pageSize: number,
): Promise<ProjectGrantRow | null> {
  for (let page = 0; page < GRANT_SEARCH_MAX_PAGES; page += 1) {
    const offset = page * pageSize;
    const grants = await call<{
      result?: ProjectGrantRow[];
      details?: { totalResult?: string | number };
    }>(admin, "POST", `/management/v1/projects/${admin.projectId}/grants/_search`, null, {
      query: { limit: pageSize, offset },
    });
    const rows = grants.result ?? [];
    const match = rows.find((grant) => grant.grantedOrgId === orgId);
    if (match) return match;
    if (rows.length < pageSize) return null;
    const total = Number(grants.details?.totalResult);
    if (Number.isFinite(total) && offset + rows.length >= total) return null;
  }
  throw new ContractError(`project grant for ${orgId}`, [
    `grant search did not find the tenant grant within ${GRANT_SEARCH_MAX_PAGES} pages of ${pageSize}`,
  ]);
}

/**
 * Read a grant's role list safely.
 *
 * An absent `grantedRoleKeys` is indistinguishable from a legitimately empty list in ZITADEL's JSON
 * (proto3 omits empty repeated fields), so it is read as empty. That fallback is safe for the union PUT:
 * both `ensureProjectGrant` callers pass the full tenant catalog, so the union still names every
 * tenant-grantable role and cannot drop one. A **present** non-array (or non-string) value is malformed and
 * fails closed rather than being treated as empty before a destructive whole-set PUT.
 */
function readGrantedRoleKeys(grant: ProjectGrantRow | null, orgId: string): string[] {
  const raw: unknown = grant?.grantedRoleKeys;
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.some((key: unknown) => typeof key !== "string")) {
    throw new ContractError(`project grant for ${orgId}`, [
      "grant has a malformed grantedRoleKeys; refusing to treat it as an empty role set",
    ]);
  }
  return raw as string[];
}

/** One legacy human first admin found in a tenant org (repair CLI, RFC §6.6). */
export type InitialTenantUser = { userId: string; email: string };

/** Pages of 500 keep the org-scoped INITIAL scan cheap; the bound stops a misbehaving IdP. */
const INITIAL_USERS_PAGE = 500;
const INITIAL_USERS_MAX_PAGES = 50;

/**
 * Every `USER_STATE_INITIAL` human inside one tenant org, for the legacy repair CLI.
 *
 * Management v1 with `x-zitadel-orgid` is org-scoped (live probe 2026-12-24); `POST /v2/users` with the
 * admin PAT is instance-wide, so it must never be used here (a list would carry other tenants' users).
 */
export async function listInitialTenantUsers(orgId: string): Promise<InitialTenantUser[]> {
  const admin = config();
  const users: InitialTenantUser[] = [];
  let complete = false;
  for (let page = 0; page < INITIAL_USERS_MAX_PAGES; page += 1) {
    const offset = page * INITIAL_USERS_PAGE;
    const response = await call<{
      result?: Array<{
        id?: string;
        state?: string;
        userName?: string;
        human?: { email?: { email?: string } };
      }>;
      details?: { totalResult?: string | number };
    }>(admin, "POST", "/management/v1/users/_search", orgId, {
      queries: [{ stateQuery: { state: "USER_STATE_INITIAL" } }],
      limit: INITIAL_USERS_PAGE,
      offset,
    });
    const rows = response.result ?? [];
    for (const row of rows) {
      // Defensive: the server already filtered to INITIAL, but never report a user the row itself does not
      // classify as INITIAL — the repair must not delete a user that can sign in.
      if (row.state !== "USER_STATE_INITIAL") continue;
      const userId = row.id?.trim();
      const email = (row.human?.email?.email ?? row.userName ?? "").trim();
      if (userId && email) users.push({ userId, email });
    }
    if (rows.length < INITIAL_USERS_PAGE) {
      complete = true;
      break;
    }
    const total = Number(response.details?.totalResult);
    if (Number.isFinite(total) && offset + rows.length >= total) {
      complete = true;
      break;
    }
  }
  if (!complete) {
    // Never return a partial INITIAL list: a repair that misses an owner would report success while leaving
    // a legacy INITIAL account untouched. Fail loudly instead (the caller can inspect/raise the bound).
    throw new ContractError(`INITIAL users for ${orgId}`, [
      `INITIAL user scan exceeded ${INITIAL_USERS_MAX_PAGES} pages of ${INITIAL_USERS_PAGE}; refusing a partial repair`,
    ]);
  }
  return users;
}

/**
 * User ids that hold the ZITADEL org role `ORG_OWNER` in this tenant org, for the legacy repair CLI.
 *
 * Members are read org-scoped (`x-zitadel-orgid`). A member row without a readable roles list is skipped
 * rather than guessed; the provisioning-step reference still finds a referenced INITIAL user.
 */
export async function listOrgOwnerUserIds(orgId: string): Promise<string[]> {
  const admin = config();
  const response = await call<{
    result?: Array<{ userId?: string; roles?: unknown }>;
    details?: { totalResult?: string | number };
  }>(admin, "POST", "/management/v1/orgs/me/members/_search", orgId, { queries: [] });
  const rows = response.result ?? [];
  const total = Number(response.details?.totalResult);
  if (Number.isFinite(total) && rows.length < total) {
    // Members search ignores limit/offset in this ZITADEL build (live probe 2026-12-24) but reports the
    // total; a short page means truncation, which could hide a legacy INITIAL ORG_OWNER. Fail loudly.
    throw new ContractError(`org members for ${orgId}`, [
      `members search returned ${rows.length} of ${total}; refusing a partial ORG_OWNER scan`,
    ]);
  }
  const ids: string[] = [];
  for (const member of rows) {
    const userId = member.userId?.trim();
    if (!userId) continue;
    if (Array.isArray(member.roles) && member.roles.includes(ORG_OWNER_ROLE)) ids.push(userId);
  }
  return ids;
}

/**
 * Delete a never-initialized legacy user (repair only).
 *
 * The destructive invariant is enforced here, not by caller trust: immediately before `DELETE`, the
 * user must still be in this org's org-scoped `USER_STATE_INITIAL` list. A discovered candidate that
 * transitioned to ACTIVE in the meantime is refused typed (no delete). ZITADEL has no conditional
 * delete, so a read→delete TOCTOU window remains and is recorded as a residual.
 */
export async function deleteTenantUser(orgId: string, userId: string): Promise<void> {
  const stillInitial = await listInitialTenantUsers(orgId);
  if (!stillInitial.some((user) => user.userId === userId)) {
    throw new ConflictError(
      `refusing to delete user ${userId} in org ${orgId}: it is not USER_STATE_INITIAL`,
      { orgId, userId, reason: "NOT_INITIAL" },
    );
  }
  const admin = config();
  await call(admin, "DELETE", `/v2/users/${encodeURIComponent(userId)}`, orgId);
}

/** The tenant project grant's current role keys, for the repair CLI's dry-run plan/apply diff. */
export async function readTenantGrantRoleKeys(orgId: string): Promise<string[]> {
  const admin = config();
  const grant = await findTenantGrant(admin, orgId, GRANT_SEARCH_PAGE);
  return readGrantedRoleKeys(grant, orgId);
}

/**
 * The org that owns the configured tenant project. ZITADEL has no project grant for a project's own
 * owner: granting it to itself answers 400 "Project Grant is invalid" (live probe 2026-12-25, demo
 * tenant `yogastore`). Repair uses this to treat an owner tenant's grant as not applicable instead of
 * failing the whole run.
 */
export async function readProjectOwnerOrgId(): Promise<string | null> {
  const admin = config();
  const project = await call<{ project?: { details?: { resourceOwner?: string } } }>(
    admin,
    "GET",
    `/management/v1/projects/${admin.projectId}`,
    null,
  );
  return project.project?.details?.resourceOwner?.trim() || null;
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
    const existingRoles: unknown = member.roles;
    // ZITADEL's member PUT replaces the whole role set, so a found row without a readable roles list must
    // fail closed — defaulting to [] would silently drop an existing org role (e.g. ORG_OWNER_VIEWER).
    if (
      !Array.isArray(existingRoles) ||
      existingRoles.some((role: unknown) => typeof role !== "string")
    ) {
      throw new ContractError(`org member for ${orgId}`, [
        `member ${userId} has no readable roles list; refusing to replace its org roles with ORG_OWNER`,
      ]);
    }
    if (existingRoles.includes(ORG_OWNER_ROLE)) return;
    const roles = uniqueRoleKeys([...existingRoles, ORG_OWNER_ROLE]);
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
    // than treating the conflict as proof the user owns the org. If the member row never becomes readable,
    // fail closed: an invite must never report done (and audit ORG_OWNER) without actually adding it.
    const attempts = Math.max(1, conflictRetries);
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      if (attempt > 0) await delay(conflictRetryMs);
      const again = await findOrgMember(admin, orgId, userId);
      if (again) {
        await ensureOwnerIn(again);
        return;
      }
    }
    throw new ServiceUnavailableError(
      `org member ${userId} in org ${orgId} exists (membership add answered Already-Exists) but its roles could not be read to add ORG_OWNER; retry the invite`,
      { reason: "MEMBER_ROLES_UNVERIFIED", userId, orgId },
    );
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
  const grantSearchPageSize = Math.max(1, options.grantSearchPageSize ?? GRANT_SEARCH_PAGE);
  // "Retries" are bounded attempts: a 0/negative seam must still make the one safety attempt, never skip
  // the re-read/reconcile step and report success (review P3-1/F7).
  const userConflictAttempts = Math.max(1, options.userConflictRetries ?? USER_CONFLICT_RETRIES);
  const userConflictRetryMs = options.userConflictRetryMs ?? USER_CONFLICT_RETRY_MS;
  const roleGrantAttempts = Math.max(1, options.roleGrantRetries ?? ROLE_GRANT_RETRIES);
  const roleGrantRetryMs = options.roleGrantRetryMs ?? ROLE_GRANT_RETRY_MS;
  // ZITADEL's password complexity rejects a base64url-only secret whenever the random suffix happens to
  // contain no symbol it counts (`-`/`_` are not guaranteed to satisfy the policy; live 400 "Password must
  // contain symbol"). The one-time bootstrap secret is never shown to a human: guarantee upper, lower,
  // digit and symbol explicitly so first-admin create — platform invite, signup owner, Team invite and the
  // repair CLI — cannot fail on a password draw.
  const newPassword =
    options.newPassword ?? (() => `${randomBytes(32).toString("base64url")}Aa1!`);

  /**
   * First-admin human (D1/D9, Option A): create the account **ACTIVE** inside the tenant org with a
   * 32-byte random bootstrap password (generated in memory, passed once to ZITADEL, never stored/logged/
   * mailed) and a verified email, or reuse an existing ACTIVE user. A legacy INITIAL user is a typed
   * refusal naming INITIAL and the repair command — never a silent reuse, never delete/recreate in the
   * request path.
   */
  async function ensureActiveHumanAdminImpl(input: {
    orgId: string;
    email: string;
  }): Promise<{ userId: string }> {
    const { orgId, email } = input;
    const admin = config();
    const existing = await findOrgUserByEmail(admin, orgId, email);
    if (existing) return { userId: requireActiveUser(existing, email) };

    const password = newPassword();
    try {
      const created = await call<{ userId?: string }>(
        admin,
        "POST",
        "/v2/users/human",
        orgId,
        {
          // Same ACTIVE payload `registerHumanUser` uses (live-probed 2026-12-24): v2 accepts the admin
          // PAT with `x-zitadel-orgid`. `isVerified` is true because the set-password link proves the
          // mailbox (RFC §9.4); `changeRequired: false` because the invitee sets the password through
          // the reset code, not a forced-change login.
          organization: { orgId },
          username: email,
          profile: { givenName: "Tenant", familyName: "Owner", displayName: "Tenant Owner" },
          email: { email, isVerified: true },
          password: { password, changeRequired: false },
        },
        // The only request carrying the one-time bootstrap secret: never carry the IdP response body into
        // the thrown error, because `service.invite` persists error text in `steps.invite.error`/`lastError`
        // and RFC §9.1 forbids the password reaching Postgres, logs or error messages (review F3).
        { redactResponseBody: true },
      );
      if (!created.userId) {
        throw new ServiceUnavailableError("ZITADEL did not return a user id");
      }
      return { userId: created.userId };
    } catch (cause) {
      if (!isAlreadyExists(cause)) throw cause;
      // Already-Exists on the create: either the search index lagged a prior/racing create in this org,
      // or the email belongs to a user in another org — ZITADEL usernames are instance-wide (live probe:
      // same email in a second org → 409 code 6 "User already exists"). Re-search THIS org; only a user
      // in this org may be reused. Finding none after the bounded re-search is a typed conflict, never
      // success — and says what was observed (a same-org user whose index lags past the bound is still
      // possible), rather than claiming certainty about another org (review F5/P3-3).
      for (let attempt = 0; attempt < userConflictAttempts; attempt += 1) {
        if (attempt > 0) await delay(userConflictRetryMs);
        const again = await findOrgUserByEmail(admin, orgId, email);
        if (again) return { userId: requireActiveUser(again, email) };
      }
      throw new ConflictError(
        `cannot invite ${email}: no user with that email was found in organization ${orgId} after ${userConflictAttempts} bounded re-search(es); the email is likely already registered in another organization (ZITADEL usernames are instance-wide) — retry if you expect an existing user in this organization`,
        { reason: "EMAIL_IN_ANOTHER_ORGANIZATION", email, orgId, reSearches: userConflictAttempts },
      );
    }
  }

  /**
   * First tenant admin (D1/D4/D9): ACTIVE human + `ORG_OWNER` org membership (unioned) + `FIRST_ADMIN_ROLE_KEYS`
   * project roles (unioned with the user's existing project roles; never dropped). The caller must ensure
   * the tenant project grant carries the catalog before this — the service does so first (D6).
   */
  async function ensureFirstAdminImpl(input: {
    orgId: string;
    email: string;
  }): Promise<{ userId: string }> {
    const { orgId, email } = input;
    const admin = config();
    // Local function, not `this`: destructuring the provisioner (or wrapping it) must not break the flow
    // (review F7). `ensureActiveHumanAdmin` stays on the port for callers/tests.
    const { userId } = await ensureActiveHumanAdminImpl({ orgId, email });
    await ensureOrgOwnerMember(admin, orgId, userId, userConflictAttempts, userConflictRetryMs);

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
    for (let attempt = 0; attempt < roleGrantAttempts; attempt += 1) {
      try {
        await reconcileRoles();
        lastError = undefined;
        break;
      } catch (cause) {
        lastError = cause;
        if (!isTransientRoleGrantError(cause)) break;
        if (attempt < roleGrantAttempts - 1) await delay(roleGrantRetryMs);
      }
    }
    if (lastError) throw lastError;
    return { userId };
  }

  return {
    ensureActiveHumanAdmin: ensureActiveHumanAdminImpl,
    ensureFirstAdmin: ensureFirstAdminImpl,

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
      // Normalize once at the boundary: every step (role-ensure, create, union, readback, error) must use
      // the same deduped/trimmed requested set, so a future caller cannot make them disagree.
      const requested = uniqueRoleKeys([...roleKeys]);
      // A grant may only name roles that exist on the project. Ensure each role first — idempotently.
      // (The tenant project used to carry only `eval_reader`; a staff role grant then failed with
      // `Errors.Project.Role.NotFound` — live probe 2026-12-24.) Labels/groups come from the shared
      // `tenantProjectRoleSpec`, the same derivation `init:zitadel` uses (review P3-2).
      for (const roleKey of requested) {
        await call(
          admin,
          "POST",
          `/management/v1/projects/${admin.projectId}/roles`,
          null,
          tenantProjectRoleSpec(roleKey),
        ).catch((cause) => {
          if (!isAlreadyExists(cause)) throw cause;
        });
      }
      const grantsPath = `/management/v1/projects/${admin.projectId}/grants`;
      const find = () => findTenantGrant(admin, orgId, grantSearchPageSize);

      // A grant is a fact, not a counter: search every page first, then create only when absent and
      // **union-update** when present. The old shape POSTed with `roleKeys` and ignored Already-Exists, so
      // an existing narrow grant (`["eval_reader"]`) was never expanded and every staff role grant failed.
      let grant = await find();
      if (!grant) {
        try {
          await call(admin, "POST", grantsPath, null, {
            projectId: admin.projectId,
            grantedOrgId: orgId,
            roleKeys: requested,
          });
        } catch (cause) {
          if (!isAlreadyExists(cause)) throw cause;
          // Another writer (the queued identity run vs the invite thread) created the grant between the
          // search and the create. Never POST a second grant: re-find it (across pages) and expand it below.
          grant = await find();
        }
      }
      if (grant) {
        const existing = readGrantedRoleKeys(grant, orgId);
        const missing = requested.filter((key) => !existing.includes(key));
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
        const union = uniqueRoleKeys([...existing, ...requested]);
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
        const present = readGrantedRoleKeys(current, orgId);
        return requested.filter((key) => !present.includes(key));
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
        result?: Array<{ id: string; userName: string; machine?: unknown }>;
      }>(admin, "POST", "/management/v1/users/_search", orgId, {
        queries: [{ userNameQuery: { userName: accountName, method: "TEXT_QUERY_METHOD_EQUALS" } }],
        limit: 1,
      });
      // Management v1 serialises the machine account under `machine` (human accounts under `human`);
      // there is no `aggregate` field in this response (live probe 2026-12-25, reused legacy org). The
      // old `aggregate` check never matched, so a re-run always POSTed users/machine and got 409
      // "User already exists" instead of reusing the eval account idempotently.
      let userId = search.result?.find(
        (user) => user.userName === accountName && user.machine,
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
