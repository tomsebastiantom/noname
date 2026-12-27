import type {
  LlmLimits,
  LlmModelRef,
  LlmModelRefreshAttempt,
  LlmScopedPolicy,
} from "@noname/contracts";
import type {
  LlmCredentialRecord,
  LlmModelRecord,
  LlmProviderRecord,
  LlmUsageRecord,
  OrgMemberPolicyRecord,
  OrgPolicyRecord,
  PlatformOrgPolicyRecord,
  PlatformPolicyRecord,
} from "../entity";
import { EMPTY_PLATFORM_POLICY } from "../entity";
import { llmError } from "../errors";
import type { LlmPolicyContext } from "../policy";
import type {
  FetchedModelInput,
  LlmCredentialFilter,
  LlmCredentialPatch,
  LlmModelFilter,
  LlmProviderFilter,
  LlmProviderPatch,
  LlmStoragePort,
  LlmUsageBucketRow,
  LlmUsageFilter,
  LlmUsageGroupBy,
  LlmUsageInsert,
  LlmUsagePageQuery,
  LlmUsagePageRow,
  LlmUsageSum,
} from "../ports";
import {
  acceptedAttempt,
  type LlmModelRefreshJobInput,
  type LlmModelRefreshQueuePort,
} from "../refresh-attempt";
import { usageCursorLiteral } from "../usage";

/**
 * In-memory `LlmStoragePort` + record builders for the `llm` domain tests.
 *
 * It mirrors the Postgres adapter's semantics (org scoping, upsert-on-conflict keys, fetched-model
 * availability marking, usage filtering/grouping) so the policy/selection/service rules are tested
 * without a database. It is a test double only: runtime composes the Postgres adapter.
 */

const modelKeyOf = (providerId: string, modelId: string) => `${providerId}\u0000${modelId}`;

export const T0 = new Date("2026-12-01T00:00:00.000Z");
export const NOW = new Date("2026-12-23T12:00:00.000Z");

export function provider(overrides: Partial<LlmProviderRecord> = {}): LlmProviderRecord {
  return {
    id: "prov-platform",
    scope: "platform",
    orgId: null,
    name: "Platform OpenAI",
    kind: "openai_compatible",
    baseUrl: "https://api.openai.com/v1",
    status: "active",
    capabilities: {},
    createdBy: "platform-operator",
    createdAt: T0,
    updatedAt: T0,
    ...overrides,
  };
}

export function model(
  providerId: string,
  modelId: string,
  overrides: Partial<LlmModelRecord> = {},
): LlmModelRecord {
  return {
    id: `model-${providerId}-${modelId}`,
    providerId,
    modelId,
    displayName: null,
    source: "fetched",
    available: true,
    lastSeenAt: T0,
    metadata: {},
    createdAt: T0,
    updatedAt: T0,
    ...overrides,
  };
}

export function credential(overrides: Partial<LlmCredentialRecord> = {}): LlmCredentialRecord {
  const id = overrides.id ?? "cred-platform";
  return {
    id,
    providerId: "prov-platform",
    scope: "platform",
    orgId: null,
    label: "Platform key",
    vaultPath: `noname/platform/llm/${id}`,
    vaultKey: "apiKey",
    funding: "platform",
    status: "active",
    trial: false,
    expiresAt: null,
    modelAllowlist: null,
    defaultModel: null,
    limits: {},
    governance: {},
    last4: "1234",
    createdBy: "platform-operator",
    updatedBy: "platform-operator",
    createdAt: T0,
    updatedAt: T0,
    ...overrides,
  };
}

export function byokCredential(overrides: Partial<LlmCredentialRecord> = {}): LlmCredentialRecord {
  const id = overrides.id ?? "cred-byok";
  return credential({
    id,
    providerId: "prov-openai",
    scope: "org",
    orgId: "org-1",
    funding: "tenant",
    label: "Org key",
    vaultPath: `noname/orgs/org-1/llm/${id}`,
    ...overrides,
  });
}

export function platformPolicy(
  overrides: Partial<PlatformPolicyRecord> = {},
): PlatformPolicyRecord {
  return { ...EMPTY_PLATFORM_POLICY, updatedAt: T0, createdAt: T0, ...overrides };
}

export function platformOrgPolicy(
  overrides: Partial<PlatformOrgPolicyRecord> = {},
): PlatformOrgPolicyRecord {
  return {
    id: "pop-1",
    orgId: "org-1",
    enabled: true,
    fundingOverride: null,
    defaultModel: null,
    allowedModels: null,
    allowedProviders: null,
    limits: {},
    userLimits: {},
    credentialIds: null,
    trialEnd: null,
    reason: null,
    expiresAt: null,
    alertThresholds: null,
    updatedBy: "platform-operator",
    createdAt: T0,
    updatedAt: T0,
    ...overrides,
  };
}

export function orgPolicy(overrides: Partial<OrgPolicyRecord> = {}): OrgPolicyRecord {
  return {
    id: "op-1",
    orgId: "org-1",
    defaultModel: null,
    allowedModels: null,
    limits: {},
    defaultCredentialId: null,
    defaultCredentialPerProvider: {},
    userDefaults: {},
    agentTypeOverrides: {},
    channelOverrides: {},
    allowPlatformFallback: false,
    alertThresholds: null,
    updatedBy: "org-admin",
    createdAt: T0,
    updatedAt: T0,
    ...overrides,
  };
}

export function memberPolicy(
  overrides: Partial<OrgMemberPolicyRecord> = {},
): OrgMemberPolicyRecord {
  return {
    id: "omp-1",
    orgId: "org-1",
    userId: "user-1",
    limits: {},
    allowedModels: null,
    defaultModel: null,
    defaultCredentialId: null,
    updatedBy: "org-admin",
    createdAt: T0,
    updatedAt: T0,
    ...overrides,
  };
}

export function policyContext(overrides: Partial<LlmPolicyContext> = {}): LlmPolicyContext {
  return {
    orgId: "org-1",
    userId: null,
    agentType: null,
    channel: null,
    now: NOW,
    platformPolicy: null,
    platformOrgPolicy: null,
    orgPolicy: null,
    memberPolicy: null,
    providers: [],
    credentials: [],
    models: [],
    ...overrides,
  };
}

export function ref(providerId: string, modelId: string): LlmModelRef {
  return { providerId, modelId };
}

export interface MemoryLlmStorageSeed {
  providers?: LlmProviderRecord[];
  credentials?: LlmCredentialRecord[];
  models?: LlmModelRecord[];
  platformPolicy?: PlatformPolicyRecord | null;
  /** Convenience singular forms for one-row policies (merged with the list forms below). */
  platformOrgPolicy?: PlatformOrgPolicyRecord | null;
  orgPolicy?: OrgPolicyRecord | null;
  memberPolicy?: OrgMemberPolicyRecord | null;
  platformOrgPolicies?: PlatformOrgPolicyRecord[];
  orgPolicies?: OrgPolicyRecord[];
  memberPolicies?: OrgMemberPolicyRecord[];
  usage?: LlmUsageRecord[];
}

export interface MemoryLlmStorage extends LlmStoragePort {
  readonly state: {
    providers: Map<string, LlmProviderRecord>;
    credentials: Map<string, LlmCredentialRecord>;
    models: Map<string, LlmModelRecord>;
    platformPolicy: PlatformPolicyRecord | null;
    platformOrgPolicies: Map<string, PlatformOrgPolicyRecord>;
    orgPolicies: Map<string, OrgPolicyRecord>;
    memberPolicies: Map<string, OrgMemberPolicyRecord>;
    usage: LlmUsageRecord[];
  };
}

export function createMemoryLlmStorage(seed: MemoryLlmStorageSeed = {}): MemoryLlmStorage {
  const state: MemoryLlmStorage["state"] = {
    providers: new Map((seed.providers ?? []).map((entry) => [entry.id, { ...entry }])),
    credentials: new Map((seed.credentials ?? []).map((entry) => [entry.id, { ...entry }])),
    models: new Map(
      (seed.models ?? []).map((entry) => [
        modelKeyOf(entry.providerId, entry.modelId),
        { ...entry },
      ]),
    ),
    platformPolicy: seed.platformPolicy ? { ...seed.platformPolicy } : null,
    platformOrgPolicies: new Map(
      [
        ...(seed.platformOrgPolicies ?? []),
        ...(seed.platformOrgPolicy ? [seed.platformOrgPolicy] : []),
      ].map((entry) => [entry.orgId, { ...entry }]),
    ),
    orgPolicies: new Map(
      [...(seed.orgPolicies ?? []), ...(seed.orgPolicy ? [seed.orgPolicy] : [])].map((entry) => [
        entry.orgId,
        { ...entry },
      ]),
    ),
    memberPolicies: new Map(
      [...(seed.memberPolicies ?? []), ...(seed.memberPolicy ? [seed.memberPolicy] : [])].map(
        (entry) => [`${entry.orgId}:${entry.userId}`, { ...entry }],
      ),
    ),
    usage: [...(seed.usage ?? [])],
  };

  let sequence = 0;
  const nextId = (prefix: string): string => {
    sequence += 1;
    return `${prefix}-${sequence}`;
  };

  /** Mirror the case-insensitive provider-name unique indexes (platform and per-org scope). */
  function assertProviderNameAvailable(
    record: Pick<LlmProviderRecord, "scope" | "orgId" | "name">,
    excludeId?: string,
  ): void {
    const name = record.name.trim().toLowerCase();
    const duplicate = [...state.providers.values()].some(
      (existing) =>
        existing.id !== excludeId &&
        existing.scope === record.scope &&
        existing.orgId === record.orgId &&
        existing.name.trim().toLowerCase() === name,
    );
    if (duplicate) {
      throw llmError("LLM_PROVIDER_CONFLICT", "A provider with this name already exists", {
        field: "name",
      });
    }
  }

  function matchesUsage(entry: LlmUsageRecord, filter: LlmUsageFilter): boolean {
    if (entry.orgId !== filter.orgId) return false;
    if (filter.period && entry.period !== filter.period) return false;
    if (filter.from && entry.createdAt.getTime() < filter.from.getTime()) return false;
    if (filter.to && entry.createdAt.getTime() > filter.to.getTime()) return false;
    if (filter.userId && entry.userId !== filter.userId) return false;
    if (filter.credentialId && entry.credentialId !== filter.credentialId) return false;
    if (filter.providerId && entry.providerId !== filter.providerId) return false;
    if (filter.funding && entry.funding !== filter.funding) return false;
    if (filter.model && entry.model !== filter.model) return false;
    return true;
  }

  function usageMatches(filter: LlmUsageFilter): LlmUsageRecord[] {
    return state.usage
      .filter((entry) => matchesUsage(entry, filter))
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id));
  }

  return {
    state,
    async listProviders(filter: LlmProviderFilter) {
      return [...state.providers.values()]
        .filter((entry) => {
          if (filter.scope && entry.scope !== filter.scope) return false;
          if (filter.orgId !== undefined) {
            if (filter.orgId === null ? entry.orgId !== null : entry.orgId !== filter.orgId)
              return false;
          }
          return true;
        })
        .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
        .map((entry) => ({ ...entry }));
    },
    async getProvider(id) {
      const entry = state.providers.get(id);
      return entry ? { ...entry } : null;
    },
    async insertProvider(record) {
      assertProviderNameAvailable(record);
      state.providers.set(record.id, { ...record });
    },
    async insertProviderSetup(write) {
      // L116 fake mirrors the Postgres transaction: validate everything first, then commit all
      // three row sets. A conflict (duplicate provider/credential id or model key) throws before
      // any state is written, so a failed setup leaves no provider with an orphaned key.
      assertProviderNameAvailable(write.provider);
      if (state.providers.has(write.provider.id)) {
        throw llmError("LLM_PROVIDER_CONFLICT", "The LLM provider already exists", {
          providerId: write.provider.id,
        });
      }
      if (state.credentials.has(write.credential.id)) {
        throw llmError("LLM_CREDENTIAL_INVALID", "The LLM credential already exists", {
          credentialId: write.credential.id,
        });
      }
      const seen = new Set<string>();
      for (const entry of write.models) {
        const key = modelKeyOf(write.provider.id, entry.modelId);
        if (seen.has(entry.modelId) || state.models.has(key)) {
          throw llmError(
            "LLM_MODEL_NOT_ALLOWED",
            `Model ${entry.modelId} is already present in this provider setup`,
            { providerId: write.provider.id, modelId: entry.modelId },
          );
        }
        seen.add(entry.modelId);
      }
      const models: LlmModelRecord[] = write.models.map((entry) => ({
        id: nextId("model"),
        providerId: write.provider.id,
        modelId: entry.modelId,
        displayName: entry.displayName ?? null,
        source: entry.source,
        available: true,
        lastSeenAt: entry.source === "fetched" ? write.at : null,
        metadata: entry.metadata ?? {},
        createdAt: write.at,
        updatedAt: write.at,
      }));
      state.providers.set(write.provider.id, { ...write.provider });
      state.credentials.set(write.credential.id, { ...write.credential });
      for (const entry of models) {
        state.models.set(modelKeyOf(entry.providerId, entry.modelId), { ...entry });
      }
      return {
        provider: { ...write.provider },
        credential: { ...write.credential },
        models: models.map((entry) => ({ ...entry })),
      };
    },
    async insertCredentialSetup(write) {
      // L119 fake mirrors the Postgres transaction and merge rules: validate first, compute every
      // row, then commit credential + selected model rows together. A failed lookup/duplicate leaves
      // no credential and no model change.
      if (!state.providers.has(write.providerId)) {
        throw llmError("LLM_PROVIDER_NOT_FOUND", "The LLM provider was not found", {
          providerId: write.providerId,
        });
      }
      if (state.credentials.has(write.credential.id)) {
        throw llmError("LLM_CREDENTIAL_INVALID", "The LLM credential already exists", {
          credentialId: write.credential.id,
        });
      }
      const seen = new Set<string>();
      for (const entry of write.models) {
        if (seen.has(entry.modelId)) {
          throw llmError(
            "LLM_MODEL_NOT_ALLOWED",
            `Model ${entry.modelId} is already present in this credential setup`,
            { providerId: write.providerId, modelId: entry.modelId },
          );
        }
        seen.add(entry.modelId);
      }
      const committed = new Map<string, LlmModelRecord>();
      const selected: LlmModelRecord[] = [];
      for (const entry of write.models) {
        const key = modelKeyOf(write.providerId, entry.modelId);
        const existing = state.models.get(key);
        let next: LlmModelRecord;
        if (entry.source === "manual") {
          // Manual rows are insert-only: an existing row (manual or fetched) is never flipped,
          // re-enabled or renamed.
          next =
            existing ??
            ({
              id: nextId("model"),
              providerId: write.providerId,
              modelId: entry.modelId,
              displayName: entry.displayName ?? null,
              source: "manual",
              available: true,
              lastSeenAt: null,
              metadata: entry.metadata ?? {},
              createdAt: write.at,
              updatedAt: write.at,
            } satisfies LlmModelRecord);
        } else if (existing) {
          // Fetched selections refresh only existing fetched rows; `available` is deliberately
          // untouched so an admin-disabled row stays disabled. Manual rows are never touched.
          next =
            existing.source === "fetched"
              ? {
                  ...existing,
                  displayName: entry.displayName ?? existing.displayName,
                  lastSeenAt: write.at,
                  metadata: { ...existing.metadata, ...(entry.metadata ?? {}) },
                  updatedAt: write.at,
                }
              : existing;
        } else {
          next = {
            id: nextId("model"),
            providerId: write.providerId,
            modelId: entry.modelId,
            displayName: entry.displayName ?? null,
            source: "fetched",
            available: true,
            lastSeenAt: write.at,
            metadata: entry.metadata ?? {},
            createdAt: write.at,
            updatedAt: write.at,
          };
        }
        committed.set(key, next);
        selected.push(next);
      }
      state.credentials.set(write.credential.id, { ...write.credential });
      for (const [key, row] of committed) {
        state.models.set(key, { ...row });
      }
      return {
        credential: { ...write.credential },
        models: selected
          .map((entry) => ({ ...entry }))
          .sort((a, b) => a.modelId.localeCompare(b.modelId) || a.id.localeCompare(b.id)),
      };
    },
    async updateProvider(id, patch: LlmProviderPatch, at) {
      const entry = state.providers.get(id);
      if (!entry) return null;
      if (patch.name !== undefined) {
        assertProviderNameAvailable({ ...entry, name: patch.name }, id);
      }
      const next = { ...entry, ...patch, updatedAt: at };
      state.providers.set(id, next);
      return { ...next };
    },
    async listCredentials(filter: LlmCredentialFilter) {
      return [...state.credentials.values()]
        .filter((entry) => {
          if (filter.scope && entry.scope !== filter.scope) return false;
          if (filter.orgId !== undefined) {
            if (filter.orgId === null ? entry.orgId !== null : entry.orgId !== filter.orgId)
              return false;
          }
          if (filter.providerId && entry.providerId !== filter.providerId) return false;
          if (filter.funding && entry.funding !== filter.funding) return false;
          if (filter.status && entry.status !== filter.status) return false;
          return true;
        })
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id))
        .map((entry) => ({ ...entry }));
    },
    async getCredential(id) {
      const entry = state.credentials.get(id);
      return entry ? { ...entry } : null;
    },
    async insertCredential(record) {
      state.credentials.set(record.id, { ...record });
    },
    async updateCredential(id, patch: LlmCredentialPatch, at) {
      const entry = state.credentials.get(id);
      if (!entry) return null;
      const next = { ...entry, ...patch, updatedAt: at };
      state.credentials.set(id, next);
      return { ...next };
    },
    async listModels(filter: LlmModelFilter) {
      return [...state.models.values()]
        .filter((entry) => {
          if (filter.providerId && entry.providerId !== filter.providerId) return false;
          if (filter.providerIds && !filter.providerIds.includes(entry.providerId)) return false;
          if (filter.available !== undefined && entry.available !== filter.available) return false;
          return true;
        })
        .sort((a, b) => a.modelId.localeCompare(b.modelId) || a.id.localeCompare(b.id))
        .map((entry) => ({ ...entry }));
    },
    async getModel(providerId, modelId) {
      const entry = state.models.get(modelKeyOf(providerId, modelId));
      return entry ? { ...entry } : null;
    },
    async upsertModel(input) {
      const key = modelKeyOf(input.providerId, input.modelId);
      const existing = state.models.get(key);
      const next: LlmModelRecord = {
        id: existing?.id ?? nextId("model"),
        providerId: input.providerId,
        modelId: input.modelId,
        displayName: input.displayName,
        source: input.source,
        available: input.available,
        lastSeenAt: input.lastSeenAt,
        metadata: input.metadata,
        createdAt: existing?.createdAt ?? input.at,
        updatedAt: input.at,
      };
      state.models.set(key, next);
      return { ...next };
    },
    async applyModelFetch(providerId: string, models: readonly FetchedModelInput[], at: Date) {
      const fetchedIds = new Set(models.map((entry) => entry.modelId));
      let markedUnavailable = 0;
      for (const entry of [...state.models.values()]) {
        if (entry.providerId !== providerId) continue;
        if (entry.source === "fetched" && entry.available && !fetchedIds.has(entry.modelId)) {
          state.models.set(modelKeyOf(entry.providerId, entry.modelId), {
            ...entry,
            available: false,
            updatedAt: at,
          });
          markedUnavailable += 1;
        }
      }
      for (const entry of models) {
        const key = modelKeyOf(providerId, entry.modelId);
        const existing = state.models.get(key);
        if (existing) {
          state.models.set(key, {
            ...existing,
            displayName: entry.displayName ?? existing.displayName,
            available: true,
            lastSeenAt: at,
            metadata: { ...existing.metadata, ...(entry.metadata ?? {}) },
            updatedAt: at,
          });
        } else {
          state.models.set(key, {
            id: nextId("model"),
            providerId,
            modelId: entry.modelId,
            displayName: entry.displayName ?? null,
            source: "fetched",
            available: true,
            lastSeenAt: at,
            metadata: entry.metadata ?? {},
            createdAt: at,
            updatedAt: at,
          });
        }
      }
      const rows = [...state.models.values()]
        .filter((entry) => entry.providerId === providerId)
        .sort((a, b) => a.modelId.localeCompare(b.modelId))
        .map((entry) => ({ ...entry }));
      return { models: rows, markedUnavailable };
    },
    async importFetchedModels(providerId: string, models: readonly FetchedModelInput[], at: Date) {
      for (const entry of models) {
        const key = modelKeyOf(providerId, entry.modelId);
        const existing = state.models.get(key);
        if (existing) {
          // Only fetched rows refresh: a manual row keeps its source/available/display name, and a
          // fetched row an admin disabled stays disabled (D-039 never re-enables it).
          if (existing.source !== "fetched") continue;
          state.models.set(key, {
            ...existing,
            displayName: entry.displayName ?? existing.displayName,
            lastSeenAt: at,
            metadata: { ...existing.metadata, ...(entry.metadata ?? {}) },
            updatedAt: at,
          });
        } else {
          state.models.set(key, {
            id: nextId("model"),
            providerId,
            modelId: entry.modelId,
            displayName: entry.displayName ?? null,
            source: "fetched",
            available: true,
            lastSeenAt: at,
            metadata: entry.metadata ?? {},
            createdAt: at,
            updatedAt: at,
          });
        }
      }
      return [...state.models.values()]
        .filter((entry) => entry.providerId === providerId)
        .sort((a, b) => a.modelId.localeCompare(b.modelId) || a.id.localeCompare(b.id))
        .map((entry) => ({ ...entry }));
    },
    async setModelAvailable(providerId, modelId, available, at) {
      const key = modelKeyOf(providerId, modelId);
      const existing = state.models.get(key);
      if (!existing) return null;
      const next = { ...existing, available, updatedAt: at };
      state.models.set(key, next);
      return { ...next };
    },
    async getPlatformPolicy() {
      return state.platformPolicy ? { ...state.platformPolicy } : null;
    },
    async upsertPlatformPolicy(write, at) {
      const existing = state.platformPolicy;
      const next: PlatformPolicyRecord = {
        ...write,
        createdAt: existing?.createdAt ?? at,
        updatedAt: at,
      };
      state.platformPolicy = next;
      return { ...next };
    },
    async getPlatformOrgPolicy(orgId) {
      const entry = state.platformOrgPolicies.get(orgId);
      return entry ? { ...entry } : null;
    },
    async upsertPlatformOrgPolicy(write, at) {
      const existing = state.platformOrgPolicies.get(write.orgId);
      const next: PlatformOrgPolicyRecord = {
        ...write,
        id: existing?.id ?? nextId("pop"),
        createdAt: existing?.createdAt ?? at,
        updatedAt: at,
      };
      state.platformOrgPolicies.set(write.orgId, next);
      return { ...next };
    },
    async deletePlatformOrgPolicy(orgId) {
      state.platformOrgPolicies.delete(orgId);
    },
    async getOrgPolicy(orgId) {
      const entry = state.orgPolicies.get(orgId);
      return entry ? { ...entry } : null;
    },
    async upsertOrgPolicy(write, at) {
      const existing = state.orgPolicies.get(write.orgId);
      const next: OrgPolicyRecord = {
        ...write,
        id: existing?.id ?? nextId("op"),
        createdAt: existing?.createdAt ?? at,
        updatedAt: at,
      };
      state.orgPolicies.set(write.orgId, next);
      return { ...next };
    },
    async getOrgMemberPolicy(orgId, userId) {
      const entry = state.memberPolicies.get(`${orgId}:${userId}`);
      return entry ? { ...entry } : null;
    },
    async upsertOrgMemberPolicy(write, at) {
      const key = `${write.orgId}:${write.userId}`;
      const existing = state.memberPolicies.get(key);
      const next: OrgMemberPolicyRecord = {
        ...write,
        id: existing?.id ?? nextId("omp"),
        createdAt: existing?.createdAt ?? at,
        updatedAt: at,
      };
      state.memberPolicies.set(key, next);
      return { ...next };
    },
    async listOrgMemberPolicies(orgId) {
      return [...state.memberPolicies.values()]
        .filter((entry) => entry.orgId === orgId)
        .sort((a, b) => a.userId.localeCompare(b.userId))
        .map((entry) => ({ ...entry }));
    },
    async listUsage(filter) {
      return usageMatches(filter)
        .slice(0, Math.min(2000, Math.max(1, filter.limit ?? 500)))
        .map((entry) => ({ ...entry }));
    },
    async listUsagePage(filter, page: LlmUsagePageQuery): Promise<LlmUsagePageRow[]> {
      const ordered = usageMatches(filter).filter((entry) => {
        if (!page.after) return true;
        // Same order as SQL: `created_at DESC, id DESC`; keep rows strictly after the cursor row.
        const at = new Date(page.after.at).getTime();
        const rowAt = entry.createdAt.getTime();
        if (Number.isNaN(at)) return true;
        return rowAt < at || (rowAt === at && entry.id < page.after.id);
      });
      return ordered
        .slice(0, page.limit + 1)
        .map((entry) => ({ ...entry, cursorCreatedAt: usageCursorLiteral(entry.createdAt) }));
    },
    async sumUsage(filter): Promise<LlmUsageSum> {
      const rows = usageMatches(filter);
      return {
        tokensIn: rows.reduce((sum, entry) => sum + entry.tokensIn, 0),
        tokensOut: rows.reduce((sum, entry) => sum + entry.tokensOut, 0),
        tokensTotal: rows.reduce((sum, entry) => sum + entry.tokensTotal, 0),
        runs: rows.length,
      };
    },
    async aggregateUsage(filter, groupBy: LlmUsageGroupBy): Promise<LlmUsageBucketRow[]> {
      const rows = usageMatches(filter);
      const buckets = new Map<string | null, LlmUsageBucketRow>();
      for (const entry of rows) {
        const key =
          groupBy === "credential"
            ? entry.credentialId
            : groupBy === "user"
              ? entry.userId
              : groupBy === "model"
                ? entry.model
                : groupBy === "funding"
                  ? entry.funding
                  : entry.providerId;
        const bucket = buckets.get(key) ?? {
          key,
          tokensIn: 0,
          tokensOut: 0,
          tokensTotal: 0,
          runs: 0,
        };
        bucket.tokensIn += entry.tokensIn;
        bucket.tokensOut += entry.tokensOut;
        bucket.tokensTotal += entry.tokensTotal;
        bucket.runs += 1;
        buckets.set(key, bucket);
      }
      return [...buckets.values()].sort(
        (a, b) => b.tokensTotal - a.tokensTotal || (a.key ?? "").localeCompare(b.key ?? ""),
      );
    },
    async insertUsage(record: LlmUsageInsert) {
      const next: LlmUsageRecord = {
        ...record,
        id: record.id ?? nextId("usage"),
      };
      state.usage.push(next);
      return { ...next };
    },
  };
}

/** Convenience builder for a usage row in tests. */
export function usageRow(
  overrides: Partial<LlmUsageRecord> & Pick<LlmUsageRecord, "orgId" | "model">,
): LlmUsageRecord {
  const tokensIn = overrides.tokensIn ?? 100;
  const tokensOut = overrides.tokensOut ?? 50;
  return {
    id: overrides.id ?? `usage-${Math.random().toString(36).slice(2, 8)}`,
    orgId: overrides.orgId,
    userId: overrides.userId ?? null,
    agentType: overrides.agentType ?? null,
    runId: overrides.runId ?? null,
    taskId: overrides.taskId ?? null,
    credentialId: overrides.credentialId ?? null,
    providerId: overrides.providerId ?? null,
    funding: overrides.funding ?? "platform",
    model: overrides.model,
    tokensIn,
    tokensOut,
    tokensTotal: overrides.tokensTotal ?? tokensIn + tokensOut,
    period: overrides.period ?? "2026-12",
    createdAt: overrides.createdAt ?? NOW,
  };
}

export type { LlmLimits, LlmScopedPolicy };

export interface MemoryLlmRefreshQueue {
  port: LlmModelRefreshQueuePort;
  enqueued: LlmModelRefreshJobInput[];
  attempts: Map<string, LlmModelRefreshAttempt>;
  complete(providerId: string, counts: { fetched: number; markedUnavailable: number }): void;
  fail(providerId: string, error: string, retryable?: boolean): void;
  markRunning(providerId: string): void;
}

/**
 * In-memory refresh queue double: provider-keyed coalescing, a readable attempt, and explicit
 * completion/failure states for route/client tests without Redis.
 */
export function createMemoryLlmRefreshQueue(): MemoryLlmRefreshQueue {
  const enqueued: LlmModelRefreshJobInput[] = [];
  const attempts = new Map<string, LlmModelRefreshAttempt>();
  const port: LlmModelRefreshQueuePort = {
    async enqueue(input) {
      const existing = attempts.get(input.providerId);
      if (existing && (existing.status === "queued" || existing.status === "running")) {
        if (existing.credentialId !== input.credentialId) {
          throw llmError(
            "LLM_MODEL_REFRESH_CONFLICT",
            "Another credential's model refresh is already queued or running for this provider; retry once it finishes",
            { providerId: input.providerId, credentialId: input.credentialId },
          );
        }
        return { enqueued: false, attempt: { ...existing } };
      }
      enqueued.push({ ...input });
      const attempt = acceptedAttempt(input, NOW.toISOString());
      attempts.set(input.providerId, attempt);
      return { enqueued: true, attempt: { ...attempt } };
    },
    async read(providerId, credentialId) {
      const attempt = attempts.get(providerId);
      return attempt && attempt.credentialId === credentialId ? { ...attempt } : null;
    },
  };
  return {
    port,
    enqueued,
    attempts,
    complete(providerId, counts) {
      const current = attempts.get(providerId);
      if (!current) return;
      attempts.set(providerId, {
        ...current,
        status: "succeeded",
        retryable: false,
        fetched: counts.fetched,
        markedUnavailable: counts.markedUnavailable,
        error: null,
      });
    },
    fail(providerId, error, retryable = true) {
      const current = attempts.get(providerId);
      if (!current) return;
      attempts.set(providerId, {
        ...current,
        status: "failed",
        retryable,
        error,
      });
    },
    markRunning(providerId) {
      const current = attempts.get(providerId);
      if (!current) return;
      attempts.set(providerId, { ...current, status: "running" });
    },
  };
}
