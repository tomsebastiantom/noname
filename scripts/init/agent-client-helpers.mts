/**
 * Pure helpers for `scripts/init/agent-client.mts` (D-048).
 *
 * The bootstrap script creates or reuses the confidential OIDC client that performs the agent
 * token exchange, writes its id/secret to the untracked `.env`, and enables the instance
 * impersonation policy. Everything here is free of filesystem, environment and network I/O so
 * the decisions — create vs reuse, secret rotation, env upsert, redaction and policy update —
 * are unit-tested without a live ZITADEL.
 *
 * Run the refreshed script with `pnpm init:agent` (append `-- --rotate` to force a new secret).
 */

export const AGENT_APP_NAME = "noname-agent";
export const AGENT_CLIENT_ID_ENV = "ZITADEL_AGENT_CLIENT_ID";
export const AGENT_CLIENT_SECRET_ENV = "ZITADEL_AGENT_CLIENT_SECRET";
/**
 * Inert callback on the dev client origin.
 *
 * ZITADEL marks an OIDC application non-compliant when it has no redirect URI
 * (`Application.OIDC.V1.NoRedirectUris`, `internal/domain/application_oidc.go`). The exchange
 * client has no authorization-code response type or grant, so no browser ever follows this URI;
 * it exists only so the application is a compliant OIDC client. Keeping the grant list to token
 * exchange on every update means this URI cannot start an interactive flow.
 */
export const AGENT_REDIRECT_URI = "http://localhost:5173/agent-client/callback";

/**
 * OIDC application configuration for the exchange client.
 *
 * - `WEB` + `BASIC`: ZITADEL exposes the token-exchange grant on OIDC web applications, and the
 *   grant guide requires a confidential client (client id + secret). API applications cannot
 *   store OAuth2/OIDC grant types (`zitadel/zitadel` discussion #9078).
 * - token exchange only: this client never runs an authorization-code flow, so no response type
 *   is configured; its single redirect URI is the inert compliance callback above.
 * - JWT access tokens with access + ID token role assertions: the edge verifies the exchanged JWT
 *   and reads the project roles claim from it.
 */
export const AGENT_OIDC_GRANT_TYPE_TOKEN_EXCHANGE = "OIDC_GRANT_TYPE_TOKEN_EXCHANGE" as const;
export const AGENT_OIDC_GRANT_TYPES = [AGENT_OIDC_GRANT_TYPE_TOKEN_EXCHANGE] as const;

export interface AgentAppOidcConfiguration {
  redirectUris: readonly string[];
  grantTypes: readonly ["OIDC_GRANT_TYPE_TOKEN_EXCHANGE"];
  applicationType: "OIDC_APPLICATION_TYPE_WEB";
  authMethodType: "OIDC_AUTH_METHOD_TYPE_BASIC";
  version: "OIDC_VERSION_1_0";
  developmentMode: boolean;
  accessTokenType: "OIDC_TOKEN_TYPE_JWT";
  accessTokenRoleAssertion: boolean;
  idTokenRoleAssertion: boolean;
}

/** A fresh configuration object so callers cannot mutate a shared literal. */
function desiredOidcConfiguration(): AgentAppOidcConfiguration {
  return {
    redirectUris: [AGENT_REDIRECT_URI],
    grantTypes: [AGENT_OIDC_GRANT_TYPE_TOKEN_EXCHANGE],
    applicationType: "OIDC_APPLICATION_TYPE_WEB",
    authMethodType: "OIDC_AUTH_METHOD_TYPE_BASIC",
    version: "OIDC_VERSION_1_0",
    developmentMode: false,
    accessTokenType: "OIDC_TOKEN_TYPE_JWT",
    accessTokenRoleAssertion: true,
    idTokenRoleAssertion: true,
  };
}

export interface AgentApplicationCreateBody {
  projectId: string;
  name: typeof AGENT_APP_NAME;
  oidcConfiguration: AgentAppOidcConfiguration;
}

export interface AgentApplicationUpdateBody {
  applicationId: string;
  projectId: string;
  name: typeof AGENT_APP_NAME;
  oidcConfiguration: AgentAppOidcConfiguration;
}

export function createAgentApplicationBody(projectId: string): AgentApplicationCreateBody {
  return {
    projectId,
    name: AGENT_APP_NAME,
    oidcConfiguration: desiredOidcConfiguration(),
  };
}

export function updateAgentApplicationBody(
  projectId: string,
  applicationId: string,
): AgentApplicationUpdateBody {
  return {
    applicationId,
    projectId,
    name: AGENT_APP_NAME,
    oidcConfiguration: desiredOidcConfiguration(),
  };
}

/** Shape returned by `POST /management/v1/projects/{projectId}/apps/_search`. */
export interface AgentApplicationSummary {
  id?: string;
  name?: string;
  oidcConfig?: { clientId?: string };
  oidcConfiguration?: { clientId?: string };
}

export interface ExistingAgentApplication {
  appId: string;
  clientId: string;
}

/** Read an existing application from either the v1 (`oidcConfig`) or v2 (`oidcConfiguration`) shape. */
export function existingAgentApplication(
  application: AgentApplicationSummary | undefined,
): ExistingAgentApplication | null {
  const appId = application?.id;
  const clientId = application?.oidcConfig?.clientId ?? application?.oidcConfiguration?.clientId;
  if (!appId || !clientId) return null;
  return { appId, clientId };
}

export interface CreatedAgentApplication {
  appId?: string;
  clientId?: string;
  clientSecret?: string;
  nonCompliant: boolean;
  complianceProblems: string[];
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function stringField(
  record: Record<string, unknown> | undefined,
  ...names: string[]
): string | undefined {
  for (const name of names) {
    const value = record?.[name];
    if (typeof value === "string" && value.length > 0) return value;
  }
  return undefined;
}

/**
 * Normalize the `CreateApplication` response.
 *
 * ZITADEL moved this service from `v2beta` (`appId`, `oidcConfig`) to `v2`
 * (`applicationId`, `oidcConfiguration`); the fields inside the OIDC configuration keep their
 * names. Accept both shapes so the script works before and after an IdP upgrade.
 */
export function readCreatedAgentApplication(body: unknown): CreatedAgentApplication {
  const record = asRecord(body);
  const configuration = asRecord(
    record?.oidcConfiguration ??
      record?.oidcConfig ??
      record?.oidc_configuration ??
      record?.oidc_config,
  );
  const problems = Array.isArray(configuration?.complianceProblems)
    ? configuration.complianceProblems.map((entry) => {
        const problem = asRecord(entry);
        return (
          stringField(problem, "key") ??
          stringField(problem, "localizedMessage", "localized_message", "message") ??
          "unknown compliance problem"
        );
      })
    : [];
  return {
    appId: stringField(record, "appId", "applicationId", "application_id"),
    clientId: stringField(configuration, "clientId", "client_id"),
    clientSecret: stringField(configuration, "clientSecret", "client_secret"),
    nonCompliant: configuration?.nonCompliant === true || configuration?.non_compliant === true,
    complianceProblems: problems,
  };
}

/** Normalize `GenerateClientSecret` from either camelCase protobuf JSON or snake_case JSON. */
export function readGeneratedClientSecret(body: unknown): string | undefined {
  return stringField(asRecord(body), "clientSecret", "client_secret");
}

export type AgentClientPlan =
  | { action: "create" }
  | { action: "reuse"; secret: "keep" | "generate" };

export interface PlanAgentClientInput {
  existing: ExistingAgentApplication | null;
  envClientId?: string;
  envClientSecret?: string;
  rotate?: boolean;
}

/**
 * Decide what the bootstrap has to do.
 *
 * ZITADEL only reveals a client secret in the `CreateApplication` or `GenerateClientSecret`
 * response (`CreateOIDCApplicationResponse.client_secret` — "it will not be possible to retrieve
 * it again"). A rerun therefore cannot fetch the current secret from the IdP:
 *
 * - app missing → create; the create response carries the first secret;
 * - app exists and `.env` already holds its client id *and* a non-empty secret → reuse the app,
 *   keep the env secret (no write, no rotation: the API reading `.env` keeps working);
 * - app exists but `.env` is missing the secret or names another client → reuse the app and
 *   generate a new secret; that is the repair path for D-048;
 * - `--rotate` forces the generation path on an otherwise healthy pair.
 *
 * We cannot validate an env secret without performing an exchange; the coordinator's agent mint
 * is that live check. Rotation is the repair if that mint answers `invalid_client`.
 */
export function planAgentClient(input: PlanAgentClientInput): AgentClientPlan {
  if (!input.existing) return { action: "create" };
  if (input.rotate === true) return { action: "reuse", secret: "generate" };
  const envClientId = input.envClientId?.trim() ?? "";
  const envClientSecret = input.envClientSecret?.trim() ?? "";
  if (envClientId === input.existing.clientId && envClientSecret.length > 0) {
    return { action: "reuse", secret: "keep" };
  }
  return { action: "reuse", secret: "generate" };
}

/** Replace every exact occurrence of a secret with `[REDACTED]`; empty secrets are ignored. */
export function redactSecrets(text: string, secrets: readonly (string | undefined)[]): string {
  let redacted = text;
  for (const secret of secrets) {
    if (!secret) continue;
    redacted = redacted.split(secret).join("[REDACTED]");
  }
  return redacted;
}

const ASSIGNMENT_PATTERN = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/;
const UNQUOTED_ENV_VALUE = /^[A-Za-z0-9._~:/@%+=,-]+$/;

/** Read an assignment's key from an env line, or `null` for comments/blank lines. */
function envAssignmentKey(line: string): string | null {
  return ASSIGNMENT_PATTERN.exec(line)?.[1] ?? null;
}

/**
 * Format one env value.
 *
 * Simple values stay unquoted (the existing `.env` style); a value carrying a comment marker,
 * whitespace, quotes, a backslash or a newline is double-quoted and escaped so dotenv reads back
 * exactly what was written. Secrets are never written unquoted if they contain `#`.
 */
export function formatEnvValue(value: string): string {
  if (value.length > 0 && UNQUOTED_ENV_VALUE.test(value)) return value;
  return `"${value
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n")}"`;
}

function unescapeQuotedValue(raw: string): string {
  let value = "";
  for (let index = 0; index < raw.length; index += 1) {
    const character = raw[index] ?? "";
    if (character !== "\\" || index + 1 >= raw.length) {
      value += character;
      continue;
    }
    index += 1;
    const escaped = raw[index] ?? "";
    if (escaped === "n") value += "\n";
    else if (escaped === "r") value += "\r";
    else if (escaped === '"') value += '"';
    else if (escaped === "\\") value += "\\";
    else value += `\\${escaped}`;
  }
  return value;
}

/** Read one value from dotenv-style content; the last assignment wins, as with dotenv. */
export function readEnvValue(content: string, key: string): string | undefined {
  let value: string | undefined;
  for (const line of content.split(/\r?\n/)) {
    if (envAssignmentKey(line) !== key) continue;
    const raw = line.slice(line.indexOf("=") + 1).trim();
    if (raw.startsWith('"') && raw.endsWith('"') && raw.length >= 2) {
      value = unescapeQuotedValue(raw.slice(1, -1));
    } else if (raw.startsWith("'") && raw.endsWith("'") && raw.length >= 2) {
      value = raw.slice(1, -1);
    } else {
      value = raw.replace(/#.*$/, "").trim();
    }
  }
  return value;
}

function validateEnvKey(key: string): void {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
    throw new Error(`Invalid environment variable name: ${key}`);
  }
}

/**
 * Upsert keys into dotenv content while preserving every other line.
 *
 * - Existing assignments of an updated key are replaced in place (all duplicates, so no stale
 *   line can win later).
 * - Missing keys are appended in update order.
 * - Comments, blank lines, unrelated keys and the file's line-ending style are kept.
 * - The result always ends with a newline.
 */
export function upsertEnvContent(content: string, updates: Record<string, string>): string {
  const entries = Object.entries(updates);
  for (const [key] of entries) validateEnvKey(key);

  const eol = content.includes("\r\n") ? "\r\n" : "\n";
  const lines = content.length > 0 ? content.split(/\r?\n/) : [];
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();

  const updateMap = new Map(entries.map(([key, value]) => [key, formatEnvValue(value)]));
  const present = new Set<string>();
  const nextLines: string[] = [];
  for (const line of lines) {
    const key = envAssignmentKey(line);
    if (key && updateMap.has(key)) {
      present.add(key);
      nextLines.push(`${key}=${updateMap.get(key)}`);
    } else {
      nextLines.push(line);
    }
  }
  for (const [key, formatted] of updateMap) {
    if (!present.has(key)) nextLines.push(`${key}=${formatted}`);
  }
  return `${nextLines.join(eol)}${eol}`;
}

/** Instance security policy, v1 admin shape (`GET /admin/v1/policies/security`). */
export interface SecurityPolicy {
  enableIframeEmbedding?: boolean;
  allowedOrigins?: string[];
  enableImpersonation?: boolean;
}

export interface SecurityPolicyUpdate {
  enableIframeEmbedding: boolean;
  allowedOrigins: string[];
  enableImpersonation: true;
}

/** Read the policy out of the v1 wrapper (`{policy: {...}}`); an absent policy is all defaults. */
export function extractSecurityPolicy(body: unknown): SecurityPolicy {
  const policy = asRecord(asRecord(body)?.policy);
  if (!policy) return {};
  return {
    enableIframeEmbedding:
      typeof policy.enableIframeEmbedding === "boolean" ? policy.enableIframeEmbedding : undefined,
    allowedOrigins: Array.isArray(policy.allowedOrigins)
      ? policy.allowedOrigins.filter((origin): origin is string => typeof origin === "string")
      : undefined,
    enableImpersonation:
      typeof policy.enableImpersonation === "boolean" ? policy.enableImpersonation : undefined,
  };
}

/**
 * Compute the PUT body, or `null` when impersonation is already enabled.
 *
 * The v1 `SetSecurityPolicy` request is a full replace: fields omitted from the body reset to
 * their defaults. Carry the current iframe setting and allowed origins forward so enabling
 * impersonation does not silently switch those off.
 */
export function buildSecurityPolicyUpdate(policy: SecurityPolicy): SecurityPolicyUpdate | null {
  if (policy.enableImpersonation === true) return null;
  return {
    enableIframeEmbedding: policy.enableIframeEmbedding ?? false,
    allowedOrigins: policy.allowedOrigins ?? [],
    enableImpersonation: true,
  };
}

/** ZITADEL answers "No changes" (code COMMAND-1m88i) when an idempotent update is already applied. */
export function isNoChangesError(body: unknown): boolean {
  const record = asRecord(body);
  const details = Array.isArray(record?.details) ? record.details : [];
  const texts = [
    record?.message,
    record?.code,
    ...details.flatMap((detail) => {
      const entry = asRecord(detail);
      return [entry?.message, entry?.id, entry?.code];
    }),
  ];
  return texts.some((text) => {
    if (typeof text !== "string") return false;
    const normalized = text.toLowerCase();
    return (
      normalized.includes("no changes") ||
      normalized.includes("nochanges") ||
      normalized.includes("command-1m88i")
    );
  });
}

/** The IdP operations the bootstrap needs; the CLI adapts them to HTTP, tests use a fake. */
export interface AgentClientApi {
  listApplications(): Promise<readonly AgentApplicationSummary[]>;
  createApplication(body: AgentApplicationCreateBody): Promise<CreatedAgentApplication>;
  updateApplication(body: AgentApplicationUpdateBody): Promise<void>;
  generateClientSecret(input: { appId: string; projectId: string }): Promise<string>;
}

export interface AgentClientInitInput {
  api: AgentClientApi;
  projectId: string;
  envContent: string;
  rotate?: boolean;
}

export interface AgentClientInitResult {
  envContent: string;
  clientId: string;
  clientSecret: string;
  appAction: "created" | "reused";
  secretAction: "created" | "kept" | "regenerated";
  logs: string[];
}

/**
 * Ensure the confidential exchange client exists and its id/secret are in the env content.
 *
 * The returned `envContent` is the only place the secret is written. `logs` never contain it.
 */
export async function ensureAgentClient(
  input: AgentClientInitInput,
): Promise<AgentClientInitResult> {
  const projectId = input.projectId.trim();
  if (!projectId) throw new Error("ZITADEL_PROJECT_ID is empty — run pnpm init:zitadel first");

  const applications = await input.api.listApplications();
  const named = applications.find((application) => application.name === AGENT_APP_NAME);
  const existing = existingAgentApplication(named);
  if (named && !existing) {
    throw new Error(
      `ZITADEL application "${AGENT_APP_NAME}" exists but has no OIDC client id — refusing to create a duplicate; inspect it in the console`,
    );
  }

  const envClientId = readEnvValue(input.envContent, AGENT_CLIENT_ID_ENV);
  const envClientSecret = readEnvValue(input.envContent, AGENT_CLIENT_SECRET_ENV);
  const plan = planAgentClient({
    existing,
    envClientId,
    envClientSecret,
    rotate: input.rotate,
  });

  const logs: string[] = [];
  let clientId: string;
  let clientSecret: string;
  let appAction: AgentClientInitResult["appAction"];
  let secretAction: AgentClientInitResult["secretAction"];

  if (plan.action === "create") {
    const created = await input.api.createApplication(createAgentApplicationBody(projectId));
    if (!created.appId || !created.clientId) {
      throw new Error("CreateApplication succeeded but returned no application/client id");
    }
    clientId = created.clientId;
    appAction = "created";
    clientSecret =
      created.clientSecret ??
      (await input.api.generateClientSecret({
        appId: created.appId,
        projectId,
      }));
    secretAction = "created";
    logs.push(`Created confidential OIDC app "${AGENT_APP_NAME}" (client ${clientId}).`);
    if (created.nonCompliant) {
      logs.push(
        `Warning: ZITADEL reports this application configuration non-compliant: ${
          created.complianceProblems.join("; ") || "no detail"
        }`,
      );
    }
  } else {
    if (!existing) throw new Error("reuse plan without an existing application");
    await input.api.updateApplication(updateAgentApplicationBody(projectId, existing.appId));
    clientId = existing.clientId;
    appAction = "reused";
    if (plan.secret === "keep" && envClientSecret?.trim()) {
      clientSecret = envClientSecret.trim();
      secretAction = "kept";
      logs.push(
        `Reused OIDC app "${AGENT_APP_NAME}" (client ${clientId}); kept the existing ${AGENT_CLIENT_SECRET_ENV} from .env.`,
      );
    } else {
      clientSecret = await input.api.generateClientSecret({
        appId: existing.appId,
        projectId,
      });
      secretAction = "regenerated";
      logs.push(
        `Reused OIDC app "${AGENT_APP_NAME}" (client ${clientId}); generated a new client secret.`,
      );
    }
  }

  const envContent = upsertEnvContent(input.envContent, {
    [AGENT_CLIENT_ID_ENV]: clientId,
    [AGENT_CLIENT_SECRET_ENV]: clientSecret,
  });
  return { envContent, clientId, clientSecret, appAction, secretAction, logs };
}

export interface SecurityPolicyApi {
  /** Return the raw v1 `GET /admin/v1/policies/security` body. */
  getSecurityPolicy(): Promise<unknown>;
  setSecurityPolicy(policy: SecurityPolicyUpdate): Promise<void>;
}

export interface SecurityPolicyResult {
  status: "enabled" | "already-enabled";
  logs: string[];
}

/**
 * Enable instance impersonation idempotently.
 *
 * GET decides whether a write is needed; after a write a second GET proves `enableImpersonation`
 * really took effect (ZITADEL answers "No changes" for a wrong field name, which must not pass
 * for success). The historical wrong-field failure is recorded in
 * `docs/2026-11-07/AGENT-IDENTITY-MIGRATION.md` §2a.
 */
export async function ensureImpersonationPolicy(
  api: SecurityPolicyApi,
): Promise<SecurityPolicyResult> {
  const current = extractSecurityPolicy(await api.getSecurityPolicy());
  const update = buildSecurityPolicyUpdate(current);
  if (!update) {
    return {
      status: "already-enabled",
      logs: ["Security policy: enableImpersonation already true — no change."],
    };
  }
  await api.setSecurityPolicy(update);
  const after = extractSecurityPolicy(await api.getSecurityPolicy());
  if (after.enableImpersonation !== true) {
    throw new Error(
      "Security policy update did not take effect: enableImpersonation is still not true",
    );
  }
  return { status: "enabled", logs: ["Security policy: enableImpersonation enabled."] };
}
