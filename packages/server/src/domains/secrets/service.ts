import { type CommsProviderName, isCommsProviderName } from "@noname/contracts";
import type { TenantSettingsService } from "../../kernel/documents/ports";
import type {
  CommsCredentials,
  GetOrgSecretInput,
  OrgSecretKind,
  PutOrgSecretInput,
  SecretStorePort,
  SecretsService,
} from "./ports";

/**
 * Secrets service for non-LLM secrets (comms credentials, webhooks, auth-provider clients).
 *
 * The LLM key/provider resolution path (`resolveLlmApiKey`/`resolveLLMProvider`, its cache and the
 * `openai_api_key`/`anthropic_api_key` env entries) was removed in the LLM RFC: provider credentials
 * are Vault-only and owned by `domains/llm`. The generic org-secret store methods and the `"llm"`
 * `OrgSecretKind` stay only for the legacy tenant integrations route until the new UI replaces it.
 */

/** Comms credentials cache: repeated resolves of the same org do one round trip. */
const commsCache = new Map<string, { value: CommsCredentials | null; expiresAt: number }>();

function commsCacheTtlMs(): number {
  const sec = Number(process.env.SECRETS_COMMS_CACHE_TTL_SEC ?? 0);
  if (!Number.isFinite(sec) || sec <= 0) return 0;
  return Math.floor(sec * 1000);
}

function commsCacheKey(orgId: string, requestedProvider?: CommsProviderName): string {
  return `${orgId}:${requestedProvider ?? "_auto"}`;
}

function readCommsCache(key: string): CommsCredentials | null | undefined {
  const ttlMs = commsCacheTtlMs();
  if (ttlMs <= 0) return undefined;
  const entry = commsCache.get(key);
  if (!entry) return undefined;
  if (Date.now() >= entry.expiresAt) {
    commsCache.delete(key);
    return undefined;
  }
  return entry.value;
}

function writeCommsCache(key: string, value: CommsCredentials | null): void {
  const ttlMs = commsCacheTtlMs();
  if (ttlMs <= 0) return;
  commsCache.set(key, { value, expiresAt: Date.now() + ttlMs });
}

function invalidateCommsCache(orgId: string): void {
  for (const key of commsCache.keys()) {
    if (key.startsWith(`${orgId}:`)) commsCache.delete(key);
  }
}

function isCommsProviderNameLocal(value: string): value is CommsProviderName {
  return isCommsProviderName(value);
}

function readCommsConfig(integrations: Record<string, unknown>): {
  provider: CommsProviderName;
  providers?: CommsProviderName[];
  fromEmail?: string;
  fromName?: string;
  mailgunDomain?: string;
} {
  const comms = integrations.comms;
  if (!comms || typeof comms !== "object") {
    return { provider: "resend" };
  }
  const row = comms as {
    emailProvider?: unknown;
    providers?: unknown;
    fromEmail?: unknown;
    fromName?: unknown;
    mailgunDomain?: unknown;
  };
  const provider =
    typeof row.emailProvider === "string" && isCommsProviderNameLocal(row.emailProvider)
      ? row.emailProvider
      : "resend";
  // Optional failover order (RFC-COMMS-001 §5.4). Invalid names are ignored rather than failing the
  // tenant: a typo must not stop all mail.
  const providers = Array.isArray(row.providers)
    ? row.providers.filter(
        (value): value is CommsProviderName =>
          typeof value === "string" && isCommsProviderNameLocal(value),
      )
    : undefined;
  return {
    provider,
    providers,
    fromEmail: typeof row.fromEmail === "string" ? row.fromEmail : undefined,
    fromName: typeof row.fromName === "string" ? row.fromName : undefined,
    mailgunDomain: typeof row.mailgunDomain === "string" ? row.mailgunDomain : undefined,
  };
}

export function createSecretsService(deps: {
  store: SecretStorePort;
  tenantSettings?: TenantSettingsService;
}): SecretsService {
  const { store, tenantSettings } = deps;

  async function resolveCommsCredentials(
    orgId: string,
    requestedProvider?: CommsProviderName,
  ): Promise<CommsCredentials | null> {
    const cacheKey = commsCacheKey(orgId, requestedProvider);
    const cached = readCommsCache(cacheKey);
    if (cached !== undefined) return cached;
    const resolved = await readCommsCredentialsUncached(orgId, requestedProvider);
    writeCommsCache(cacheKey, resolved);
    return resolved;
  }

  async function readCommsCredentialsUncached(
    orgId: string,
    requestedProvider?: CommsProviderName,
  ): Promise<CommsCredentials | null> {
    const config = tenantSettings
      ? readCommsConfig((await tenantSettings.get(orgId)).integrations as Record<string, unknown>)
      : { provider: "resend" as CommsProviderName };

    // Failover asks for a specific provider; a normal send uses the configured primary.
    const provider = requestedProvider ?? config.provider;

    const orgSecret = await store.getOrgSecret({
      orgId,
      kind: "comms",
      provider,
    });
    const orgKey = orgSecret?.apiKey;
    if (orgKey) {
      return {
        provider,
        apiKey: orgKey,
        secretKey: orgSecret.secretKey,
        region: orgSecret.region,
        fromEmail: config.fromEmail ?? orgSecret.fromEmail,
        fromName: config.fromName ?? orgSecret.fromName,
        domain: config.mailgunDomain ?? orgSecret.domain,
      };
    }

    const platformKey = await store.getPlatformSecret(`${provider}_api_key`);
    if (platformKey) {
      const platformSecret = await store.getPlatformSecret(`${provider}_secret_key`);
      const platformRegion = await store.getPlatformSecret(`${provider}_region`);
      return {
        provider,
        apiKey: platformKey,
        secretKey: platformSecret ?? undefined,
        region: platformRegion ?? undefined,
        fromEmail: config.fromEmail,
        fromName: config.fromName,
        domain: config.mailgunDomain,
      };
    }

    return null;
  }

  /** Primary first, then the tenant's failover list, de-duplicated. */
  async function resolveCommsProviderChain(orgId: string): Promise<CommsProviderName[]> {
    const config = tenantSettings
      ? readCommsConfig((await tenantSettings.get(orgId)).integrations as Record<string, unknown>)
      : { provider: "resend" as CommsProviderName };
    const chain: CommsProviderName[] = [];
    for (const provider of [config.provider, ...(config.providers ?? [])]) {
      if (!chain.includes(provider)) chain.push(provider);
    }
    return chain;
  }

  return {
    resolveCommsCredentials,
    resolveCommsProviderChain,

    async putOrgSecret(input: PutOrgSecretInput): Promise<void> {
      await store.putOrgSecret(input);
      // The legacy integrations route may still write a comms secret through this path; invalidate
      // the comms cache for any org-secret write (LLM writes no longer go through this service).
      invalidateCommsCache(input.orgId);
    },

    async hasOrgSecret(orgId: string, kind: OrgSecretKind, provider: string): Promise<boolean> {
      return store.hasOrgSecret(orgId, kind, provider);
    },

    async getOrgSecret(orgId: string, kind: OrgSecretKind, provider: string) {
      return store.getOrgSecret({ orgId, kind, provider });
    },
  };
}

export type { GetOrgSecretInput, PutOrgSecretInput };
