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
  LlmModelManageWrite,
  LlmCredentialFilter,
  LlmCredentialPatch,
  LlmCredentialSetupResult,
  LlmCredentialSetupWrite,
  LlmModelFilter,
  LlmModelUpsertInput,
  LlmProviderFilter,
  LlmProviderPatch,
  LlmProviderSetupResult,
  LlmProviderSetupWrite,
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

export type {
  FetchedModelInput,
  LlmCredentialFilter,
  LlmCredentialPatch,
  LlmCredentialSetupWrite,
  LlmFetch,
  LlmModelFilter,
  LlmModelUpsertInput,
  LlmProviderEndpointPort,
  LlmProviderFilter,
  LlmProviderPatch,
  LlmProviderSetupResult,
  LlmProviderSetupWrite,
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
  insertProviderSetup(write: LlmProviderSetupWrite): Promise<LlmProviderSetupResult>;
  insertCredentialSetup(write: LlmCredentialSetupWrite): Promise<LlmCredentialSetupResult>;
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
  applyModelFetch(
    providerId: string,
    models: readonly FetchedModelInput[],
    at: Date,
  ): Promise<{ models: LlmModelRecord[] }>;
  importFetchedModels(
    providerId: string,
    models: readonly FetchedModelInput[],
    at: Date,
  ): Promise<LlmModelRecord[]>;
  manageModels(providerId: string, write: LlmModelManageWrite, at: Date): Promise<LlmModelRecord[]>;
  setModelAvailable(
    providerId: string,
    modelId: string,
    available: boolean,
    at: Date,
  ): Promise<LlmModelRecord | null>;
  getPlatformPolicy(): Promise<PlatformPolicyRecord | null>;
  upsertPlatformPolicy(write: PlatformPolicyWrite, at: Date): Promise<PlatformPolicyRecord>;
  getPlatformOrgPolicy(orgId: string): Promise<PlatformOrgPolicyRecord | null>;
  listPlatformOrgPolicies(): Promise<PlatformOrgPolicyRecord[]>;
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
  listUsagePage(filter: LlmUsageFilter, page: LlmUsagePageQuery): Promise<LlmUsagePageRow[]>;
  sumUsage(filter: LlmUsageFilter): Promise<LlmUsageSum>;
  aggregateUsage(filter: LlmUsageFilter, groupBy: LlmUsageGroupBy): Promise<LlmUsageBucketRow[]>;
  insertUsage(record: LlmUsageInsert): Promise<LlmUsageRecord>;
}
