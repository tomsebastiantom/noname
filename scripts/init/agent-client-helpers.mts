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
 * Callback on the dev client origin.
 *
 * ZITADEL marks an OIDC application non-compliant when it has no redirect URI
 * (`Application.OIDC.V1.NoRedirectUris`, `internal/domain/application_oidc.go`), and ZITADEL
 * v4.23.2 requires the authorization-code response type and grant alongside token exchange (see
 * below). No product flow targets this URI; it is the unused but valid callback for that grant.
 */
export const AGENT_REDIRECT_URI = "http://localhost:5173/agent-client/callback";

/**
 * OIDC application configuration for the exchange client.
 *
 * - `WEB` + `BASIC`: ZITADEL exposes the token-exchange grant on OIDC web applications, and the
 *   grant guide requires a confidential client (client id + secret). API applications cannot
 *   store OAuth2/OIDC grant types (`zitadel/zitadel` discussion #9078).
 * - authorization code + token exchange: ZITADEL v4.23.2 maps an empty response-type list to
 *   `OIDC_RESPONSE_TYPE_CODE` in `internal/api/grpc/application/v2/convert/oidc_app.go`
 *   (`oidcResponseTypesToDomain`), and `CreateOIDCApplication`/`UpdateOIDCApplication` then reject
 *   the request unless the authorization-code grant is also present (`PROJECT-1n8df`). Sending the
 *   response type and both grants explicitly is the shape that IdP accepts; the client still
 *   authenticates the exchange with its client secret at the token endpoint.
 * - JWT access tokens with access + ID token role assertions: the edge verifies the exchanged JWT
 *   and reads the project roles claim from it.
 */
export const AGENT_OIDC_RESPONSE_TYPE_CODE = "OIDC_RESPONSE_TYPE_CODE" as const;
export const AGENT_OIDC_GRANT_TYPE_AUTHORIZATION_CODE =
  "OIDC_GRANT_TYPE_AUTHORIZATION_CODE" as const;
export const AGENT_OIDC_GRANT_TYPE_TOKEN_EXCHANGE = "OIDC_GRANT_TYPE_TOKEN_EXCHANGE" as const;
export const AGENT_OIDC_GRANT_TYPES = [
  AGENT_OIDC_GRANT_TYPE_AUTHORIZATION_CODE,
  AGENT_OIDC_GRANT_TYPE_TOKEN_EXCHANGE,
] as const;

export interface AgentAppOidcConfiguration {
  redirectUris: readonly string[];
  responseTypes: readonly ["OIDC_RESPONSE_TYPE_CODE"];
  grantTypes: readonly ["OIDC_GRANT_TYPE_AUTHORIZATION_CODE", "OIDC_GRANT_TYPE_TOKEN_EXCHANGE"];
  applicationType: "OIDC_APP_TYPE_WEB";
  authMethodType: "OIDC_AUTH_METHOD_TYPE_BASIC";
  version: "OIDC_VERSION_1_0";
  developmentMode: boolean;
  accessTokenType: "OIDC_TOKEN_TYPE_JWT";
  accessTokenRoleAssertion: boolean;
  idTokenRoleAssertion: boolean;
  postLogoutRedirectUris: readonly string[];
  additionalOrigins: readonly string[];
}

/** A fresh configuration object so callers cannot mutate a shared literal. */
function desiredOidcConfiguration(): AgentAppOidcConfiguration {
  return {
    redirectUris: [AGENT_REDIRECT_URI],
    responseTypes: [AGENT_OIDC_RESPONSE_TYPE_CODE],
    grantTypes: [AGENT_OIDC_GRANT_TYPE_AUTHORIZATION_CODE, AGENT_OIDC_GRANT_TYPE_TOKEN_EXCHANGE],
    applicationType: "OIDC_APP_TYPE_WEB",
    authMethodType: "OIDC_AUTH_METHOD_TYPE_BASIC",
    version: "OIDC_VERSION_1_0",
    developmentMode: false,
    accessTokenType: "OIDC_TOKEN_TYPE_JWT",
    accessTokenRoleAssertion: true,
    idTokenRoleAssertion: true,
    postLogoutRedirectUris: [],
    additionalOrigins: [],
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

export interface AgentApplicationConfiguration {
  applicationType?: string;
  authMethodType?: string;
  grantTypes?: string[];
  accessTokenType?: string;
  accessTokenRoleAssertion?: boolean;
  idTokenRoleAssertion?: boolean;
  developmentMode?: boolean;
  redirectUris?: string[];
  responseTypes?: string[];
  postLogoutRedirectUris?: string[];
  additionalOrigins?: string[];
}

function booleanField(
  record: Record<string, unknown> | undefined,
  ...names: string[]
): boolean | undefined {
  for (const name of names) {
    const value = record?.[name];
    if (typeof value === "boolean") return value;
  }
  return undefined;
}

function stringArrayField(
  record: Record<string, unknown> | undefined,
  ...names: string[]
): string[] | undefined {
  for (const name of names) {
    const value = record?.[name];
    if (Array.isArray(value)) {
      return value.filter((entry): entry is string => typeof entry === "string");
    }
  }
  return undefined;
}

function readOidcConfiguration(body: unknown): Record<string, unknown> | undefined {
  const root = asRecord(body);
  const holder = asRecord(root?.application) ?? asRecord(root?.app) ?? root;
  return asRecord(
    holder?.oidcConfiguration ??
      holder?.oidcConfig ??
      holder?.oidc_configuration ??
      holder?.oidc_config,
  );
}

/**
 * Read the `GetApplication` response back into the fields this bootstrap owns.
 *
 * Returns `null` when the response contains no OIDC configuration (wrong app type or wrong
 * response shape) — the caller must not treat that as success.
 */
export function readAgentApplicationConfiguration(
  body: unknown,
): AgentApplicationConfiguration | null {
  const configuration = readOidcConfiguration(body);
  if (!configuration) return null;
  return {
    applicationType: stringField(configuration, "applicationType", "application_type"),
    authMethodType: stringField(configuration, "authMethodType", "auth_method_type"),
    grantTypes: stringArrayField(configuration, "grantTypes", "grant_types"),
    accessTokenType: stringField(configuration, "accessTokenType", "access_token_type"),
    accessTokenRoleAssertion: booleanField(
      configuration,
      "accessTokenRoleAssertion",
      "access_token_role_assertion",
    ),
    idTokenRoleAssertion: booleanField(
      configuration,
      "idTokenRoleAssertion",
      "id_token_role_assertion",
    ),
    developmentMode: booleanField(configuration, "developmentMode", "development_mode"),
    redirectUris: stringArrayField(configuration, "redirectUris", "redirect_uris"),
    responseTypes: stringArrayField(configuration, "responseTypes", "response_types"),
    postLogoutRedirectUris: stringArrayField(
      configuration,
      "postLogoutRedirectUris",
      "post_logout_redirect_uris",
    ),
    additionalOrigins: stringArrayField(configuration, "additionalOrigins", "additional_origins"),
  };
}

function sameStringSet(left: readonly string[], right: readonly string[]): boolean {
  const leftSorted = [...left].sort();
  const rightSorted = [...right].sort();
  return (
    leftSorted.length === rightSorted.length &&
    leftSorted.every((value, index) => value === rightSorted[index])
  );
}

function displayValue(value: unknown): string {
  return value === undefined ? "(missing)" : JSON.stringify(value);
}

/**
 * Return the differences between the application ZITADEL reports and the configuration this
 * bootstrap sends. Empty means the readback matches.
 *
 * `applicationType` (`OIDC_APP_TYPE_WEB = 0`) and `authMethodType`
 * (`OIDC_AUTH_METHOD_TYPE_BASIC = 0`) are protobuf zero values, so protojson may omit them;
 * missing is therefore read as the zero value. Every other desired value is non-default and must
 * be present. A wrong enum string is a mismatch, not a silent default.
 */
export function agentApplicationConfigMismatches(body: unknown): string[] {
  const actual = readAgentApplicationConfiguration(body);
  if (!actual) return ["OIDC configuration missing from GetApplication response"];

  const desired = desiredOidcConfiguration();
  const mismatches: string[] = [];
  const actualApplicationType = actual.applicationType ?? "OIDC_APP_TYPE_WEB";
  if (actualApplicationType !== desired.applicationType) {
    mismatches.push(
      `applicationType expected ${desired.applicationType}, got ${displayValue(actualApplicationType)}`,
    );
  }
  const actualAuthMethodType = actual.authMethodType ?? "OIDC_AUTH_METHOD_TYPE_BASIC";
  if (actualAuthMethodType !== desired.authMethodType) {
    mismatches.push(
      `authMethodType expected ${desired.authMethodType}, got ${displayValue(actualAuthMethodType)}`,
    );
  }
  if (!sameStringSet(actual.grantTypes ?? [], desired.grantTypes)) {
    mismatches.push(
      `grantTypes expected ${displayValue(desired.grantTypes)}, got ${displayValue(actual.grantTypes ?? [])}`,
    );
  }
  const actualAccessTokenType = actual.accessTokenType ?? "OIDC_TOKEN_TYPE_BEARER";
  if (actualAccessTokenType !== desired.accessTokenType) {
    mismatches.push(
      `accessTokenType expected ${desired.accessTokenType}, got ${displayValue(actualAccessTokenType)}`,
    );
  }
  if ((actual.accessTokenRoleAssertion ?? false) !== desired.accessTokenRoleAssertion) {
    mismatches.push(
      `accessTokenRoleAssertion expected ${desired.accessTokenRoleAssertion}, got ${displayValue(actual.accessTokenRoleAssertion)}`,
    );
  }
  if ((actual.idTokenRoleAssertion ?? false) !== desired.idTokenRoleAssertion) {
    mismatches.push(
      `idTokenRoleAssertion expected ${desired.idTokenRoleAssertion}, got ${displayValue(actual.idTokenRoleAssertion)}`,
    );
  }
  if ((actual.developmentMode ?? false) !== desired.developmentMode) {
    mismatches.push(
      `developmentMode expected ${desired.developmentMode}, got ${displayValue(actual.developmentMode)}`,
    );
  }
  if (!sameStringSet(actual.redirectUris ?? [], desired.redirectUris)) {
    mismatches.push(
      `redirectUris expected ${displayValue(desired.redirectUris)}, got ${displayValue(actual.redirectUris ?? [])}`,
    );
  }
  if (!sameStringSet(actual.responseTypes ?? [], desired.responseTypes)) {
    mismatches.push(
      `responseTypes expected ${displayValue(desired.responseTypes)}, got ${displayValue(actual.responseTypes ?? [])}`,
    );
  }
  if (!sameStringSet(actual.postLogoutRedirectUris ?? [], desired.postLogoutRedirectUris)) {
    mismatches.push(
      `postLogoutRedirectUris expected ${displayValue(desired.postLogoutRedirectUris)}, got ${displayValue(actual.postLogoutRedirectUris ?? [])}`,
    );
  }
  if (!sameStringSet(actual.additionalOrigins ?? [], desired.additionalOrigins)) {
    mismatches.push(
      `additionalOrigins expected ${displayValue(desired.additionalOrigins)}, got ${displayValue(actual.additionalOrigins ?? [])}`,
    );
  }
  return mismatches;
}

/** Read `application.state` from a `GetApplication` response (`APPLICATION_STATE_*`). */
export function readAgentApplicationState(body: unknown): string | undefined {
  const root = asRecord(body);
  const holder = asRecord(root?.application) ?? asRecord(root?.app) ?? root;
  return stringField(holder, "state", "applicationState", "application_state");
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

const ASSIGNMENT_PATTERN = /^(\s*(?:export\s+)?)([A-Za-z_][A-Za-z0-9_]*)\s*=/;
const UNQUOTED_ENV_VALUE = /^[A-Za-z0-9._~:/@%+=,-]+$/;

interface EnvAssignment {
  /** Leading whitespace plus an optional `export ` prefix, preserved on updates. */
  prefix: string;
  key: string;
  /** Index in the line where the value starts. */
  valueStart: number;
}

/** Parse an env assignment; `null` for comments, blank lines and other non-assignments. */
function envAssignment(line: string): EnvAssignment | null {
  const match = ASSIGNMENT_PATTERN.exec(line);
  if (!match) return null;
  return {
    prefix: match[1] ?? "",
    key: match[2] ?? "",
    valueStart: match[0].length,
  };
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

/**
 * Parse the value part of a dotenv line.
 *
 * Quoted values end at their closing quote, so a trailing inline comment (`"cid" # keep`) is not
 * part of the value. Unquoted values end at `#`.
 */
interface ParsedEnvValue {
  value: string;
  /** Whitespace plus an inline comment after the value, preserved when the line is updated. */
  suffix: string;
}

function parseEnvValueWithSuffix(raw: string): ParsedEnvValue {
  const trimmed = raw.trimStart();
  if (trimmed.startsWith('"')) {
    let value = "";
    for (let index = 1; index < trimmed.length; index += 1) {
      const character = trimmed[index] ?? "";
      if (character === '"') return { value, suffix: trimmed.slice(index + 1) };
      if (character !== "\\" || index + 1 >= trimmed.length) {
        value += character;
        continue;
      }
      index += 1;
      const escaped = trimmed[index] ?? "";
      if (escaped === "n") value += "\n";
      else if (escaped === "r") value += "\r";
      else if (escaped === '"') value += '"';
      else if (escaped === "\\") value += "\\";
      else value += `\\${escaped}`;
    }
    return { value: trimmed.replace(/#.*$/, "").trim(), suffix: "" };
  }
  if (trimmed.startsWith("'")) {
    const end = trimmed.indexOf("'", 1);
    return end === -1
      ? { value: trimmed.replace(/#.*$/, "").trim(), suffix: "" }
      : { value: trimmed.slice(1, end), suffix: trimmed.slice(end + 1) };
  }
  const hashIndex = trimmed.indexOf("#");
  const contentEnd = hashIndex === -1 ? trimmed.length : hashIndex;
  const valueText = trimmed.slice(0, contentEnd);
  const value = valueText.trim();
  const trailingStart = contentEnd - (valueText.length - valueText.trimEnd().length);
  return { value, suffix: trimmed.slice(trailingStart) };
}

/** Read one value from dotenv-style content; the last assignment wins, as with dotenv. */
export function readEnvValue(content: string, key: string): string | undefined {
  let value: string | undefined;
  for (const line of content.split(/\r?\n/)) {
    const assignment = envAssignment(line);
    if (!assignment || assignment.key !== key) continue;
    value = parseEnvValueWithSuffix(line.slice(assignment.valueStart)).value;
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
 * - Comments, blank lines, unrelated keys, leading whitespace, an `export ` prefix and each
 *   line's own ending (CRLF, LF or CR) are kept; a final newline is added only when appending.
 */
export function upsertEnvContent(content: string, updates: Record<string, string>): string {
  const entries = Object.entries(updates);
  for (const [key] of entries) validateEnvKey(key);

  const eol = content.includes("\r\n")
    ? "\r\n"
    : content.includes("\n")
      ? "\n"
      : content.includes("\r")
        ? "\r"
        : "\n";
  interface EnvLine {
    text: string;
    ending: string;
  }
  const lines: EnvLine[] = [];
  let rest = content;
  while (rest.length > 0) {
    const match = /^([^\r\n]*)(\r\n|\n|\r|$)/.exec(rest);
    if (!match || match[0].length === 0) break;
    lines.push({ text: match[1] ?? "", ending: match[2] ?? "" });
    rest = rest.slice(match[0].length);
  }

  const updateMap = new Map(entries.map(([key, value]) => [key, formatEnvValue(value)]));
  const present = new Set<string>();
  for (const line of lines) {
    const assignment = envAssignment(line.text);
    if (!assignment || !updateMap.has(assignment.key)) continue;
    present.add(assignment.key);
    const { suffix } = parseEnvValueWithSuffix(line.text.slice(assignment.valueStart));
    line.text = `${assignment.prefix}${assignment.key}=${updateMap.get(assignment.key)}${suffix}`;
  }
  const missing = entries.filter(([key]) => !present.has(key));
  if (missing.length > 0) {
    const last = lines[lines.length - 1];
    if (last && last.ending === "") last.ending = eol;
    for (const [key] of missing) {
      lines.push({ text: `${key}=${updateMap.get(key)}`, ending: eol });
    }
  }
  return lines.map((line) => `${line.text}${line.ending}`).join("");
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
  /**
   * `true` when the update was applied (or answered "No changes"); `false` when the IdP answered
   * 404 for a stale/absent application id, so the caller can re-resolve by name.
   */
  updateApplication(body: AgentApplicationUpdateBody): Promise<boolean>;
  /**
   * Raw `GetApplication` response; `agentApplicationConfigMismatches` reads it back. `null` means
   * the IdP answered 404 (the id is absent/stale) and the bootstrap must re-resolve by name.
   */
  getApplication(applicationId: string): Promise<unknown | null>;
  reactivateApplication(input: { appId: string; projectId: string }): Promise<void>;
  generateClientSecret(input: { appId: string; projectId: string }): Promise<string>;
}

export interface AgentClientInitInput {
  api: AgentClientApi;
  projectId: string;
  envContent: string;
  rotate?: boolean;
  /**
   * Called as soon as a client secret is known (from the create response, from `.env`, or from
   * `GenerateClientSecret`) and before any later operation can throw. Redaction registers it
   * here so a failure after generation cannot print it.
   */
  onClientSecret?: (secret: string) => void;
  /** How many times a missing GetApplication is retried before treating the id as absent. */
  readbackAttempts?: number;
  /** Base backoff between GetApplication retries; doubles per attempt. */
  readbackDelayMs?: number;
  /** Injected for tests; production waits with setTimeout. */
  sleep?: (ms: number) => Promise<void>;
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
  const logs: string[] = [];
  const missingApplicationIds = new Set<string>();
  const maxAttempts = 3;
  const readbackAttempts = Math.max(1, Math.floor(input.readbackAttempts ?? 3));
  const readbackDelayMs = Math.max(0, input.readbackDelayMs ?? 250);
  const sleep =
    input.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const backoff = (attempt: number) => readbackDelayMs * 2 ** Math.max(0, attempt - 1);
  const readApplication = async (applicationId: string): Promise<unknown | null> => {
    for (let readAttempt = 1; readAttempt <= readbackAttempts; readAttempt += 1) {
      const readback = await input.api.getApplication(applicationId);
      if (readback !== null) return readback;
      if (readAttempt < readbackAttempts) await sleep(backoff(readAttempt));
    }
    return null;
  };

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const applications = (await input.api.listApplications()).filter(
      (application) => !application.id || !missingApplicationIds.has(application.id),
    );
    const envClientId = readEnvValue(input.envContent, AGENT_CLIENT_ID_ENV);
    const envClientSecret = readEnvValue(input.envContent, AGENT_CLIENT_SECRET_ENV);

    const namedApplications = applications.filter(
      (application) => application.name === AGENT_APP_NAME,
    );
    let named = namedApplications[0];
    if (namedApplications.length > 1) {
      const configuredId = envClientId?.trim() ?? "";
      const matching = namedApplications.filter(
        (application) => existingAgentApplication(application)?.clientId === configuredId,
      );
      if (!configuredId || matching.length !== 1) {
        throw new Error(
          `ZITADEL has ${namedApplications.length} applications named "${AGENT_APP_NAME}" and ${
            configuredId ? matching.length : 0
          } match ${AGENT_CLIENT_ID_ENV}; refusing to choose — delete/rename the extras or set ${AGENT_CLIENT_ID_ENV} to the intended client id`,
        );
      }
      named = matching[0];
    }
    const existing = existingAgentApplication(named);
    if (named && !existing) {
      throw new Error(
        `ZITADEL application "${AGENT_APP_NAME}" exists but has no OIDC client id — refusing to create a duplicate; inspect it in the console`,
      );
    }

    const plan = planAgentClient({
      existing,
      envClientId,
      envClientSecret,
      rotate: input.rotate,
    });

    /**
     * Read the application back. `null` is a 404: the id is stale/absent, so the outer loop
     * excludes it and re-resolves `noname-agent` by name (create or reuse) instead of aborting.
     */
    const verifyApplication = async (applicationId: string): Promise<boolean> => {
      let readback = await readApplication(applicationId);
      if (readback === null) return false;
      let state = readAgentApplicationState(readback);
      if (state === "APPLICATION_STATE_INACTIVE") {
        await input.api.reactivateApplication({ appId: applicationId, projectId });
        readback = await readApplication(applicationId);
        if (readback === null) return false;
        state = readAgentApplicationState(readback);
        logs.push(`Reactivated OIDC app "${AGENT_APP_NAME}" (${applicationId}).`);
      }
      const mismatches = agentApplicationConfigMismatches(readback);
      if (mismatches.length > 0) {
        throw new Error(
          `ZITADEL application "${AGENT_APP_NAME}" readback does not match the desired configuration: ${mismatches.join("; ")}`,
        );
      }
      if (state !== "APPLICATION_STATE_ACTIVE") {
        throw new Error(
          `ZITADEL application "${AGENT_APP_NAME}" is not active (state ${state ?? "(missing)"}); reactivate it in the console or delete it before retrying`,
        );
      }
      return true;
    };

    let clientId: string;
    let clientSecret: string;
    let appAction: AgentClientInitResult["appAction"];
    let secretAction: AgentClientInitResult["secretAction"];
    let targetApplicationId: string;

    if (plan.action === "create") {
      const created = await input.api.createApplication(createAgentApplicationBody(projectId));
      if (!created.appId || !created.clientId) {
        throw new Error("CreateApplication succeeded but returned no application/client id");
      }
      clientId = created.clientId;
      appAction = "created";
      targetApplicationId = created.appId;
      const returnedSecret = created.clientSecret;
      if (returnedSecret) input.onClientSecret?.(returnedSecret);
      if (!(await verifyApplication(created.appId))) {
        logs.push(
          `GetApplication still answered 404 for created application ${created.appId} after ${readbackAttempts} readback attempts — checking the project list before creating anything else.`,
        );
        let recovered: ExistingAgentApplication | null = null;
        for (let lookupAttempt = 1; lookupAttempt <= readbackAttempts; lookupAttempt += 1) {
          const listed = (await input.api.listApplications()).filter(
            (application) => !application.id || !missingApplicationIds.has(application.id),
          );
          const match = listed.find((application) => {
            if (application.name !== AGENT_APP_NAME) return false;
            const candidate = existingAgentApplication(application);
            return application.id === created.appId || candidate?.clientId === created.clientId;
          });
          recovered = existingAgentApplication(match);
          if (recovered) break;
          if (lookupAttempt < readbackAttempts) await sleep(backoff(lookupAttempt));
        }
        if (!recovered) {
          throw new Error(
            `CreateApplication issued "${AGENT_APP_NAME}" (${created.appId}), but GetApplication still answered 404 and the project list (${readbackAttempts} attempts) does not show it; refusing to create a duplicate — inspect ZITADEL before retrying`,
          );
        }
        if (recovered.clientId !== created.clientId) {
          throw new Error(
            `CreateApplication issued "${AGENT_APP_NAME}" (${created.appId}) with client id ${created.clientId}, but the listed application ${recovered.appId} has client id ${recovered.clientId}; refusing to adopt a different app — inspect ZITADEL`,
          );
        }
        if (!(await verifyApplication(recovered.appId))) {
          throw new Error(
            `CreateApplication issued "${AGENT_APP_NAME}" (${created.appId}) and the list now shows ${recovered.appId}, but GetApplication still answered 404; refusing to create a duplicate — inspect ZITADEL before retrying`,
          );
        }
        targetApplicationId = recovered.appId;
        logs.push(
          `Recovered the created OIDC app "${AGENT_APP_NAME}" (${recovered.appId}) from the project list after the readback lag.`,
        );
      }
      if (returnedSecret) {
        clientSecret = returnedSecret;
      } else {
        clientSecret = await input.api.generateClientSecret({
          appId: targetApplicationId,
          projectId,
        });
        input.onClientSecret?.(clientSecret);
      }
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
      targetApplicationId = existing.appId;
      const updated = await input.api.updateApplication(
        updateAgentApplicationBody(projectId, existing.appId),
      );
      if (!updated) {
        missingApplicationIds.add(existing.appId);
        logs.push(
          `UpdateApplication answered 404 for application ${existing.appId} — treating it as missing and re-resolving "${AGENT_APP_NAME}" by name.`,
        );
        continue;
      }
      if (!(await verifyApplication(existing.appId))) {
        missingApplicationIds.add(existing.appId);
        logs.push(
          `GetApplication answered 404 for application ${existing.appId} — treating it as missing and re-resolving "${AGENT_APP_NAME}" by name.`,
        );
        continue;
      }
      clientId = existing.clientId;
      appAction = "reused";
      if (plan.secret === "keep" && envClientSecret?.trim()) {
        clientSecret = envClientSecret.trim();
        input.onClientSecret?.(clientSecret);
        secretAction = "kept";
        logs.push(
          `Reused OIDC app "${AGENT_APP_NAME}" (client ${clientId}); kept the existing ${AGENT_CLIENT_SECRET_ENV} from .env.`,
        );
      } else {
        clientSecret = await input.api.generateClientSecret({
          appId: existing.appId,
          projectId,
        });
        input.onClientSecret?.(clientSecret);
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

  throw new Error(
    `Could not resolve ZITADEL application "${AGENT_APP_NAME}": GetApplication kept answering 404 after ${maxAttempts} attempts — check that ZITADEL_ADMIN_PAT can read the project's applications`,
  );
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
  if ((after.enableIframeEmbedding ?? false) !== update.enableIframeEmbedding) {
    throw new Error(
      "Security policy update did not preserve enableIframeEmbedding (the v1 policy write is a full replace)",
    );
  }
  if (!sameStringSet(after.allowedOrigins ?? [], update.allowedOrigins)) {
    throw new Error(
      "Security policy update did not preserve allowedOrigins (the v1 policy write is a full replace)",
    );
  }
  return { status: "enabled", logs: ["Security policy: enableImpersonation enabled."] };
}
