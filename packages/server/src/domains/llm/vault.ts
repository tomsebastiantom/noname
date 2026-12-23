import { llmError } from "./errors";
import type { LlmFetch, LlmSecretValue, LlmVaultConfig, LlmVaultPort } from "./ports";

/**
 * Vault storage for LLM credentials (RFC §9), self-contained so `llm` never depends on `domains/secrets`.
 *
 * Paths (prefix defaults to `noname`):
 * - platform credential: `noname/platform/llm/<credential-id>`
 * - org credential:      `noname/orgs/<org-id>/llm/<credential-id>`
 *
 * The record stores the path immutably; rotation writes a new version at the same path; revocation
 * retires it. Only the Vault bootstrap settings come from the environment (`VAULT_ADDR`,
 * `VAULT_TOKEN`, `VAULT_MOUNT`, `VAULT_PATH_PREFIX`) — no provider key or provider base URL is
 * ever read from env.
 *
 * Typed failures: unconfigured → `LLM_VAULT_UNCONFIGURED`; unreachable/non-404/malformed →
 * `LLM_VAULT_UNAVAILABLE`; a path with no usable `apiKey` → `LLM_CREDENTIAL_SECRET_MISSING`.
 */

export const DEFAULT_VAULT_PATH_PREFIX = "noname";
export const DEFAULT_VAULT_MOUNT = "secret";

export function vaultConfigFromEnv(env: NodeJS.ProcessEnv = process.env): LlmVaultConfig | null {
  const addr = env.VAULT_ADDR?.trim();
  const token = env.VAULT_TOKEN?.trim();
  if (!addr || !token) return null;
  return {
    addr: addr.replace(/\/$/, ""),
    token,
    mount: env.VAULT_MOUNT?.trim() || DEFAULT_VAULT_MOUNT,
    pathPrefix: (env.VAULT_PATH_PREFIX?.trim() || DEFAULT_VAULT_PATH_PREFIX).replace(/\/$/, ""),
  };
}

export function platformCredentialVaultPath(prefix: string, credentialId: string): string {
  return `${prefix}/platform/llm/${credentialId}`;
}

export function orgCredentialVaultPath(
  prefix: string,
  orgId: string,
  credentialId: string,
): string {
  return `${prefix}/orgs/${orgId}/llm/${credentialId}`;
}

export function credentialVaultPath(input: {
  prefix: string;
  scope: "platform" | "org";
  orgId: string | null;
  credentialId: string;
}): string {
  if (input.scope === "platform") {
    return platformCredentialVaultPath(input.prefix, input.credentialId);
  }
  if (!input.orgId) {
    throw llmError("LLM_CREDENTIAL_INVALID", "An org-scoped credential requires an orgId", {
      field: "orgId",
    });
  }
  return orgCredentialVaultPath(input.prefix, input.orgId, input.credentialId);
}

function encodePath(logicalPath: string): string {
  return logicalPath
    .split("/")
    .filter((segment) => segment.length > 0)
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

function dataUrl(config: LlmVaultConfig, logicalPath: string): string {
  return `${config.addr}/v1/${encodeURIComponent(config.mount)}/data/${encodePath(logicalPath)}`;
}

function unconfigured(): never {
  throw llmError(
    "LLM_VAULT_UNCONFIGURED",
    "Vault is not configured for LLM credentials (set VAULT_ADDR and VAULT_TOKEN)",
  );
}

function unavailable(path: string, status?: number): never {
  throw llmError(
    "LLM_VAULT_UNAVAILABLE",
    status === undefined
      ? `Vault is unreachable while reading/writing ${path}`
      : `Vault request for ${path} failed with status ${status}`,
    { path, ...(status !== undefined ? { status } : {}) },
  );
}

export interface VaultSecretStoreOptions {
  /** Injectable fetch for tests; production uses global fetch. */
  fetch?: LlmFetch;
}

/** KV v2 adapter behind {@link LlmVaultPort}. `config === null` fails closed with the typed setup error. */
export function createVaultSecretStore(
  config: LlmVaultConfig | null,
  options: VaultSecretStoreOptions = {},
): LlmVaultPort {
  const doFetch: LlmFetch = options.fetch ?? ((input, init) => fetch(input, init));

  async function call(path: string, init?: RequestInit): Promise<Response> {
    if (!config) return unconfigured();
    try {
      return await doFetch(dataUrl(config, path), {
        ...init,
        headers: {
          "X-Vault-Token": config.token,
          ...(init?.body ? { "Content-Type": "application/json" } : {}),
          ...(init?.headers ?? {}),
        },
        signal: init?.signal ?? AbortSignal.timeout(15_000),
      });
    } catch (cause) {
      // Never include the token or the request in the failure: a Vault error is text from an
      // external system and this message can reach an API response.
      void cause;
      return unavailable(path);
    }
  }

  return {
    async get(path: string): Promise<LlmSecretValue | null> {
      const response = await call(path);
      if (response.status === 404) return null;
      if (!response.ok) return unavailable(path, response.status);
      let body: unknown;
      try {
        body = await response.json();
      } catch {
        return unavailable(path, response.status);
      }
      const data = (body as { data?: { data?: unknown } } | null)?.data?.data;
      if (typeof data !== "object" || data === null || Array.isArray(data)) {
        return unavailable(path, response.status);
      }
      const record = data as Record<string, unknown>;
      const apiKey = record.apiKey;
      if (typeof apiKey !== "string" || apiKey.trim().length === 0) {
        throw llmError(
          "LLM_CREDENTIAL_SECRET_MISSING",
          "The Vault secret does not contain an apiKey",
          { path },
        );
      }
      return { ...record, apiKey: apiKey.trim() } as LlmSecretValue;
    },

    async put(path: string, value: LlmSecretValue): Promise<void> {
      const response = await call(path, {
        method: "POST",
        body: JSON.stringify({ data: value }),
      });
      if (!response.ok) return unavailable(path, response.status);
    },

    async retire(path: string): Promise<void> {
      const response = await call(path, { method: "DELETE" });
      // An already-absent secret is retired: revocation must be idempotent.
      if (response.status === 404) return;
      if (!response.ok) return unavailable(path, response.status);
    },
  };
}

/** Production store from the Vault bootstrap env; `null` config keeps the fail-closed setup error. */
export function createLlmVaultFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  options: VaultSecretStoreOptions = {},
): LlmVaultPort {
  return createVaultSecretStore(vaultConfigFromEnv(env), options);
}

/**
 * In-memory KV double for tests and fixtures. It is an explicit test double (like the mock LLM
 * provider): runtime never selects it. Paths map to immutable value snapshots; `put` overwrites and
 * `retire` deletes, matching the KV v2 semantics the real store exposes.
 */
export function createMemoryVault(
  initial: Record<string, LlmSecretValue> = {},
): LlmVaultPort & { readonly entries: Map<string, LlmSecretValue> } {
  const entries = new Map<string, LlmSecretValue>();
  for (const [path, value] of Object.entries(initial)) entries.set(path, { ...value });
  return {
    entries,
    async get(path) {
      const value = entries.get(path);
      return value ? { ...value } : null;
    },
    async put(path, value) {
      entries.set(path, { ...value });
    },
    async retire(path) {
      entries.delete(path);
    },
  };
}
