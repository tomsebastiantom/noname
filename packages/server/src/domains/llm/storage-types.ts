import type {
  LlmCredentialStatus,
  LlmFunding,
  LlmLimits,
  LlmModelRef,
  LlmModelSource,
  LlmProviderKind,
  LlmProviderStatus,
  LlmScope,
  LlmVerificationMethod,
} from "@noname/contracts";
import type {
  LlmCredentialGovernanceRecord,
  LlmCredentialRecord,
  LlmModelRecord,
  LlmProviderRecord,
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

/** One usage row plus the store's exact sort timestamp literal for the keyset cursor. */
export type LlmUsagePageRow = LlmUsageRecord & { cursorCreatedAt: string };

/** Keyset window for the usage ledger (`createdAt DESC, id DESC`); `after` is the decoded cursor. */
export interface LlmUsagePageQuery {
  limit: number;
  after: { at: string; id: string } | null;
}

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

/**
 * L116: the three rows a guided platform provider setup commits atomically. The service builds
 * the provider and credential records (including the Vault reference) and passes the selected
 * fetched/manual model inputs; the storage adapter assigns model ids and commits all rows in one
 * transaction (Postgres `db.transaction`, fake copy-then-commit).
 */
export interface LlmProviderSetupWrite {
  provider: LlmProviderRecord;
  credential: LlmCredentialRecord;
  models: readonly LlmSetupModelInput[];
  at: Date;
}

export interface LlmProviderSetupResult {
  provider: LlmProviderRecord;
  credential: LlmCredentialRecord;
  models: LlmModelRecord[];
}

/**
 * L119: an existing-provider credential setup commits one credential and the selected model rows
 * in one transaction. Fetched rows follow the D-039 merge rules (refresh only existing fetched
 * rows, never re-enable a disabled row, never touch manual rows); manual rows are inserted only
 * (an existing row is never flipped or re-enabled). No provider row is written.
 */
export interface LlmCredentialSetupWrite {
  providerId: string;
  credential: LlmCredentialRecord;
  models: readonly LlmSetupModelInput[];
  at: Date;
}

export interface LlmCredentialSetupResult {
  credential: LlmCredentialRecord;
  models: LlmModelRecord[];
}

/** One model selected in a guided setup. `manual` rows have `lastSeenAt: null`; both are available. */
export interface LlmSetupModelInput {
  modelId: string;
  displayName?: string | null;
  source: LlmModelSource;
  metadata?: Record<string, unknown>;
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

/**
 * Manage-models diff for one provider: insert only the selected new candidate rows and flip the
 * availability of existing rows (selected = available, unselected = unavailable). No delete.
 */
export interface LlmModelManageWrite {
  insert: ReadonlyArray<{
    modelId: string;
    displayName: string | null;
    source: "fetched" | "manual";
    available: boolean;
  }>;
  setAvailability: ReadonlyArray<{ modelId: string; available: boolean }>;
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
  credentialVerified: boolean;
  verificationMethod: LlmVerificationMethod;
}

export interface ProviderCredentialVerification {
  credentialVerified: boolean;
  verificationMethod: LlmVerificationMethod;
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
    verification?: {
      method: LlmVerificationMethod;
      checkPath: string | null;
    };
  }): Promise<ProviderModelListing>;
  /** Validate a key through the resolved authenticated profile (no catalogue import). */
  verifyCredential(input: {
    providerId: string;
    providerScope: LlmScope;
    kind: LlmProviderKind;
    baseUrl: string | null;
    apiKey: string;
    verification?: {
      method: LlmVerificationMethod;
      checkPath: string | null;
    };
  }): Promise<ProviderCredentialVerification>;
}

/**
 * Raw KV secret store for LLM credentials: paths are owned by `vault-paths.ts`; `get` returns null
 * only for an absent path (404) and every other failure is a typed `LLM_VAULT_*` error.
 */
export interface LlmVaultPort {
  get(path: string): Promise<LlmSecretValue | null>;
  put(path: string, value: LlmSecretValue): Promise<void>;
  /** Retire (soft-delete) the latest secret version. Idempotent when the path is already absent. */
  retire(path: string): Promise<void>;
}
