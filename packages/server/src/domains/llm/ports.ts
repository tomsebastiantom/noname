import type {
  LlmCredentialRecord,
  LlmModelRecord,
  LlmProviderRecord,
  LlmUsageRecord,
  OrgMemberPolicyRecord,
  OrgPolicyRecord,
  PlatformOrgPolicyRecord,
  PlatformPolicyRecord,
} from "./entity";
import type {
  FetchedModelInput,
  LlmCredentialFilter,
  LlmCredentialPatch,
  LlmModelFilter,
  LlmModelUpsertInput,
  LlmProviderFilter,
  LlmProviderPatch,
  LlmSecretValue,
  LlmUsageBucketRow,
  LlmUsageFilter,
  LlmUsageGroupBy,
  LlmUsageInsert,
  LlmUsageSum,
  OrgMemberPolicyWrite,
  OrgPolicyWrite,
  PlatformOrgPolicyWrite,
  PlatformPolicyWrite,
} from "./storage-types";

/**
 * Ports of the `llm` domain. The service and the pure policy/selection code depend on these
 * interfaces only; `adapters/postgres.ts` and `adapters/vault.ts` are the real implementations and tests use
 * in-memory fakes. No port names another domain's tables: `llm` owns its rows, the Vault path scheme
 * and the usage ledger. Value shapes live in `storage-types.ts` (re-exported here).
 */

export type {
  FetchedModelInput,
  LlmCredentialFilter,
  LlmCredentialPatch,
  LlmFetch,
  LlmModelFilter,
  LlmModelUpsertInput,
  LlmProviderEndpointPort,
  LlmProviderFilter,
  LlmProviderPatch,
  LlmRuntimeInjection,
  LlmSecretValue,
  LlmUsageBucketRow,
  LlmUsageFilter,
  LlmUsageGroupBy,
  LlmUsageInsert,
  LlmUsageSum,
  LlmVaultConfig,
  OrgMemberPolicyWrite,
  OrgPolicyWrite,
  PlatformOrgPolicyWrite,
  PlatformPolicyWrite,
  ProviderModelListing,
} from "./storage-types";

export interface LlmStoragePort {
  listProviders(filter: LlmProviderFilter): Promise<LlmProviderRecord[]>;
  getProvider(id: string): Promise<LlmProviderRecord | null>;
  insertProvider(record: LlmProviderRecord): Promise<void>;
  updateProvider(id: string, patch: LlmProviderPatch, at: Date): Promise<LlmProviderRecord | null>;
  listCredentials(filter: LlmCredentialFilter): Promise<LlmCredentialRecord[]>;
  getCredential(id: string): Promise<LlmCredentialRecord | null>;
  insertCredential(record: LlmCredentialRecord): Promise<void>;
  updateCredential(
    id: string,
    patch: LlmCredentialPatch,
    at: Date,
  ): Promise<LlmCredentialRecord | null>;
  listModels(filter: LlmModelFilter): Promise<LlmModelRecord[]>;
  getModel(providerId: string, modelId: string): Promise<LlmModelRecord | null>;
  upsertModel(input: LlmModelUpsertInput): Promise<LlmModelRecord>;
  /** Apply one provider listing: upsert fetched models as available; mark vanished fetched rows unavailable. */
  applyModelFetch(
    providerId: string,
    models: readonly FetchedModelInput[],
    at: Date,
  ): Promise<{ models: LlmModelRecord[]; markedUnavailable: number }>;
  setModelAvailable(
    providerId: string,
    modelId: string,
    available: boolean,
    at: Date,
  ): Promise<LlmModelRecord | null>;
  getPlatformPolicy(): Promise<PlatformPolicyRecord | null>;
  upsertPlatformPolicy(write: PlatformPolicyWrite, at: Date): Promise<PlatformPolicyRecord>;
  getPlatformOrgPolicy(orgId: string): Promise<PlatformOrgPolicyRecord | null>;
  upsertPlatformOrgPolicy(
    write: PlatformOrgPolicyWrite,
    at: Date,
  ): Promise<PlatformOrgPolicyRecord>;
  deletePlatformOrgPolicy(orgId: string): Promise<void>;
  getOrgPolicy(orgId: string): Promise<OrgPolicyRecord | null>;
  upsertOrgPolicy(write: OrgPolicyWrite, at: Date): Promise<OrgPolicyRecord>;
  getOrgMemberPolicy(orgId: string, userId: string): Promise<OrgMemberPolicyRecord | null>;
  upsertOrgMemberPolicy(write: OrgMemberPolicyWrite, at: Date): Promise<OrgMemberPolicyRecord>;
  listOrgMemberPolicies(orgId: string): Promise<OrgMemberPolicyRecord[]>;
  listUsage(filter: LlmUsageFilter): Promise<LlmUsageRecord[]>;
  sumUsage(filter: LlmUsageFilter): Promise<LlmUsageSum>;
  aggregateUsage(filter: LlmUsageFilter, groupBy: LlmUsageGroupBy): Promise<LlmUsageBucketRow[]>;
  insertUsage(record: LlmUsageInsert): Promise<LlmUsageRecord>;
}

/**
 * Raw KV secret store for LLM credentials: paths are owned by `vault.ts`; `get` returns null only
 * for an absent path (404) and every other failure is a typed `LLM_VAULT_*` error.
 */
export interface LlmVaultPort {
  get(path: string): Promise<LlmSecretValue | null>;
  put(path: string, value: LlmSecretValue): Promise<void>;
  /** Retire (soft-delete) the latest secret version. Idempotent when the path is already absent. */
  retire(path: string): Promise<void>;
}
