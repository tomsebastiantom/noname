import { type CommsProviderName, isCommsProviderName } from "@noname/contracts";
import type { TenantSettingsService } from "../../kernel/documents/ports";
import type { LLMProvider } from "../ai-generation/ports";
import type {
  CommsCredentials,
  GetOrgSecretInput,
  OrgSecretKind,
  PutOrgSecretInput,
  ResolvedLlmApiKey,
  SecretStorePort,
  SecretsService,
} from "./ports";

const LLM_PROVIDERS = ["openai", "anthropic"] as const;
type LlmProviderName = (typeof LLM_PROVIDERS)[number];

type LlmKeyCacheEntry = {
  value: ResolvedLlmApiKey | null;
  expiresAt: number;
};

const llmKeyCache = new Map<string, LlmKeyCacheEntry>();

function llmCacheTtlMs(): number {
  const sec = Number(process.env.SECRETS_LLM_CACHE_TTL_SEC ?? 0);
  if (!Number.isFinite(sec) || sec <= 0) return 0;
  return Math.floor(sec * 1000);
}

function llmCacheKey(orgId: string, requestedProvider?: LlmProviderName): string {
  return `${orgId}:${requestedProvider ?? "_auto"}`;
}

function readLlmCache(key: string): ResolvedLlmApiKey | null | undefined {
  const ttlMs = llmCacheTtlMs();
  if (ttlMs <= 0) return undefined;
  const entry = llmKeyCache.get(key);
  if (!entry) return undefined;
  if (Date.now() >= entry.expiresAt) {
    llmKeyCache.delete(key);
    return undefined;
  }
  return entry.value;
}

function writeLlmCache(key: string, value: ResolvedLlmApiKey | null): void {
  const ttlMs = llmCacheTtlMs();
  if (ttlMs <= 0) return;
  llmKeyCache.set(key, { value, expiresAt: Date.now() + ttlMs });
}

function invalidateLlmCache(orgId: string): void {
  for (const key of llmKeyCache.keys()) {
    if (key.startsWith(`${orgId}:`)) {
      llmKeyCache.delete(key);
    }
  }
}

/** Comms credentials cache: the same shape as the LLM key cache, one way to cache a secret in this service. */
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

function isLlmProviderName(value: string): value is LlmProviderName {
  return (LLM_PROVIDERS as readonly string[]).includes(value);
}

function readPreferredLlmProvider(integrations: Record<string, unknown>): LlmProviderName | null {
  const llm = integrations.llm;
  if (!llm || typeof llm !== "object") return null;
  const provider = (llm as { provider?: unknown }).provider;
  return typeof provider === "string" && isLlmProviderName(provider) ? provider : null;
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
  createProvider: () => LLMProvider;
  createProviderForApiKey: (provider: "openai" | "anthropic", apiKey: string) => LLMProvider;
}): SecretsService {
  const { store, tenantSettings, createProvider, createProviderForApiKey } = deps;

  async function orgLlmKey(orgId: string, provider: LlmProviderName): Promise<string | null> {
    const secret = await store.getOrgSecret({ orgId, kind: "llm", provider });
    return secret?.apiKey ?? null;
  }

  async function resolveLlmApiKey(
    orgId: string,
    requestedProvider?: LlmProviderName,
  ): Promise<ResolvedLlmApiKey | null> {
    const cacheKey = llmCacheKey(orgId, requestedProvider);
    const cached = readLlmCache(cacheKey);
    if (cached !== undefined) return cached;

    let preferred: LlmProviderName | null = requestedProvider ?? null;
    if (!preferred && tenantSettings) {
      const settings = await tenantSettings.get(orgId);
      preferred = readPreferredLlmProvider(settings.integrations as Record<string, unknown>);
    }

    const order: LlmProviderName[] = preferred
      ? [preferred, ...LLM_PROVIDERS.filter((p) => p !== preferred)]
      : [...LLM_PROVIDERS];

    for (const provider of order) {
      const apiKey = await orgLlmKey(orgId, provider);
      if (apiKey) {
        const resolved = { provider, apiKey, source: "org" as const };
        writeLlmCache(cacheKey, resolved);
        return resolved;
      }
    }

    for (const provider of LLM_PROVIDERS) {
      const platformKey = await store.getPlatformSecret(`${provider}_api_key`);
      if (platformKey) {
        const resolved = { provider, apiKey: platformKey, source: "platform" as const };
        writeLlmCache(cacheKey, resolved);
        return resolved;
      }
    }

    writeLlmCache(cacheKey, null);
    return null;
  }

  async function resolveLLMProvider(orgId: string): Promise<LLMProvider> {
    const resolved = await resolveLlmApiKey(orgId);
    if (resolved) return createProviderForApiKey(resolved.provider, resolved.apiKey);
    return createProvider();
  }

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
    resolveLLMProvider,
    resolveLlmApiKey,
    resolveCommsCredentials,
    resolveCommsProviderChain,

    async putOrgSecret(input: PutOrgSecretInput): Promise<void> {
      await store.putOrgSecret(input);
      if (input.kind === "llm") {
        invalidateLlmCache(input.orgId);
        invalidateCommsCache(input.orgId);
      }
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
