import { ServiceUnavailableError } from "../../../kernel/errors/domain-error";
import type { GetOrgSecretInput, PutOrgSecretInput, SecretStorePort, VaultConfig } from "../ports";

function orgPath(prefix: string, orgId: string, kind: string, provider: string): string {
  return `${prefix}/orgs/${orgId}/${kind}/${provider}`;
}

function platformPath(prefix: string, name: string): string {
  return `${prefix}/platform/${name}`;
}

function dataUrl(config: VaultConfig, logicalPath: string): string {
  const base = config.addr.replace(/\/$/, "");
  return `${base}/v1/${config.mount}/data/${logicalPath}`;
}

async function vaultFetch(config: VaultConfig, url: string, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(url, {
      ...init,
      headers: {
        "X-Vault-Token": config.token,
        ...(init?.headers ?? {}),
      },
    });
  } catch (cause) {
    throw new ServiceUnavailableError("Vault is unreachable", {
      cause: cause instanceof Error ? cause.message : String(cause),
    });
  }
}

/**
 * Read a secret, distinguishing "absent" from "could not read".
 *
 * 404 means the secret does not exist and the caller may use another source. Anything else — a token
 * that lacks permission, an outage, a malformed response — is a failure and must not be mistaken for
 * "no secret": silently falling back to a platform key on a 403 has the same shape as a bug in
 * authorization.
 */
async function readSecret(
  response: Response,
  path: string,
): Promise<Record<string, string> | null> {
  if (response.status === 404) return null;
  if (!response.ok) {
    throw new ServiceUnavailableError(`Vault read failed for ${path} (${response.status})`, {
      status: response.status,
    });
  }
  const body = (await response.json().catch(() => null)) as {
    data?: { data?: Record<string, string> };
  } | null;
  if (!body || typeof body.data?.data !== "object" || body.data.data === null) {
    throw new ServiceUnavailableError(`Vault returned an unexpected body for ${path}`);
  }
  return body.data.data;
}

export function createVaultSecretStore(config: VaultConfig): SecretStorePort {
  return {
    async putOrgSecret(input: PutOrgSecretInput): Promise<void> {
      const path = orgPath(config.pathPrefix, input.orgId, input.kind, input.provider);
      const response = await vaultFetch(config, dataUrl(config, path), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ data: input.payload }),
      });
      if (!response?.ok) {
        const detail = response ? await response.text() : "Vault unreachable";
        throw new ServiceUnavailableError(`Vault put failed (${path}): ${detail}`);
      }
    },

    async getOrgSecret(input: GetOrgSecretInput): Promise<Record<string, string> | null> {
      const path = orgPath(config.pathPrefix, input.orgId, input.kind, input.provider);
      const response = await vaultFetch(config, dataUrl(config, path));
      return readSecret(response, path);
    },

    async hasOrgSecret(orgId, kind, provider): Promise<boolean> {
      const secret = await this.getOrgSecret({ orgId, kind, provider });
      return secret !== null && Object.keys(secret).length > 0;
    },

    async getPlatformSecret(name: string): Promise<string | null> {
      const path = platformPath(config.pathPrefix, name);
      const response = await vaultFetch(config, dataUrl(config, path));
      const data = await readSecret(response, path);
      if (!data) return null;
      return data.value ?? data.apiKey ?? null;
    },
  };
}

export function vaultConfigFromEnv(): VaultConfig | null {
  const addr = process.env.VAULT_ADDR;
  const token = process.env.VAULT_TOKEN;
  if (!addr || !token) return null;

  return {
    addr,
    token,
    mount: process.env.VAULT_MOUNT ?? "secret",
    pathPrefix: process.env.VAULT_PATH_PREFIX ?? "noname",
  };
}
