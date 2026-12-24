import { ContractError, ServiceUnavailableError } from "../../../../kernel/errors/domain-error";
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
  method: "GET" | "POST",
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

export type ZitadelProvisionerOptions = {
  /** Test seam: bounded re-search attempts after an Already-Exists create conflict. */
  orgConflictRetries?: number;
  orgConflictRetryMs?: number;
  /** Test seam: bounded read-back retries after a grant create while the grant search index lags. */
  grantReadbackRetries?: number;
  grantReadbackRetryMs?: number;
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

export function createZitadelProvisioner(options: ZitadelProvisionerOptions = {}): ProvisionerPort {
  const conflictRetries = options.orgConflictRetries ?? ORG_CONFLICT_RETRIES;
  const conflictRetryMs = options.orgConflictRetryMs ?? ORG_CONFLICT_RETRY_MS;
  const grantReadbackRetries = options.grantReadbackRetries ?? GRANT_READBACK_RETRIES;
  const grantReadbackRetryMs = options.grantReadbackRetryMs ?? GRANT_READBACK_RETRY_MS;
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
      // A grant may only name roles that exist on the project. The tenant project does not carry the eval role by
      // default (live run: Errors.Project.Role.NotFound), so ensure them first — idempotently.
      for (const roleKey of roleKeys) {
        await call(admin, "POST", `/management/v1/projects/${admin.projectId}/roles`, null, {
          roleKey,
          displayName: roleKey.replace(/_/g, " "),
          group: "Tenant",
        }).catch((cause) => {
          if (!isAlreadyExists(cause)) throw cause;
        });
      }
      try {
        await call(admin, "POST", `/management/v1/projects/${admin.projectId}/grants`, null, {
          projectId: admin.projectId,
          grantedOrgId: orgId,
          roleKeys,
        });
      } catch (cause) {
        // A grant is a fact, not a counter: re-running provisioning must reuse it rather than fail the tenant.
        if (!isAlreadyExists(cause)) throw cause;
      }

      // Read it back. A grant with no roles is a bridge with no lanes: the tenant org can see the project but none of
      // its users can ever hold a role. The read-back is **eventually consistent** (ZITADEL's grant search lags the
      // create), so an immediate read after `POST /grants` can see the grant absent or without its roles even though
      // the write committed — that was the real first-attempt `identity` failure ("active but carries no role"),
      // retried successfully by the queue. Poll the read-back boundedly for the requested roles; the grant is already
      // created (one POST above), this only waits for the index. A thrown read error is not a consistency lag and
      // propagates immediately.
      const missingRoles = async (): Promise<string[]> => {
        const grants = await call<{
          result?: Array<{ grantedOrgId?: string; grantedRoleKeys?: string[] }>;
        }>(admin, "POST", `/management/v1/projects/${admin.projectId}/grants/_search`, null, {});
        const mine = grants.result?.find((grant) => grant.grantedOrgId === orgId);
        const present = mine?.grantedRoleKeys ?? [];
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
     * First human admin, invite-first: the account is created inside the tenant org (no password) and made
     * ORG_OWNER, so the customer owns their own org instead of borrowing a role on our project. Idempotent by email.
     */
    async ensurePlatformOperator({ orgId, email }) {
      const admin = config();
      const projectId = process.env.ZITADEL_PLATFORM_PROJECT_ID?.trim();
      if (!projectId)
        throw new ServiceUnavailableError(
          "ZITADEL_PLATFORM_PROJECT_ID is required to grant platform_operator",
        );
      const { userId } = await this.ensureHumanAdmin({ orgId, email });
      await call(admin, "POST", `/management/v1/users/${userId}/grants`, orgId, {
        projectId,
        roleKeys: ["platform_operator"],
      }).catch((cause) => {
        if (!isAlreadyExists(cause)) throw cause;
      });
      return { userId };
    },

    async ensureHumanAdmin({ orgId, email }) {
      const admin = config();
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
        roles: ["ORG_OWNER"],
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
