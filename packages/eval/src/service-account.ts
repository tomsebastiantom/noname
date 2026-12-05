import type { ServiceAccountKey } from "@noname/auth/service-account";
import { getVaultToken, type VaultAuthConfig, vaultAuthFromEnv } from "./vault-auth";

/**
 * Tenant eval service-account keys, read from and written to Vault.
 *
 * The token exchange itself is not here (D6): it is `@noname/auth/service-account`, which the server
 * job and the CLI call directly. This module only owns the Vault path and the read/write contract;
 * keeping the two together is what made the API graph reach the eval barrel for a node-only
 * credential.
 */

export type VaultConfig = {
  addr: string;
  mount: string;
  pathPrefix: string;
};

export class VaultSecretNotFoundError extends Error {
  constructor(path: string) {
    super(`Vault secret not found: ${path}`);
    this.name = "VaultSecretNotFoundError";
  }
}

export function vaultConfigFromEnv(env: NodeJS.ProcessEnv = process.env): VaultConfig | null {
  const addr = env.VAULT_ADDR?.trim();
  if (!addr) return null;
  return {
    addr,
    mount: env.VAULT_MOUNT?.trim() || "secret",
    pathPrefix: env.VAULT_PATH_PREFIX?.trim() || "noname",
  };
}

function tenantEvalPath(config: VaultConfig, orgId: string): string {
  return `${config.pathPrefix}/orgs/${orgId}/eval/service-account`;
}

function vaultUrl(config: VaultConfig, logicalPath: string): string {
  return `${config.addr.replace(/\/$/, "")}/v1/${config.mount}/data/${logicalPath}`;
}

/** Read the tenant's eval service-account key from Vault. No filesystem fallback. */
export async function readTenantEvalKey(
  orgId: string,
  config: VaultConfig | null = vaultConfigFromEnv(),
  auth: VaultAuthConfig = vaultAuthFromEnv(),
): Promise<ServiceAccountKey> {
  if (!config) {
    throw new Error("VAULT_ADDR is required to load a tenant eval key");
  }
  const path = tenantEvalPath(config, orgId);
  const token = await getVaultToken(orgId, auth);
  const response = await fetch(vaultUrl(config, path), {
    headers: { "X-Vault-Token": token },
  });
  if (response.status === 404) {
    throw new VaultSecretNotFoundError(path);
  }
  if (!response.ok) {
    throw new Error(`Vault read failed for ${path} (${response.status})`);
  }
  const body = (await response.json()) as { data?: { data?: Record<string, string> } };
  const serialized = body.data?.data?.key;
  if (!serialized) throw new Error(`Vault secret ${path} has no key`);
  return JSON.parse(serialized) as ServiceAccountKey;
}

/** Write the tenant's eval service-account key to Vault. Used by provisioning only. */
export async function writeTenantEvalKey(
  orgId: string,
  key: ServiceAccountKey,
  config: VaultConfig | null = vaultConfigFromEnv(),
  auth: VaultAuthConfig = vaultAuthFromEnv(),
): Promise<void> {
  if (!config) {
    throw new Error("VAULT_ADDR is required to store a tenant eval key");
  }
  const path = tenantEvalPath(config, orgId);
  const token = await getVaultToken(orgId, auth);
  const response = await fetch(vaultUrl(config, path), {
    method: "POST",
    headers: { "X-Vault-Token": token, "Content-Type": "application/json" },
    body: JSON.stringify({ data: { key: JSON.stringify(key) } }),
  });
  if (!response.ok) {
    throw new Error(`Vault write failed for ${path} (${response.status})`);
  }
}
