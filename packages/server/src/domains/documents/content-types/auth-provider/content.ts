import { coerceScalarString } from "@noname/shared";
import { documentIdFromRef } from "../../../../kernel/documents/refs";
import { ValidationError } from "../../../../kernel/errors/domain-error";

export const AUTH_PROVIDER_CONTENT_TYPE = "auth_provider";

export interface AuthProviderDisplayData {
  name: string;
  providerKey: string;
  enabled: boolean;
}

export interface AuthProviderEntryData extends AuthProviderDisplayData {
  clientId: string;
  /** `null` when the row no longer holds it (the write path moved it to the store); callers that need it resolve it there. */
  clientSecret: string | null;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  userEndpoint: string;
  scopes: string[];
}

const PROVIDER_KEY_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const BUILTIN_PROVIDER_PATTERN = /^(google|github|apple)$/;

export function customProviderId(providerKey: string): string {
  return `custom:${providerKey}`;
}

export function providerIdFromKey(providerKey: string): string {
  return isBuiltinLoginProvider(providerKey) ? providerKey : customProviderId(providerKey);
}

export function isCustomProviderId(provider: string): boolean {
  return provider.startsWith("custom:");
}

export function isBuiltinLoginProvider(provider: string): boolean {
  return BUILTIN_PROVIDER_PATTERN.test(provider);
}

export function isSupportedLoginProvider(provider: string): boolean {
  return isBuiltinLoginProvider(provider) || isCustomProviderId(provider);
}

export function parseAuthProviderDisplayData(
  data: Record<string, unknown>,
): AuthProviderDisplayData | null {
  const providerKey = coerceScalarString(data.provider_key).trim().toLowerCase();
  if (!providerKey || !PROVIDER_KEY_PATTERN.test(providerKey)) {
    return null;
  }

  const name = coerceScalarString(data.name).trim();
  if (!name) return null;

  const enabled = Boolean(data.enabled ?? true);

  return { name, providerKey, enabled };
}

/** Full OAuth entry — required credential fields for custom providers only — the secret is required as a value OR a secretRef. */
export function parseAuthProviderEntryData(data: Record<string, unknown>): AuthProviderEntryData {
  const display = parseAuthProviderDisplayData(data);
  if (!display) {
    throw new ValidationError(
      "provider_key",
      "provider_key must be lowercase letters, numbers, and hyphens",
    );
  }

  const clientId = coerceScalarString(data.client_id).trim();
  // `null`, not "": an empty string was a second way to say "no secret", which made every caller test the wrong thing.
  const clientSecret = coerceScalarString(data.client_secret).trim() || null;
  const authorizationEndpoint = coerceScalarString(data.authorization_endpoint).trim();
  const tokenEndpoint = coerceScalarString(data.token_endpoint).trim();
  const userEndpoint = coerceScalarString(data.user_endpoint).trim();

  if (isBuiltinLoginProvider(display.providerKey)) {
    throw new ValidationError(
      "client_id",
      "Built-in providers must not include OAuth credentials in CMS entries",
    );
  }

  if (!clientId) throw new ValidationError("client_id", "client_id is required");
  // A provider must be able to authenticate: the secret is either inline (an un-migrated row) or behind a secretRef (the final shape).
  const secretRef = coerceScalarString(data.secretRef).trim();
  if (!clientSecret && !secretRef) {
    throw new ValidationError(
      "client_secret",
      "client_secret or secretRef is required for a custom provider",
    );
  }
  if (!authorizationEndpoint || !tokenEndpoint || !userEndpoint) {
    throw new ValidationError(
      "authorization_endpoint",
      "authorization_endpoint, token_endpoint, and user_endpoint are required",
    );
  }

  const scopesRaw = coerceScalarString(data.scopes, "openid email profile").trim();
  const scopes = scopesRaw
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  return {
    ...display,
    clientId,
    clientSecret,
    authorizationEndpoint,
    tokenEndpoint,
    userEndpoint,
    scopes: scopes.length > 0 ? scopes : ["openid", "email", "profile"],
  };
}

export function parseIconAssetId(data: Record<string, unknown>): string | null {
  return documentIdFromRef(data.icon);
}

export function buildGenericOAuthPayload(
  entry: AuthProviderEntryData & { clientSecret: string },
): Record<string, unknown> {
  // The type carries the guarantee: registering an IdP without a secret is a bug, not a configuration.
  if (!entry.clientSecret)
    throw new ValidationError("client_secret", "client_secret is required to register a provider");
  return {
    name: entry.name,
    clientId: entry.clientId,
    clientSecret: entry.clientSecret,
    authorizationEndpoint: entry.authorizationEndpoint,
    tokenEndpoint: entry.tokenEndpoint,
    userEndpoint: entry.userEndpoint,
    scopes: entry.scopes,
    idAttribute: "sub",
    usePkce: true,
  };
}

/** Fields of a provider entry that are credentials, never display data. */
// Stored as snake_case in the document data (the seeding content-type schema uses `client_secret`);
// the camelCase spellings are kept as a defensive second pass.
const SECRET_FIELDS = ["client_secret", "clientSecret", "private_key", "privateKey"] as const;

/** The secret-store provider key for a custom provider: `auth_provider/<providerKey>`. */
export function authProviderSecretProvider(providerKey: string): string {
  return providerKey.trim().toLowerCase();
}

/** What the write path needs: the same store, writing instead of reading. */
export interface AuthProviderSecretWriter {
  putOrgSecret(input: {
    orgId: string;
    kind: "auth_provider";
    provider: string;
    payload: Record<string, string>;
    updatedBy: string;
  }): Promise<void>;
}

/**
 * Move an auth-provider entry's credentials into the secret store (SRV-ID-04, step 3 of §E).
 *
 * Returns the data to persist — every display field unchanged, the secrets gone, and a `secretRef` naming where they went — plus whether anything was moved. A row with no
 * secret is returned untouched, so this is safe to run on every write and on every row of the migration.
 */
export async function extractAuthProviderSecrets(
  orgId: string,
  data: Record<string, unknown>,
  store: AuthProviderSecretWriter,
  updatedBy: string,
): Promise<{ data: Record<string, unknown>; moved: boolean }> {
  const display = parseAuthProviderDisplayData(data);
  const clientSecret = coerceScalarString(data.client_secret ?? data.clientSecret).trim();
  const privateKey = coerceScalarString(data.private_key ?? data.privateKey).trim();
  if (!display || (!clientSecret && !privateKey)) return { data, moved: false };

  const provider = authProviderSecretProvider(display.providerKey);
  await store.putOrgSecret({
    orgId,
    kind: "auth_provider",
    provider,
    payload: {
      ...(clientSecret ? { client_secret: clientSecret } : {}),
      ...(privateKey ? { private_key: privateKey } : {}),
    },
    updatedBy,
  });

  const next = { ...data };
  for (const field of SECRET_FIELDS) delete next[field];
  next.secretRef = `auth_provider/${provider}`;
  return { data: next, moved: true };
}

/** What the resolver needs from the secret store; a narrow port keeps this module pure and testable. */
export interface AuthProviderSecretStore {
  getOrgSecret(input: {
    orgId: string;
    kind: "auth_provider";
    provider: string;
  }): Promise<Record<string, string> | null>;
}

/**
 * The OAuth client secret for a provider entry (SRV-ID-04 — final shape, step 7 of §E).
 *
 * The store is the only source. A row that still carries an inline secret is an **un-migrated row**, not a fallback case: it throws with the command that fixes it, because silently
 * reading the inline field is how the secret stays in the content column forever. `null` still means "no secret configured" — a legitimate state for a provider that is not set up.
 */
export async function resolveAuthProviderSecret(
  orgId: string,
  data: Record<string, unknown>,
  store: AuthProviderSecretStore,
): Promise<{ clientSecret: string; privateKey: string | null; source: "store" } | null> {
  const hasInlineSecret = SECRET_FIELDS.some((field) => {
    const value = data[field];
    return typeof value === "string" && value.trim() !== "";
  });
  const secretRef = coerceScalarString(data.secretRef).trim();

  if (!secretRef) {
    if (hasInlineSecret) {
      throw new ValidationError(
        "secretRef",
        "This provider row still stores its client secret inline — run packages/server/scripts/migrate-auth-provider-secrets.mts --apply",
      );
    }
    return null;
  }

  const provider = authProviderSecretProvider(secretRef.replace(/^auth_provider\//, ""));
  const stored = await store.getOrgSecret({ orgId, kind: "auth_provider", provider });
  const clientSecret = stored?.client_secret?.trim() ?? "";
  if (!clientSecret) return null;
  return { clientSecret, privateKey: stored?.private_key?.trim() || null, source: "store" };
}

/** The marker a scrubbed history payload carries where a secret used to be. */
export const AUTH_PROVIDER_SECRET_MARKER = "<redacted: migrated to secret store>";

/**
 * Replace secret values anywhere inside a stored op payload (SRV-ID-04, step 5 of §E).
 *
 * Recursive because an op payload is a document patch: the secret can sit at the top level or under `data`. The key survives so the history still shows *that* a secret was set;
 * only the value is replaced, which is why this is a scrub and not a delete. Returns the same object when nothing matched, so a scrub run can report "unchanged" honestly.
 */
export function redactAuthProviderOpPayload(
  payload: unknown,
  marker: string = AUTH_PROVIDER_SECRET_MARKER,
): { value: unknown; changed: boolean } {
  let changed = false;

  const walk = (node: unknown): unknown => {
    if (Array.isArray(node)) {
      const next = node.map(walk);
      return next;
    }
    if (!node || typeof node !== "object") return node;

    const out: Record<string, unknown> = {};
    for (const [key, raw] of Object.entries(node as Record<string, unknown>)) {
      const isSecretField = (SECRET_FIELDS as readonly string[]).includes(key);
      if (isSecretField && raw !== undefined && raw !== null && raw !== "") {
        out[key] = marker;
        changed = true;
        continue;
      }
      out[key] = walk(raw);
    }
    return out;
  };

  const value = walk(payload);
  return { value: changed ? value : payload, changed };
}

/**
 * Strip credentials from an auth-provider content entry before it leaves the API.
 *
 * The entry stores the OAuth client secret (and Apple's private key) in the document data so the
 * runtime can complete the code exchange. That is a credential inside a *content* aggregate: it must
 * never be returned to a caller, copied into an export, or logged with the entry. Reads keep every
 * display field (name, providerKey, enabled, clientId) so the admin UI — which never displays the
 * secret and only reports "configured" — keeps working.
 */
export function redactAuthProviderSecrets<T extends { type: string; data?: unknown }>(entry: T): T {
  if (entry.type !== AUTH_PROVIDER_CONTENT_TYPE) return entry;
  if (!entry.data || typeof entry.data !== "object" || Array.isArray(entry.data)) return entry;
  const data = { ...(entry.data as Record<string, unknown>) };
  let removed = false;
  for (const field of SECRET_FIELDS) {
    if (data[field] === undefined || data[field] === null || data[field] === "") continue;
    delete data[field];
    removed = true;
  }
  return removed ? { ...entry, data } : entry;
}
