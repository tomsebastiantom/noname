import type { CommsProviderName } from "@noname/contracts";

/**
 * What a tenant-level secret is for.
 *
 * `auth_provider` is SRV-ID-04's move: an OAuth client secret belongs in the store, not in a content document's data column, and this kind is what lets it live there under the
 * same rules as the comms keys. `"llm"` is tolerated for the legacy integrations route only until the
 * LLM RFC's new surface deletes it (L4); new LLM credentials live in `domains/llm` + Vault.
 */
export type OrgSecretKind = "llm" | "comms" | "webhooks" | "auth_provider";

export interface CommsCredentials {
  provider: CommsProviderName;
  apiKey: string;
  secretKey?: string;
  region?: string;
  fromEmail?: string;
  fromName?: string;
  /** Mailgun sending domain (from tenant comms settings). */
  domain?: string;
}

export interface PutOrgSecretInput {
  orgId: string;
  kind: OrgSecretKind;
  provider: string;
  payload: Record<string, string>;
  updatedBy: string;
}

export interface GetOrgSecretInput {
  orgId: string;
  kind: OrgSecretKind;
  provider: string;
}

export interface SecretStorePort {
  putOrgSecret(input: PutOrgSecretInput): Promise<void>;
  getOrgSecret(input: GetOrgSecretInput): Promise<Record<string, string> | null>;
  hasOrgSecret(orgId: string, kind: OrgSecretKind, provider: string): Promise<boolean>;
  getPlatformSecret(name: string): Promise<string | null>;
}

export interface SecretsService {
  resolveCommsCredentials(
    orgId: string,
    requestedProvider?: CommsProviderName,
  ): Promise<CommsCredentials | null>;
  /** Primary first, then the tenant's configured failover order (RFC-COMMS-001 §5.4). */
  resolveCommsProviderChain?(orgId: string): Promise<CommsProviderName[]>;
  putOrgSecret(input: PutOrgSecretInput): Promise<void>;
  hasOrgSecret(orgId: string, kind: OrgSecretKind, provider: string): Promise<boolean>;
  getOrgSecret(
    orgId: string,
    kind: OrgSecretKind,
    provider: string,
  ): Promise<Record<string, string> | null>;
}

export interface VaultConfig {
  addr: string;
  token: string;
  mount: string;
  pathPrefix: string;
}
