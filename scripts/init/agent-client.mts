/**
 * Idempotent ZITADEL bootstrap for the confidential agent token-exchange client (D-048).
 *
 * Creates or reuses the `noname-agent` OIDC application on `ZITADEL_PROJECT_ID` with:
 *   - basic client-secret authentication,
 *   - the token-exchange grant only,
 *   - JWT access tokens, access + ID role assertions;
 * obtains the client secret (create response, or `GenerateClientSecret` for a reuse that has no
 * usable secret in `.env`), writes `ZITADEL_AGENT_CLIENT_ID` / `ZITADEL_AGENT_CLIENT_SECRET` to
 * the untracked `.env` while preserving every other key, and enables the instance
 * `enableImpersonation` security policy.
 *
 * The client secret is written only to `.env`; it is never printed. Re-running reuses the app and
 * keeps the existing secret when `.env` already names its client id. `--rotate` forces a new
 * secret, and a missing/mismatched `.env` id automatically takes that path.
 *
 * Run (coordinator, after review/merge; needs ZITADEL_ADMIN_PAT, ZITADEL_ISSUER and
 * ZITADEL_PROJECT_ID in `.env`, or ZITADEL_ADMIN_PAT + the local login PAT):
 *
 *   pnpm init:agent
 *   pnpm init:agent -- --rotate
 *
 * `ENV_FILE` overrides the target `.env` (absolute path recommended). Never pass the secret on
 * the command line.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { config as loadDotenv } from "dotenv";
import {
  AGENT_APP_NAME,
  AGENT_CLIENT_ID_ENV,
  AGENT_CLIENT_SECRET_ENV,
  type AgentApplicationCreateBody,
  type AgentApplicationSummary,
  type AgentApplicationUpdateBody,
  type AgentClientApi,
  type CreatedAgentApplication,
  ensureAgentClient,
  ensureImpersonationPolicy,
  existingAgentApplication,
  isNoChangesError,
  readCreatedAgentApplication,
  readGeneratedClientSecret,
  redactSecrets,
  type SecurityPolicyApi,
  type SecurityPolicyUpdate,
} from "./agent-client-helpers.mts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const ENV_FILE = resolve(process.env.ENV_FILE ?? join(ROOT, ".env"));
loadDotenv({ path: ENV_FILE, quiet: true });

const ISSUER = (process.env.ZITADEL_ISSUER ?? "http://localhost:8080").replace(/\/+$/, "");
const LOCAL_PAT_PATH = join(ROOT, "zitadel_keys", "login-client.pat");
const APP_PAGE_SIZE = 100;

/** Values that must never appear in output, filled as soon as they are known. */
const redactionSecrets: (string | undefined)[] = [];

function adminPat(): string {
  const pat =
    process.env.ZITADEL_ADMIN_PAT?.trim() ||
    (existsSync(LOCAL_PAT_PATH) ? readFileSync(LOCAL_PAT_PATH, "utf8").trim() : "");
  if (!pat) {
    throw new Error(
      "ZITADEL_ADMIN_PAT is required in .env (or run pnpm init:zitadel to create zitadel_keys/login-client.pat)",
    );
  }
  return pat;
}

interface ApiRequestOptions {
  /** ZITADEL answers "No changes" for an idempotent UpdateApplication; that is success. */
  allowNoChanges?: boolean;
}

/**
 * One authenticated ZITADEL request. Errors carry only the HTTP status and ZITADEL's message/code;
 * the request body (which may hold a secret) is never echoed.
 */
async function api<T>(
  pat: string,
  method: string,
  path: string,
  body: unknown,
  options: ApiRequestOptions = {},
): Promise<T> {
  const response = await fetch(`${ISSUER}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${pat}`,
      "Content-Type": "application/json",
      "Connect-Protocol-Version": "1",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let parsed: unknown = {};
  if (text) {
    try {
      parsed = JSON.parse(text) as unknown;
    } catch {
      parsed = { message: text };
    }
  }
  if (!response.ok && !(options.allowNoChanges === true && isNoChangesError(parsed))) {
    const error = parsed as { code?: string; message?: string };
    const detail = [error.code, error.message].filter(Boolean).join(": ") || "no error body";
    throw new Error(`${method} ${path} answered ${response.status} (${detail})`);
  }
  return parsed as T;
}

async function listApplications(
  pat: string,
  projectId: string,
): Promise<AgentApplicationSummary[]> {
  const applications: AgentApplicationSummary[] = [];
  for (let offset = 0; ; offset += APP_PAGE_SIZE) {
    const page = await api<{ result?: AgentApplicationSummary[] }>(
      pat,
      "POST",
      `/management/v1/projects/${projectId}/apps/_search`,
      { queries: [], limit: APP_PAGE_SIZE, offset },
    );
    const result = page.result ?? [];
    applications.push(...result);
    if (result.length < APP_PAGE_SIZE) return applications;
  }
}

function createApi(pat: string, projectId: string): AgentClientApi {
  return {
    listApplications: () => listApplications(pat, projectId),

    async createApplication(body: AgentApplicationCreateBody): Promise<CreatedAgentApplication> {
      const response = await api<unknown>(
        pat,
        "POST",
        "/zitadel.application.v2.ApplicationService/CreateApplication",
        body,
      );
      const created = readCreatedAgentApplication(response);
      let appId = created.appId;
      let clientId = created.clientId;
      if (!appId || !clientId) {
        // v2beta returned `appId`/`oidcConfig`, v2 returns `applicationId`/`oidcConfiguration`; if
        // the response names fewer ids than we need, the search is the fallback source of truth.
        const applications = await listApplications(pat, projectId);
        const found = applications.find(
          (application) =>
            (appId !== undefined && application.id === appId) ||
            application.name === AGENT_APP_NAME,
        );
        const existing = existingAgentApplication(found);
        appId ??= existing?.appId;
        clientId ??= existing?.clientId;
      }
      if (!appId || !clientId) {
        throw new Error("CreateApplication succeeded but returned no usable application/client id");
      }
      return { ...created, appId, clientId };
    },

    async updateApplication(body: AgentApplicationUpdateBody): Promise<void> {
      await api(pat, "POST", "/zitadel.application.v2.ApplicationService/UpdateApplication", body, {
        allowNoChanges: true,
      });
    },

    async generateClientSecret(input: { appId: string; projectId: string }): Promise<string> {
      const response = await api<unknown>(
        pat,
        "POST",
        "/zitadel.application.v2.ApplicationService/GenerateClientSecret",
        { applicationId: input.appId, projectId: input.projectId },
      );
      const secret = readGeneratedClientSecret(response);
      if (!secret) throw new Error("GenerateClientSecret returned no client secret");
      return secret;
    },
  };
}

function createPolicyApi(pat: string): SecurityPolicyApi {
  return {
    getSecurityPolicy: () => api<unknown>(pat, "GET", "/admin/v1/policies/security", undefined),
    async setSecurityPolicy(policy: SecurityPolicyUpdate): Promise<void> {
      // Deliberately does not accept "No changes": GET just told us impersonation is off, so a
      // no-op PUT means the field was ignored, not that the desired state already holds.
      await api(pat, "PUT", "/admin/v1/policies/security", policy);
    },
  };
}

async function main(): Promise<void> {
  const rotate = process.argv.slice(2).includes("--rotate");
  console.log(`Initializing ZITADEL agent exchange client via ${ISSUER} ...`);

  const pat = adminPat();
  redactionSecrets.push(pat);
  const projectId = process.env.ZITADEL_PROJECT_ID?.trim();
  if (!projectId) throw new Error("ZITADEL_PROJECT_ID is empty — run pnpm init:zitadel first");

  const envContent = existsSync(ENV_FILE) ? readFileSync(ENV_FILE, "utf8") : "";
  const client = await ensureAgentClient({
    api: createApi(pat, projectId),
    projectId,
    envContent,
    rotate,
  });
  redactionSecrets.push(client.clientSecret);
  for (const line of client.logs) console.log(redactSecrets(line, redactionSecrets));

  writeFileSync(ENV_FILE, client.envContent, { mode: 0o600 });
  console.log(
    `Updated ${ENV_FILE}: ${AGENT_CLIENT_ID_ENV} (client ${client.clientId}) and ${AGENT_CLIENT_SECRET_ENV} (secret not shown; other keys preserved).`,
  );

  const policy = await ensureImpersonationPolicy(createPolicyApi(pat));
  for (const line of policy.logs) console.log(redactSecrets(line, redactionSecrets));

  console.log("ZITADEL agent client bootstrap complete. Restart the API, then retry agent mint.");
}

main().catch((error: unknown) => {
  // Errors are redacted against the PAT/client secret before printing: an IdP error body or a
  // filesystem message must not turn into a credential leak in terminal logs.
  const message = error instanceof Error ? error.message : String(error);
  console.error(redactSecrets(message, redactionSecrets));
  process.exit(1);
});
