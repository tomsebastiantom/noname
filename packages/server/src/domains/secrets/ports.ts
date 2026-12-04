import type { CommsProviderName } from "@noname/contracts";
import type { LLMProvider } from "../ai-generation/ports";

/**
 * What a tenant-level secret is for.
 *
 * `auth_provider` is SRV-ID-04's move: an OAuth client secret belongs in the store, not in a content document's data column, and this kind is what lets it live there under the
 * same rules as the LLM and comms keys.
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

export type LlmCredentialSource = "org" | "platform";

export interface ResolvedLlmApiKey {
  provider: "openai" | "anthropic";
  apiKey: string;
  source: LlmCredentialSource;
}

export interface SecretsService {
  resolveLLMProvider(orgId: string): Promise<LLMProvider>;
  /** Org Vault BYOK → platform Vault — never env (callers add dev env fallback if needed). */
  resolveLlmApiKey(
    orgId: string,
    requestedProvider?: "openai" | "anthropic",
  ): Promise<ResolvedLlmApiKey | null>;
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
