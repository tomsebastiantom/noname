import type {
  LlmCredentialStatus,
  LlmFunding,
  LlmLimits,
  LlmModelRef,
  LlmProviderKind,
  LlmProviderStatus,
  LlmScope,
} from "@noname/contracts";
import type {
  LlmCredentialGovernanceRecord,
  LlmUsageRecord,
  OrgMemberPolicyRecord,
  OrgPolicyRecord,
  PlatformOrgPolicyRecord,
  PlatformPolicyRecord,
} from "./entity";

/**
 * Value shapes exchanged with the `llm` storage and credential-resolver ports.
 *
 * Kept separate from `ports.ts` so the port interfaces stay under the repository's 120-line port
 * budget; adapters and tests import these from `./ports` (re-exported there).
 */

export interface LlmProviderFilter {
  scope?: LlmScope;
  orgId?: string | null;
}

export interface LlmCredentialFilter {
  scope?: LlmScope;
  orgId?: string | null;
  providerId?: string;
  funding?: LlmFunding;
  status?: LlmCredentialStatus;
}

export interface LlmModelFilter {
  providerId?: string;
  providerIds?: readonly string[];
  available?: boolean;
}

export interface LlmUsageFilter {
  orgId: string;
  period?: string;
  from?: Date;
  to?: Date;
  userId?: string;
  credentialId?: string;
  providerId?: string;
  funding?: LlmFunding;
  model?: string;
  limit?: number;
}

export interface LlmUsageSum {
  tokensIn: number;
  tokensOut: number;
  tokensTotal: number;
  runs: number;
}

export type LlmUsageGroupBy = "credential" | "user" | "model" | "funding" | "provider";

export interface LlmUsageBucketRow {
  key: string | null;
  tokensIn: number;
  tokensOut: number;
  tokensTotal: number;
  runs: number;
}

export type LlmUsageInsert = Omit<LlmUsageRecord, "id"> & { id?: string };

export interface LlmProviderPatch {
  name?: string;
  kind?: LlmProviderKind;
  baseUrl?: string | null;
  status?: LlmProviderStatus;
  capabilities?: Record<string, unknown>;
}

export interface LlmCredentialPatch {
  label?: string;
  funding?: LlmFunding;
  status?: LlmCredentialStatus;
  trial?: boolean;
  expiresAt?: Date | null;
  modelAllowlist?: LlmModelRef[] | null;
  defaultModel?: LlmModelRef | null;
  limits?: LlmLimits;
  governance?: LlmCredentialGovernanceRecord;
  last4?: string | null;
  updatedBy?: string | null;
}

export interface FetchedModelInput {
  modelId: string;
  displayName?: string | null;
  metadata?: Record<string, unknown>;
}

export interface LlmModelUpsertInput {
  providerId: string;
  modelId: string;
  displayName: string | null;
  source: "fetched" | "manual";
  available: boolean;
  lastSeenAt: Date | null;
  metadata: Record<string, unknown>;
  at: Date;
}

export type PlatformPolicyWrite = Omit<PlatformPolicyRecord, "createdAt" | "updatedAt">;
export type PlatformOrgPolicyWrite = Omit<
  PlatformOrgPolicyRecord,
  "id" | "createdAt" | "updatedAt"
>;
export type OrgPolicyWrite = Omit<OrgPolicyRecord, "id" | "createdAt" | "updatedAt">;
export type OrgMemberPolicyWrite = Omit<OrgMemberPolicyRecord, "id" | "createdAt" | "updatedAt">;

export type LlmFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export interface LlmSecretValue {
  apiKey: string;
  [key: string]: unknown;
}

export interface LlmVaultConfig {
  addr: string;
  token: string;
  mount: string;
  pathPrefix: string;
}

/** Clock/random/fetch injection for deterministic policy expiry, ids and endpoint tests. */
export interface LlmRuntimeInjection {
  now?: () => Date;
  fetch?: LlmFetch;
  randomId?: () => string;
}

/** Result of one provider model listing (the server-side "test endpoint / fetch models" call). */
export interface ProviderModelListing {
  models: FetchedModelInput[];
  latencyMs: number;
}

/**
 * Provider endpoint port: the server-side list-models call. Injected into the service so the
 * transport client stays an adapter (`adapters/provider-client.ts`) and tests can script it.
 */
export interface LlmProviderEndpointPort {
  listModels(input: {
    providerId: string;
    /** `org` rows are tenant-supplied and SSRF-validated; `platform` rows are trusted operator config. */
    providerScope: LlmScope;
    kind: LlmProviderKind;
    baseUrl: string | null;
    apiKey: string;
  }): Promise<ProviderModelListing>;
}
