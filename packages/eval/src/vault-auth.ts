import { readFileSync } from "node:fs";

export type VaultAuthConfig =
  | { mode: "token"; token: string }
  | { mode: "agent"; tokenFile: string }
  | {
      mode: "kubernetes";
      addr: string;
      roles: Record<string, string>;
      defaultRole?: string;
      jwtPath: string;
      mount: string;
    };

type CachedToken = { token: string; expiresAt: number };
const cache = new Map<string, CachedToken>();

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name]?.trim();
  if (!value) throw new Error(`${name} is required`);
  return value;
}

function parseMap(value: string | undefined, name: string): Record<string, string> {
  if (!value) return {};
  try {
    const parsed = JSON.parse(value) as Record<string, string>;
    if (!parsed || typeof parsed !== "object") throw new Error("not an object");
    return parsed;
  } catch (cause) {
    throw new Error(`${name} must be a JSON object of orgId -> value: ${String(cause)}`, { cause });
  }
}

/**
 * Explicit Vault auth selection. There is no fallback chain: the deployment chooses one mode.
 *
 * - `token`: local development only; refuses to run with NODE_ENV=production.
 * - `agent`: Vault Agent/CSI writes a short-lived token file.
 * - `kubernetes`: one or more roles bound to the workload's service account.
 */
export function vaultAuthFromEnv(env: NodeJS.ProcessEnv = process.env): VaultAuthConfig {
  const mode = env.VAULT_AUTH_MODE?.trim();
  if (!mode) {
    throw new Error("VAULT_AUTH_MODE is required (token | agent | kubernetes)");
  }

  if (env.NODE_ENV === "production" && mode !== "agent" && mode !== "kubernetes") {
    // ADR-EVAL-WORKLOAD-IDENTITY: production authenticates as the workload, never with a credential passed in from outside.
    throw new Error(
      `VAULT_AUTH_MODE=${mode} is not allowed in production; use agent or kubernetes (the eval workload's service-account identity)`,
    );
  }

  if (mode === "token") {
    return { mode: "token", token: required(env, "VAULT_TOKEN") };
  }

  if (mode === "agent") {
    return { mode: "agent", tokenFile: required(env, "VAULT_TOKEN_FILE") };
  }

  if (mode === "kubernetes") {
    return {
      mode: "kubernetes",
      addr: required(env, "VAULT_ADDR"),
      roles: parseMap(env.VAULT_KUBERNETES_ROLES, "VAULT_KUBERNETES_ROLES"),
      defaultRole: env.VAULT_KUBERNETES_ROLE?.trim() || undefined,
      jwtPath:
        env.VAULT_KUBERNETES_JWT_PATH?.trim() ||
        "/var/run/secrets/kubernetes.io/serviceaccount/token",
      mount: env.VAULT_KUBERNETES_MOUNT?.trim() || "kubernetes",
    };
  }

  throw new Error(`unknown VAULT_AUTH_MODE "${mode}" (token | agent | kubernetes)`);
}

async function login(
  addr: string,
  mount: string,
  body: Record<string, string>,
): Promise<CachedToken> {
  const response = await fetch(`${addr.replace(/\/$/, "")}/v1/auth/${mount}/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    throw new Error(`Vault login failed (${response.status})`);
  }
  const payload = (await response.json()) as {
    auth?: { client_token?: string; lease_duration?: number };
  };
  const token = payload.auth?.client_token;
  if (!token) throw new Error("Vault login returned no client token");
  const lease = payload.auth?.lease_duration ?? 3600;
  return { token, expiresAt: Date.now() + Math.max(30, lease - 60) * 1000 };
}

/** Resolve a Vault token for one tenant. The token's policy is what scopes the tenant. */
export async function getVaultToken(
  orgId: string,
  config: VaultAuthConfig = vaultAuthFromEnv(),
): Promise<string> {
  const cacheKey = `${config.mode}:${orgId}`;
  const cached = cache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.token;

  if (config.mode === "token") return config.token;

  if (config.mode === "agent") {
    return readFileSync(config.tokenFile, "utf8").trim();
  }

  const role = config.roles[orgId] ?? config.defaultRole;
  if (!role) throw new Error(`no Vault Kubernetes role configured for org ${orgId}`);
  const jwt = readFileSync(config.jwtPath, "utf8").trim();
  const result = await login(config.addr, config.mount, {
    role,
    jwt,
  });
  cache.set(cacheKey, result);
  return result.token;
}

/** Only for tests: clear the in-process token cache. */
export function clearVaultTokenCache(): void {
  cache.clear();
}
