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
  LlmUsageBucketRow,
  LlmUsageFilter,
  LlmUsageGroupBy,
  LlmUsageInsert,
  LlmUsagePageQuery,
  LlmUsagePageRow,
  LlmUsageSum,
  OrgMemberPolicyWrite,
  OrgPolicyWrite,
  PlatformOrgPolicyWrite,
  PlatformPolicyWrite,
} from "./storage-types";

/**
 * Ports of the `llm` domain (in-memory fakes in tests; value shapes live in `storage-types.ts`,
 * re-exported here). No port names another domain's tables: `llm` owns its rows, the Vault path
 * scheme and the usage ledger.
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
  LlmUsagePageQuery,
  LlmUsagePageRow,
  LlmUsageSum,
  LlmVaultConfig,
  LlmVaultPort,
  OrgMemberPolicyWrite,
  OrgPolicyWrite,
  PlatformOrgPolicyWrite,
  PlatformPolicyWrite,
  ProviderCredentialVerification,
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
  /** D-039: batch import preview-selected rows as fetched; merge rules live in the adapter. */
  importFetchedModels(
    providerId: string,
    models: readonly FetchedModelInput[],
    at: Date,
  ): Promise<LlmModelRecord[]>;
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
  /** Keyset page (`createdAt DESC, id DESC`) returning at most `limit + 1` rows. */
  listUsagePage(filter: LlmUsageFilter, page: LlmUsagePageQuery): Promise<LlmUsagePageRow[]>;
  sumUsage(filter: LlmUsageFilter): Promise<LlmUsageSum>;
  aggregateUsage(filter: LlmUsageFilter, groupBy: LlmUsageGroupBy): Promise<LlmUsageBucketRow[]>;
  insertUsage(record: LlmUsageInsert): Promise<LlmUsageRecord>;
}
