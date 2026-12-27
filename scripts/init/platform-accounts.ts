/**
 * Provision the platform control-plane identities in ZITADEL.
 *
 * Creates (idempotently):
 *   - a dedicated platform org (unless PLATFORM_ORG_ID is set)
 *   - a platform project with roles `platform_operator` and `eval_operator`
 *   - service accounts `release-operator`, `eval-runner` and `provisioner`
 *   - one JSON private key per service account, written under `zitadel_keys/`
 *   - one credential-lifecycle audit row per account, through the API (see `emitCredentialEvents`)
 *   - project role grants for each service account
 *
 * Run: pnpm init:platform-accounts
 * Requires: ZITADEL reachable + an admin credential (`ZITADEL_ADMIN_PAT` or the local login PAT).
 */
import "dotenv/config";
import { createHmac } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServiceAccountToken, type ServiceAccountKey } from "@noname/auth/service-account";
import { createDatabase } from "../../packages/server/src/drizzle";
import { tenantDirectory } from "../../packages/server/src/domains/tenant-registry/schema";
import { documents } from "../../packages/server/src/domains/documents/schema";
import { and, eq } from "drizzle-orm";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const ISSUER = process.env.ZITADEL_ISSUER ?? "http://localhost:8080";
const ENV_FILE = process.env.ENV_FILE ?? join(ROOT, ".env");
const PAT_PATH = join(ROOT, "zitadel_keys", "login-client.pat");

const PLATFORM_ORG_NAME = "noname-platform";
const PLATFORM_PROJECT_NAME = "noname-platform";
const KEY_EXPIRY = "2030-01-01T00:00:00Z";

const ROLES = [
  { roleKey: "platform_operator", displayName: "Platform release operator", group: "Platform" },
  { roleKey: "eval_operator", displayName: "Platform eval runner", group: "Platform" },
] as const;

const ACCOUNTS = [
  {
    userName: "release-operator",
    name: "Release operator",
    description: "Platform release waves (service account)",
    roleKey: "platform_operator",
    keyPath: "zitadel_keys/release-operator-sa.json",
    envKey: "RELEASE_OPERATOR_KEY_PATH",
  },
  {
    userName: "eval-runner",
    name: "Eval runner",
    description: "Platform eval worker (service account)",
    roleKey: "eval_operator",
    keyPath: "zitadel_keys/eval-runner-sa.json",
    envKey: "EVAL_RUNNER_KEY_PATH",
  },
  {
    /**
     * The provisioner is a *separate* identity from the credentials it creates, so the audit row for
     * "platform_operator granted to release-operator" names a principal, not the account that received the grant.
     * It holds the same role because it must be allowed to record credential events, nothing more.
     */
    userName: "provisioner",
    name: "Platform provisioner",
    description: "Provisioning identity (service account)",
    roleKey: "platform_operator",
    keyPath: "zitadel_keys/provisioner-sa.json",
    envKey: "PROVISIONER_KEY_PATH",
  },
] as const;

function adminPat(): string {
  const pat =
    process.env.ZITADEL_ADMIN_PAT?.trim() ||
    (existsSync(PAT_PATH) ? readFileSync(PAT_PATH, "utf8").trim() : "");
  if (!pat) {
    throw new Error(
      "ZITADEL_ADMIN_PAT is required (or run pnpm init:zitadel to create the local PAT)",
    );
  }
  return pat;
}

async function api<T>(
  pat: string,
  method: string,
  path: string,
  body?: unknown,
  orgId?: string,
): Promise<T> {
  const response = await fetch(`${ISSUER}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${pat}`,
      "Content-Type": "application/json",
      ...(orgId ? { "x-zitadel-orgid": orgId } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`${method} ${path} → ${response.status}: ${text}`);
  }
  return (text ? JSON.parse(text) : {}) as T;
}

function upsertEnv(key: string, value: string): void {
  const line = `${key}=${value}`;
  if (!existsSync(ENV_FILE)) {
    writeFileSync(ENV_FILE, `${line}\n`);
    return;
  }
  const content = readFileSync(ENV_FILE, "utf8");
  const pattern = new RegExp(`^${key}=.*$`, "m");
  writeFileSync(
    ENV_FILE,
    pattern.test(content) ? content.replace(pattern, line) : `${content.trimEnd()}\n${line}\n`,
  );
}

async function ensurePlatformOrg(pat: string): Promise<string> {
  const configured = process.env.PLATFORM_ORG_ID?.trim();
  if (configured) {
    console.log(`Platform org: ${configured} (from PLATFORM_ORG_ID)`);
    return configured;
  }

  const search = await api<{ result?: Array<{ id: string; name: string }> }>(
    pat,
    "POST",
    "/v2/organizations/_search",
    { queries: [], limit: 100 },
  );
  const existing = search.result?.find((org) => org.name === PLATFORM_ORG_NAME);
  if (existing) {
    console.log(`Platform org: ${existing.id} (reused)`);
    upsertEnv("PLATFORM_ORG_ID", existing.id);
    return existing.id;
  }

  const created = await api<{ organizationId: string }>(pat, "POST", "/v2/organizations", {
    name: PLATFORM_ORG_NAME,
  });
  console.log(`Platform org: ${created.organizationId} (created)`);
  upsertEnv("PLATFORM_ORG_ID", created.organizationId);
  return created.organizationId;
}

async function ensurePlatformProject(pat: string, orgId: string): Promise<string> {
  const configured = process.env.ZITADEL_PLATFORM_PROJECT_ID?.trim();
  if (configured) {
    console.log(`Platform project: ${configured} (from ZITADEL_PLATFORM_PROJECT_ID)`);
    return configured;
  }

  const search = await api<{ result?: Array<{ id: string; name: string }> }>(
    pat,
    "POST",
    "/management/v1/projects/_search",
    { queries: [], limit: 100 },
    orgId,
  );
  const existing = search.result?.find((project) => project.name === PLATFORM_PROJECT_NAME);
  if (existing) {
    console.log(`Platform project: ${existing.id} (reused)`);
    upsertEnv("ZITADEL_PLATFORM_PROJECT_ID", existing.id);
    return existing.id;
  }

  const created = await api<{ id: string }>(
    pat,
    "POST",
    "/management/v1/projects",
    { name: PLATFORM_PROJECT_NAME, projectRoleAssertion: true },
    orgId,
  );
  console.log(`Platform project: ${created.id} (created)`);
  upsertEnv("ZITADEL_PLATFORM_PROJECT_ID", created.id);
  return created.id;
}

async function ensureRoles(pat: string, orgId: string, projectId: string): Promise<void> {
  for (const role of ROLES) {
    try {
      await api(
        pat,
        "POST",
        `/management/v1/projects/${projectId}/roles`,
        { roleKey: role.roleKey, displayName: role.displayName, group: role.group },
        orgId,
      );
      console.log(`Role ${role.roleKey}: created`);
    } catch (error) {
      const message = (error as Error).message;
      if (/already exists|409/i.test(message)) {
        console.log(`Role ${role.roleKey}: exists`);
        continue;
      }
      throw error;
    }
  }
}

/**
 * The platform console is its own OIDC application on the platform project: a platform operator's
 * token must belong to the platform org, or `platform_operator` cannot be resolved from its grants.
 * The console serves on `platform.localhost` (the reserved `platform` slug); the dev client file is
 * written from the live issuer/client id so the browser and the API agree after a ZITADEL rebuild.
 */
async function ensurePlatformOidcApp(pat: string, orgId: string, projectId: string): Promise<void> {
  const appName = "noname-platform-console";
  const redirectUris = [
    "http://platform.localhost:5173/auth/callback",
    "http://noname-platform.localhost:5173/auth/callback",
  ];
  const postLogoutRedirectUris = [
    "http://platform.localhost:5173/login",
    "http://noname-platform.localhost:5173/login",
  ];
  const search = await api<{
    result?: Array<{ id: string; name?: string; oidcConfig?: { clientId?: string } }>;
  }>(
    pat,
    "POST",
    `/management/v1/projects/${projectId}/apps/_search`,
    { queries: [], limit: 100, offset: 0 },
    orgId,
  );
  const existing = search.result?.find((entry) => entry.name === appName);
  let appId = existing?.id;
  let clientId = existing?.oidcConfig?.clientId;
  if (appId && clientId) {
    try {
      await api(
        pat,
        "POST",
        "/zitadel.application.v2.ApplicationService/UpdateApplication",
        {
          applicationId: appId,
          projectId,
          oidcConfiguration: {
            redirectUris,
            postLogoutRedirectUris,
            accessTokenType: "OIDC_TOKEN_TYPE_JWT",
            accessTokenRoleAssertion: true,
            idTokenRoleAssertion: true,
          },
        },
        orgId,
      );
    } catch (error) {
      // Re-running with the same configuration answers 400 "No changes"; the desired state already holds.
      if (!/no changes/i.test(error instanceof Error ? error.message : String(error))) throw error;
    }
  } else {
    const created = await api<{ appId?: string; oidcConfiguration?: { clientId?: string } }>(
      pat,
      "POST",
      "/zitadel.application.v2.ApplicationService/CreateApplication",
      {
        projectId,
        name: appName,
        oidcConfiguration: {
          redirectUris,
          responseTypes: ["OIDC_RESPONSE_TYPE_CODE"],
          grantTypes: ["OIDC_GRANT_TYPE_AUTHORIZATION_CODE", "OIDC_GRANT_TYPE_REFRESH_TOKEN"],
          applicationType: "OIDC_APPLICATION_TYPE_USER_AGENT",
          authMethodType: "OIDC_AUTH_METHOD_TYPE_NONE",
          postLogoutRedirectUris,
          version: "OIDC_VERSION_1_0",
          developmentMode: true,
          accessTokenType: "OIDC_TOKEN_TYPE_JWT",
          accessTokenRoleAssertion: true,
          idTokenRoleAssertion: true,
        },
      },
      orgId,
    );
    appId = created.appId;
    clientId = created.oidcConfiguration?.clientId;
  }
  if (!clientId) throw new Error("Platform OIDC application has no clientId");
  const target = join(ROOT, "packages/client/public/oidc-platform.json");
  writeFileSync(
    target,
    `${JSON.stringify(
      {
        issuer: ISSUER,
        clientId,
        redirectUri: "http://platform.localhost:5173/auth/callback",
      },
      null,
      2,
    )}\n`,
  );
  console.log(
    `Platform console OIDC app: ${appId ?? "existing"} (client ${clientId}) → oidc-platform.json`,
  );
}

/**
 * The human platform operator.
 *
 * `requirePlatformOperator` demands two things that a service account cannot provide: a *user* token in the platform org, and the
 * `platform_operator` project role resolved server-side. Without this account the admin console's platform pages (tenant purge,
 * schedules) answer 403 for every human — which is why no operator-facing surface could be walked.
 */
const HUMAN_OPERATOR_DEFAULTS = {
  userName: "operator@noname.localhost",
  givenName: "Platform",
  familyName: "Operator",
};

async function findHumanUser(pat: string, orgId: string, userName: string): Promise<string | null> {
  const search = await api<{ result?: Array<{ id: string; userName: string; human?: unknown }> }>(
    pat,
    "POST",
    "/management/v1/users/_search",
    {
      queries: [{ userNameQuery: { userName, method: "TEXT_QUERY_METHOD_EQUALS" } }],
      limit: 1,
    },
    orgId,
  );
  const user = search.result?.find((entry) => entry.userName === userName && entry.human);
  return user?.id ?? null;
}

async function ensureHumanOperator(pat: string, orgId: string, projectId: string): Promise<void> {
  const userName = process.env.PLATFORM_OPERATOR_EMAIL?.trim() || HUMAN_OPERATOR_DEFAULTS.userName;
  const password = process.env.PLATFORM_OPERATOR_PASSWORD?.trim();
  if (!password) {
    throw new Error(
      "PLATFORM_OPERATOR_PASSWORD is required to create the human platform operator (it is never defaulted: a guessed password on a console that purges tenants is not a credential)",
    );
  }

  const existing = await findHumanUser(pat, orgId, userName);
  const userId =
    existing ??
    (
      await api<{ userId: string }>(
        pat,
        "POST",
        "/v2/users/human",
        {
          username: userName,
          organization: { orgId },
          profile: {
            givenName:
              process.env.PLATFORM_OPERATOR_GIVEN_NAME?.trim() || HUMAN_OPERATOR_DEFAULTS.givenName,
            familyName:
              process.env.PLATFORM_OPERATOR_FAMILY_NAME?.trim() ||
              HUMAN_OPERATOR_DEFAULTS.familyName,
          },
          email: { email: userName, isVerified: true },
          password: { password, changeRequired: false },
        },
        orgId,
      )
    ).userId;

  console.log(
    `Human platform operator ${userName}: ${userId} (${existing ? "reused" : "created"})`,
  );
  await ensureGrant(pat, orgId, userId, projectId, "platform_operator");
}

/**
 * Give the platform org a directory row with a slug.
 *
 * The org id travels to the API as `x-org-id`, which the edge derives by resolving the request host against `tenant_directory`.
 * Without a row the platform org has no host, so the console can never be opened in platform context and the guard's first check
 * cannot pass. `is_platform` keeps it out of every release wave (the directory filters on it).
 */
/**
 * The platform org's `tenant_settings` document — what the edge reads to turn a host into an org id.
 *
 * `ensurePlatformDirectoryRow` gives the tenant directory a slug (release waves read that), but slug → org resolution goes through
 * `documents(type='tenant_settings', key='default', data.slug)`. A platform org without that document has no reachable host.
 */
async function ensurePlatformSettingsDocument(orgId: string): Promise<void> {
  const slug = process.env.PLATFORM_SLUG?.trim() || "noname-platform";
  const url = process.env.DATABASE_URL?.trim();
  if (!url) throw new Error("DATABASE_URL is required to seed the platform tenant settings");
  const db = createDatabase(url);
  const existing = await db
    .select({ id: documents.id, data: documents.data })
    .from(documents)
    .where(
      and(
        eq(documents.orgId, orgId),
        eq(documents.type, "tenant_settings"),
        eq(documents.key, "default"),
      ),
    )
    .limit(1);
  if (existing.length > 0) {
    const data = (existing[0]?.data ?? {}) as Record<string, unknown>;
    if (data.slug === slug) {
      console.log(`Platform settings document: ${slug} (exists)`);
      return;
    }
    await db
      .update(documents)
      .set({ data: { ...data, slug } })
      .where(eq(documents.id, existing[0]!.id));
    console.log(`Platform settings document: slug updated to ${slug}`);
    return;
  }
  await db.insert(documents).values({
    orgId,
    type: "tenant_settings",
    key: "default",
    status: "published",
    data: { slug },
  });
  console.log(`Platform settings document: created for ${slug}`);
}

async function ensurePlatformDirectoryRow(orgId: string): Promise<void> {
  const slug = process.env.PLATFORM_SLUG?.trim() || "noname-platform";
  const url = process.env.DATABASE_URL?.trim();
  if (!url) throw new Error("DATABASE_URL is required to give the platform org a directory row");
  const db = createDatabase(url);
  await db
    .insert(tenantDirectory)
    .values({
      orgId,
      slug,
      status: "active",
      isPlatform: "true",
      provisioningState: "ready",
    })
    .onConflictDoUpdate({
      target: tenantDirectory.orgId,
      set: { slug, isPlatform: "true", provisioningState: "ready", updatedAt: new Date() },
    });
  console.log(`Platform directory row: ${slug} → ${orgId}`);
}

async function findAggregateUser(
  pat: string,
  orgId: string,
  userName: string,
): Promise<string | null> {
  const search = await api<{
    result?: Array<{
      id: string;
      userName: string;
      aggregate?: unknown;
      machine?: unknown;
      human?: unknown;
    }>;
  }>(
    pat,
    "POST",
    "/management/v1/users/_search",
    {
      queries: [
        {
          userNameQuery: { userName, method: "TEXT_QUERY_METHOD_EQUALS" },
        },
      ],
      limit: 1,
    },
    orgId,
  );
  // The exact-name query already pins the account. The ZITADEL search response carries the user
  // kind under `aggregate` on older instances and under `machine`/`human` on current ones; requiring
  // `aggregate` alone made the script miss existing service accounts and then fail 409 on create.
  const user = search.result?.find((entry) => entry.userName === userName);
  return user?.id ?? null;
}

async function ensureServiceAccount(
  pat: string,
  orgId: string,
  account: (typeof ACCOUNTS)[number],
): Promise<string> {
  const existing = await findAggregateUser(pat, orgId, account.userName);
  if (existing) {
    console.log(`Service account ${account.userName}: ${existing} (reused)`);
    return existing;
  }

  const created = await api<{ userId: string }>(
    pat,
    "POST",
    "/management/v1/users/machine",
    {
      userName: account.userName,
      name: account.name,
      description: account.description,
      accessTokenType: "ACCESS_TOKEN_TYPE_JWT",
    },
    orgId,
  );
  console.log(`Service account ${account.userName}: ${created.userId} (created)`);
  return created.userId;
}

async function ensureKey(
  pat: string,
  orgId: string,
  userId: string,
  account: (typeof ACCOUNTS)[number],
): Promise<void> {
  const path = join(ROOT, account.keyPath);
  if (existsSync(path)) {
    console.log(`Key ${account.userName}: ${account.keyPath} (exists)`);
    upsertEnv(account.envKey, account.keyPath);
    return;
  }

  const created = await api<{ keyId: string; keyContent: string }>(
    pat,
    "POST",
    `/v2/users/${userId}/keys`,
    { type: "KEY_TYPE_JSON", expirationDate: KEY_EXPIRY },
    orgId,
  );

  // keyContent is base64 of the JSON key file; decode before writing.
  const decoded = Buffer.from(created.keyContent, "base64").toString("utf8");
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(JSON.parse(decoded), null, 2)}\n`, { mode: 0o600 });
  console.log(`Key ${account.userName}: ${account.keyPath} (created)`);
  upsertEnv(account.envKey, account.keyPath);
}

async function ensureGrant(
  pat: string,
  orgId: string,
  userId: string,
  projectId: string,
  roleKey: string,
): Promise<void> {
  try {
    await api(
      pat,
      "POST",
      `/management/v1/users/${userId}/grants`,
      { projectId, roleKeys: [roleKey] },
      orgId,
    );
    console.log(`Grant ${roleKey}: created`);
  } catch (error) {
    const message = (error as Error).message;
    if (/already exists|409|Conflict/i.test(message)) {
      console.log(`Grant ${roleKey}: exists`);
      return;
    }
    throw error;
  }
}

/**
 * Record what this run just changed in the platform audit stream.
 *
 * Attribution rule: a credential must not vouch for itself. When the provisioner key already existed, the events
 * are posted with the provisioner's own token, so the actor is a real principal. On the very first run the
 * provisioner is being created by this same run — there is no prior identity to name — so the events are marked
 * `actorType: system` and the reason says `bootstrap`.
 *
 * Best effort by design: provisioning has already happened, and failing the script afterwards would not undo it.
 * A miss is not silent — credential reconciliation reports it as `unrecorded`.
 */
async function emitCredentialEvents(input: {
  orgId: string;
  projectId: string;
  provisionerWasPresent: boolean;
}): Promise<void> {
  const keyPath = process.env.PROVISIONER_KEY_PATH?.trim() ?? "zitadel_keys/provisioner-sa.json";
  const issuer = process.env.ZITADEL_ISSUER ?? "http://localhost:8080";
  const apiBase = process.env.API_BASE?.trim() ?? `http://localhost:${process.env.PORT ?? "3100"}`;
  const bootstrap = !input.provisionerWasPresent;

  try {
    const key = JSON.parse(readFileSync(join(ROOT, keyPath), "utf8")) as ServiceAccountKey;
    // One RFC 7523 implementation for the whole repo (D6): project-scoped, cached per key+project.
    const { accessToken } = await createServiceAccountToken({
      key,
      issuer,
      projectId: input.projectId,
    });

    for (const account of ACCOUNTS) {
      const userId = await ensureServiceAccount(adminPat(), input.orgId, account);
      for (const action of [
        "platform.credential.created",
        "platform.credential.granted",
      ] as const) {
        // The API requires the edge attestation headers on every request (it refuses traffic that did not come
        // through the worker). Same shape the eval worker sends: HMAC over `org:user:role`.
        const secret = process.env.WORKER_SERVER_SECRET?.trim() ?? "";
        const hmac = createHmac("sha256", secret)
          .update(`${input.orgId}:${key.userId}:service`)
          .digest("base64");
        const response = await fetch(`${apiBase}/api/platform/credentials/events`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-org-id": input.orgId,
            "x-user-id": key.userId,
            "x-role": "service",
            "x-auth-hmac": hmac,
            authorization: `Bearer ${accessToken}`,
          },
          body: JSON.stringify({
            action,
            accountId: userId,
            accountName: account.userName,
            role: account.roleKey,
            projectId: input.projectId,
            ...(bootstrap ? { actorType: "system", reason: "bootstrap" } : {}),
          }),
        });
        if (!response.ok) {
          console.warn(
            `credential audit: ${action} for ${account.userName} failed (${response.status}) — reconcile will report it`,
          );
        }
      }
    }
    console.log(
      `Credential audit: recorded as ${bootstrap ? "system (bootstrap)" : "provisioner"}.`,
    );
  } catch (error) {
    console.warn(
      `credential audit: could not record (${error instanceof Error ? error.message : String(error)}) — run reconciliation`,
    );
  }
}

async function main(): Promise<void> {
  const pat = adminPat();
  const orgId = await ensurePlatformOrg(pat);
  const projectId = await ensurePlatformProject(pat, orgId);
  await ensureRoles(pat, orgId, projectId);
  await ensurePlatformOidcApp(pat, orgId, projectId);

  const provisionerWasPresent = existsSync(
    join(ROOT, process.env.PROVISIONER_KEY_PATH?.trim() ?? "zitadel_keys/provisioner-sa.json"),
  );

  for (const account of ACCOUNTS) {
    const userId = await ensureServiceAccount(pat, orgId, account);
    await ensureKey(pat, orgId, userId, account);
    await ensureGrant(pat, orgId, userId, projectId, account.roleKey);
  }

  await ensureHumanOperator(pat, orgId, projectId);
  await ensurePlatformDirectoryRow(orgId);
  await ensurePlatformSettingsDocument(orgId);

  await emitCredentialEvents({ orgId, projectId, provisionerWasPresent });

  console.log("\nPlatform identities ready.");
  console.log(`  PLATFORM_ORG_ID=${orgId}`);
  console.log(`  ZITADEL_PLATFORM_PROJECT_ID=${projectId}`);
  for (const account of ACCOUNTS) {
    console.log(`  ${account.envKey}=${account.keyPath}`);
  }
  const slug = process.env.PLATFORM_SLUG?.trim() || "noname-platform";
  const email = process.env.PLATFORM_OPERATOR_EMAIL?.trim() || HUMAN_OPERATOR_DEFAULTS.userName;
  console.log("\nHuman platform operator (console: /admin/platform):");
  console.log(`  email:  ${email}`);
  console.log(`  host:   http://${slug}.localhost:5173/admin/platform`);
  console.log("  password: PLATFORM_OPERATOR_PASSWORD from the environment");
}

main()
  // The DB client used for the platform directory/settings rows keeps the event loop alive; a
  // one-shot bootstrap script must exit once the report is printed.
  .then(() => process.exit(0))
  .catch((error: Error) => {
    console.error(error.message);
    process.exit(1);
  });
