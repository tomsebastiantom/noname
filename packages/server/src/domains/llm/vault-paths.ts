import { llmError } from "./errors";

/**
 * Vault path scheme for LLM credentials (RFC §9). Pure helpers shared by the service (which stores
 * the immutable path on the row) and the Vault adapter (which reads/writes it).
 *
 * - platform credential: `noname/platform/llm/<credential-id>`
 * - org credential:      `noname/orgs/<org-id>/llm/<credential-id>`
 *
 * The prefix defaults to `noname` (`VAULT_PATH_PREFIX`); the adapter encodes each segment when it
 * builds the HTTP URL.
 */

export const DEFAULT_VAULT_PATH_PREFIX = "noname";
export const DEFAULT_VAULT_MOUNT = "secret";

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

/** Encode each path segment for the KV v2 data URL (ids are opaque; never trust `/` or spaces). */
export function encodeVaultPath(logicalPath: string): string {
  return logicalPath
    .split("/")
    .filter((segment) => segment.length > 0)
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}
