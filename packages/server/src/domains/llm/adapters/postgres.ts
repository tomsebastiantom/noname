import type {
  LlmAlertThresholds,
  LlmLimits,
  LlmModelRef,
  LlmScopedPolicy,
} from "@noname/contracts";
import { and, asc, desc, eq, gte, inArray, isNull, lte, notInArray, sql } from "drizzle-orm";
import type { Database } from "../../../drizzle";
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
} from "../entity";
import { PLATFORM_POLICY_ID } from "../entity";
import type {
  FetchedModelInput,
  LlmCredentialFilter,
  LlmCredentialPatch,
  LlmModelFilter,
  LlmModelUpsertInput,
  LlmProviderFilter,
  LlmProviderPatch,
  LlmStoragePort,
  LlmUsageBucketRow,
  LlmUsageFilter,
  LlmUsageGroupBy,
  LlmUsageInsert,
  LlmUsageSum,
  OrgMemberPolicyWrite,
  OrgPolicyWrite,
  PlatformOrgPolicyWrite,
  PlatformPolicyWrite,
} from "../ports";
import {
  llmCredentials,
  llmModels,
  llmProviders,
  llmUsage,
  orgMemberPolicy,
  orgPolicy,
  platformOrgPolicy,
  platformPolicy,
} from "../schema";

/**
 * Drizzle adapter for the `llm` storage port. Every query is scoped by `org_id` (or platform scope)
 * in SQL; no other domain reads these tables directly.
 */

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asLimits(value: unknown): LlmLimits {
  const record = asRecord(value);
  const result: LlmLimits = {};
  for (const key of ["monthlyTokens", "runTokens", "ratePerMinute", "concurrency"] as const) {
    if (typeof record[key] === "number") result[key] = record[key] as number;
  }
  return result;
}

function asModelRef(value: unknown): LlmModelRef | null {
  const record = asRecord(value);
  return typeof record.providerId === "string" && typeof record.modelId === "string"
    ? { providerId: record.providerId, modelId: record.modelId }
    : null;
}

function asModelRefs(value: unknown): LlmModelRef[] | null {
  if (!Array.isArray(value)) return null;
  return value
    .map((entry) => asModelRef(entry))
    .filter((entry): entry is LlmModelRef => entry !== null);
}

function asStringArray(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  return value.filter((entry): entry is string => typeof entry === "string");
}

function asAlertThresholds(value: unknown): LlmAlertThresholds | null {
  if (value === null || value === undefined) return null;
  const record = asRecord(value);
  return typeof record.monthlyTokensPercent === "number"
    ? { monthlyTokensPercent: record.monthlyTokensPercent }
    : null;
}

function asScopedMap(value: unknown): Record<string, LlmScopedPolicy> {
  const record = asRecord(value);
  const result: Record<string, LlmScopedPolicy> = {};
  for (const [key, entry] of Object.entries(record)) {
    const raw = asRecord(entry);
    result[key] = {
      ...(raw.limits !== undefined ? { limits: asLimits(raw.limits) } : {}),
      ...(raw.allowedModels !== undefined ? { allowedModels: asModelRefs(raw.allowedModels) } : {}),
      ...(raw.defaultModel !== undefined ? { defaultModel: asModelRef(raw.defaultModel) } : {}),
      ...(raw.defaultCredentialId !== undefined
        ? {
            defaultCredentialId:
              typeof raw.defaultCredentialId === "string" ? raw.defaultCredentialId : null,
          }
        : {}),
    };
  }
  return result;
}

function asUserLimits(value: unknown): Record<string, LlmLimits> {
  const record = asRecord(value);
  const result: Record<string, LlmLimits> = {};
  for (const [key, entry] of Object.entries(record)) result[key] = asLimits(entry);
  return result;
}

function asStringRecord(value: unknown): Record<string, string> {
  const record = asRecord(value);
  const result: Record<string, string> = {};
  for (const [key, entry] of Object.entries(record)) {
    if (typeof entry === "string") result[key] = entry;
  }
  return result;
}

function asGovernance(value: unknown): LlmCredentialGovernanceRecord {
  const record = asRecord(value);
  const result: LlmCredentialGovernanceRecord = {};
  for (const key of [
    "disabledReason",
    "disabledAt",
    "disabledBy",
    "revokedAt",
    "revokedBy",
  ] as const) {
    if (typeof record[key] === "string" || record[key] === null)
      result[key] = record[key] as string | null;
  }
  if (record.notes !== undefined) result.notes = asRecord(record.notes);
  return result;
}

function providerOf(row: typeof llmProviders.$inferSelect): LlmProviderRecord {
  return {
    id: row.id,
    scope: row.scope === "org" ? "org" : "platform",
    orgId: row.orgId,
    name: row.name,
    kind: row.kind === "anthropic" ? "anthropic" : "openai_compatible",
    baseUrl: row.baseUrl,
    status: row.status === "disabled" ? "disabled" : "active",
    capabilities: asRecord(row.capabilities),
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function credentialOf(row: typeof llmCredentials.$inferSelect): LlmCredentialRecord {
  return {
    id: row.id,
    providerId: row.providerId,
    scope: row.scope === "org" ? "org" : "platform",
    orgId: row.orgId,
    label: row.label,
    vaultPath: row.vaultPath,
    vaultKey: row.vaultKey,
    funding: row.funding === "platform" ? "platform" : "tenant",
    status:
      row.status === "revoked" ? "revoked" : row.status === "disabled" ? "disabled" : "active",
    trial: row.trial,
    expiresAt: row.expiresAt,
    modelAllowlist: asModelRefs(row.modelAllowlist),
    defaultModel: asModelRef(row.defaultModel),
    limits: asLimits(row.limits),
    governance: asGovernance(row.governance),
    last4: row.last4,
    createdBy: row.createdBy,
    updatedBy: row.updatedBy,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function modelOf(row: typeof llmModels.$inferSelect): LlmModelRecord {
  return {
    id: row.id,
    providerId: row.providerId,
    modelId: row.modelId,
    displayName: row.displayName,
    source: row.source === "manual" ? "manual" : "fetched",
    available: row.available,
    lastSeenAt: row.lastSeenAt,
    metadata: asRecord(row.metadata),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function platformPolicyOf(row: typeof platformPolicy.$inferSelect): PlatformPolicyRecord {
  return {
    id: row.id,
    defaultModel: asModelRef(row.defaultModel),
    defaultCredentialId: row.defaultCredentialId,
    allowedModels: asModelRefs(row.allowedModels),
    allowedProviders: asStringArray(row.allowedProviders),
    limitDefaults: asLimits(row.limitDefaults),
    hardCaps: asLimits(row.hardCaps),
    userDefaults: asLimits(row.userDefaults),
    alertThresholds: asAlertThresholds(row.alertThresholds),
    updatedBy: row.updatedBy,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function platformOrgPolicyOf(row: typeof platformOrgPolicy.$inferSelect): PlatformOrgPolicyRecord {
  return {
    id: row.id,
    orgId: row.orgId,
    enabled: row.enabled,
    fundingOverride:
      row.fundingOverride === "platform" || row.fundingOverride === "tenant"
        ? row.fundingOverride
        : null,
    defaultModel: asModelRef(row.defaultModel),
    allowedModels: asModelRefs(row.allowedModels),
    allowedProviders: asStringArray(row.allowedProviders),
    limits: asLimits(row.limits),
    userLimits: asUserLimits(row.userLimits),
    credentialIds: asStringArray(row.credentialIds),
    trialEnd: row.trialEnd,
    reason: row.reason,
    expiresAt: row.expiresAt,
    alertThresholds: asAlertThresholds(row.alertThresholds),
    updatedBy: row.updatedBy,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function orgPolicyOf(row: typeof orgPolicy.$inferSelect): OrgPolicyRecord {
  return {
    id: row.id,
    orgId: row.orgId,
    defaultModel: asModelRef(row.defaultModel),
    allowedModels: asModelRefs(row.allowedModels),
    limits: asLimits(row.limits),
    defaultCredentialId: row.defaultCredentialId,
    defaultCredentialPerProvider: asStringRecord(row.defaultCredentialPerProvider),
    userDefaults: asLimits(row.userDefaults),
    agentTypeOverrides: asScopedMap(row.agentTypeOverrides),
    channelOverrides: asScopedMap(row.channelOverrides),
    allowPlatformFallback: row.allowPlatformFallback,
    alertThresholds: asAlertThresholds(row.alertThresholds),
    updatedBy: row.updatedBy,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function memberPolicyOf(row: typeof orgMemberPolicy.$inferSelect): OrgMemberPolicyRecord {
  return {
    id: row.id,
    orgId: row.orgId,
    userId: row.userId,
    limits: asLimits(row.limits),
    allowedModels: asModelRefs(row.allowedModels),
    defaultModel: asModelRef(row.defaultModel),
    defaultCredentialId: row.defaultCredentialId,
    updatedBy: row.updatedBy,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function usageOf(row: typeof llmUsage.$inferSelect): LlmUsageRecord {
  return {
    id: row.id,
    orgId: row.orgId,
    userId: row.userId,
    agentType: row.agentType,
    runId: row.runId,
    taskId: row.taskId,
    credentialId: row.credentialId,
    providerId: row.providerId,
    funding: row.funding === "platform" ? "platform" : "tenant",
    model: row.model,
    tokensIn: row.tokensIn,
    tokensOut: row.tokensOut,
    tokensTotal: row.tokensTotal,
    period: row.period,
    createdAt: row.createdAt,
  };
}

function usageConditions(filter: LlmUsageFilter) {
  const conditions = [eq(llmUsage.orgId, filter.orgId)];
  if (filter.period) conditions.push(eq(llmUsage.period, filter.period));
  if (filter.from) conditions.push(gte(llmUsage.createdAt, filter.from));
  if (filter.to) conditions.push(lte(llmUsage.createdAt, filter.to));
  if (filter.userId) conditions.push(eq(llmUsage.userId, filter.userId));
  if (filter.credentialId) conditions.push(eq(llmUsage.credentialId, filter.credentialId));
  if (filter.providerId) conditions.push(eq(llmUsage.providerId, filter.providerId));
  if (filter.funding) conditions.push(eq(llmUsage.funding, filter.funding));
  if (filter.model) conditions.push(eq(llmUsage.model, filter.model));
  return conditions;
}

function groupColumn(groupBy: LlmUsageGroupBy) {
  switch (groupBy) {
    case "credential":
      return llmUsage.credentialId;
    case "user":
      return llmUsage.userId;
    case "model":
      return llmUsage.model;
    case "funding":
      return llmUsage.funding;
    case "provider":
      return llmUsage.providerId;
  }
}

export function createPostgresLlmStorage(db: Database): LlmStoragePort {
  return {
    async listProviders(filter: LlmProviderFilter) {
      const conditions = [];
      if (filter.scope) conditions.push(eq(llmProviders.scope, filter.scope));
      if (filter.orgId !== undefined) {
        conditions.push(
          filter.orgId === null ? isNull(llmProviders.orgId) : eq(llmProviders.orgId, filter.orgId),
        );
      }
      const rows = await db
        .select()
        .from(llmProviders)
        .where(conditions.length > 0 ? and(...conditions) : undefined)
        .orderBy(asc(llmProviders.name), asc(llmProviders.id));
      return rows.map(providerOf);
    },

    async getProvider(id) {
      const [row] = await db.select().from(llmProviders).where(eq(llmProviders.id, id)).limit(1);
      return row ? providerOf(row) : null;
    },

    async insertProvider(record) {
      await db.insert(llmProviders).values({
        id: record.id,
        scope: record.scope,
        orgId: record.orgId,
        name: record.name,
        kind: record.kind,
        baseUrl: record.baseUrl,
        status: record.status,
        capabilities: record.capabilities,
        createdBy: record.createdBy,
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
      });
    },

    async updateProvider(id, patch: LlmProviderPatch, at) {
      const [row] = await db
        .update(llmProviders)
        .set({
          ...(patch.name !== undefined ? { name: patch.name } : {}),
          ...(patch.kind !== undefined ? { kind: patch.kind } : {}),
          ...(patch.baseUrl !== undefined ? { baseUrl: patch.baseUrl } : {}),
          ...(patch.status !== undefined ? { status: patch.status } : {}),
          ...(patch.capabilities !== undefined ? { capabilities: patch.capabilities } : {}),
          updatedAt: at,
        })
        .where(eq(llmProviders.id, id))
        .returning();
      return row ? providerOf(row) : null;
    },

    async listCredentials(filter: LlmCredentialFilter) {
      const conditions = [];
      if (filter.scope) conditions.push(eq(llmCredentials.scope, filter.scope));
      if (filter.orgId !== undefined) {
        conditions.push(
          filter.orgId === null
            ? isNull(llmCredentials.orgId)
            : eq(llmCredentials.orgId, filter.orgId),
        );
      }
      if (filter.providerId) conditions.push(eq(llmCredentials.providerId, filter.providerId));
      if (filter.funding) conditions.push(eq(llmCredentials.funding, filter.funding));
      if (filter.status) conditions.push(eq(llmCredentials.status, filter.status));
      const rows = await db
        .select()
        .from(llmCredentials)
        .where(conditions.length > 0 ? and(...conditions) : undefined)
        .orderBy(asc(llmCredentials.createdAt), asc(llmCredentials.id));
      return rows.map(credentialOf);
    },

    async getCredential(id) {
      const [row] = await db
        .select()
        .from(llmCredentials)
        .where(eq(llmCredentials.id, id))
        .limit(1);
      return row ? credentialOf(row) : null;
    },

    async insertCredential(record) {
      await db.insert(llmCredentials).values({
        id: record.id,
        providerId: record.providerId,
        scope: record.scope,
        orgId: record.orgId,
        label: record.label,
        vaultPath: record.vaultPath,
        vaultKey: record.vaultKey,
        funding: record.funding,
        status: record.status,
        trial: record.trial,
        expiresAt: record.expiresAt,
        modelAllowlist: record.modelAllowlist,
        defaultModel: record.defaultModel,
        limits: record.limits,
        governance: record.governance,
        last4: record.last4,
        createdBy: record.createdBy,
        updatedBy: record.updatedBy,
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
      });
    },

    async updateCredential(id, patch: LlmCredentialPatch, at) {
      const [row] = await db
        .update(llmCredentials)
        .set({
          ...(patch.label !== undefined ? { label: patch.label } : {}),
          ...(patch.funding !== undefined ? { funding: patch.funding } : {}),
          ...(patch.status !== undefined ? { status: patch.status } : {}),
          ...(patch.trial !== undefined ? { trial: patch.trial } : {}),
          ...(patch.expiresAt !== undefined ? { expiresAt: patch.expiresAt } : {}),
          ...(patch.modelAllowlist !== undefined ? { modelAllowlist: patch.modelAllowlist } : {}),
          ...(patch.defaultModel !== undefined ? { defaultModel: patch.defaultModel } : {}),
          ...(patch.limits !== undefined ? { limits: patch.limits } : {}),
          ...(patch.governance !== undefined ? { governance: patch.governance } : {}),
          ...(patch.last4 !== undefined ? { last4: patch.last4 } : {}),
          ...(patch.updatedBy !== undefined ? { updatedBy: patch.updatedBy } : {}),
          updatedAt: at,
        })
        .where(eq(llmCredentials.id, id))
        .returning();
      return row ? credentialOf(row) : null;
    },

    async listModels(filter: LlmModelFilter) {
      const conditions = [];
      if (filter.providerId) conditions.push(eq(llmModels.providerId, filter.providerId));
      if (filter.providerIds) {
        if (filter.providerIds.length === 0) return [];
        conditions.push(inArray(llmModels.providerId, [...filter.providerIds]));
      }
      if (filter.available !== undefined)
        conditions.push(eq(llmModels.available, filter.available));
      const rows = await db
        .select()
        .from(llmModels)
        .where(conditions.length > 0 ? and(...conditions) : undefined)
        .orderBy(asc(llmModels.modelId), asc(llmModels.id));
      return rows.map(modelOf);
    },

    async getModel(providerId, modelId) {
      const [row] = await db
        .select()
        .from(llmModels)
        .where(and(eq(llmModels.providerId, providerId), eq(llmModels.modelId, modelId)))
        .limit(1);
      return row ? modelOf(row) : null;
    },

    async upsertModel(input: LlmModelUpsertInput) {
      const [row] = await db
        .insert(llmModels)
        .values({
          providerId: input.providerId,
          modelId: input.modelId,
          displayName: input.displayName,
          source: input.source,
          available: input.available,
          lastSeenAt: input.lastSeenAt,
          metadata: input.metadata,
          createdAt: input.at,
          updatedAt: input.at,
        })
        .onConflictDoUpdate({
          target: [llmModels.providerId, llmModels.modelId],
          set: {
            displayName: input.displayName,
            source: input.source,
            available: input.available,
            lastSeenAt: input.lastSeenAt,
            metadata: input.metadata,
            updatedAt: input.at,
          },
        })
        .returning();
      return modelOf(row!);
    },

    async applyModelFetch(providerId: string, models: readonly FetchedModelInput[], at: Date) {
      const existing = (
        await db.select().from(llmModels).where(eq(llmModels.providerId, providerId))
      ).map(modelOf);
      const existingByModelId = new Map(existing.map((row) => [row.modelId, row]));
      const fetchedIds = models.map((entry) => entry.modelId);
      for (const entry of models) {
        const prior = existingByModelId.get(entry.modelId);
        if (prior) {
          await db
            .update(llmModels)
            .set({
              displayName: entry.displayName ?? prior.displayName,
              available: true,
              lastSeenAt: at,
              metadata: { ...prior.metadata, ...(entry.metadata ?? {}) },
              updatedAt: at,
            })
            .where(eq(llmModels.id, prior.id));
        } else {
          await db.insert(llmModels).values({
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
      let markedUnavailable = 0;
      const staleConditions = [
        eq(llmModels.providerId, providerId),
        eq(llmModels.source, "fetched"),
        eq(llmModels.available, true),
      ];
      if (fetchedIds.length > 0) staleConditions.push(notInArray(llmModels.modelId, fetchedIds));
      const stale = await db
        .update(llmModels)
        .set({ available: false, updatedAt: at })
        .where(and(...staleConditions))
        .returning({ id: llmModels.id });
      markedUnavailable = stale.length;
      const rows = await db
        .select()
        .from(llmModels)
        .where(eq(llmModels.providerId, providerId))
        .orderBy(asc(llmModels.modelId));
      return { models: rows.map(modelOf), markedUnavailable };
    },

    async setModelAvailable(providerId, modelId, available, at) {
      const [row] = await db
        .update(llmModels)
        .set({ available, updatedAt: at })
        .where(and(eq(llmModels.providerId, providerId), eq(llmModels.modelId, modelId)))
        .returning();
      return row ? modelOf(row) : null;
    },

    async getPlatformPolicy() {
      const [row] = await db
        .select()
        .from(platformPolicy)
        .where(eq(platformPolicy.id, PLATFORM_POLICY_ID))
        .limit(1);
      return row ? platformPolicyOf(row) : null;
    },

    async upsertPlatformPolicy(write: PlatformPolicyWrite, at: Date) {
      const [row] = await db
        .insert(platformPolicy)
        .values({
          id: PLATFORM_POLICY_ID,
          defaultModel: write.defaultModel,
          defaultCredentialId: write.defaultCredentialId,
          allowedModels: write.allowedModels,
          allowedProviders: write.allowedProviders,
          limitDefaults: write.limitDefaults,
          hardCaps: write.hardCaps,
          userDefaults: write.userDefaults,
          alertThresholds: write.alertThresholds,
          updatedBy: write.updatedBy,
          createdAt: at,
          updatedAt: at,
        })
        .onConflictDoUpdate({
          target: platformPolicy.id,
          set: {
            defaultModel: write.defaultModel,
            defaultCredentialId: write.defaultCredentialId,
            allowedModels: write.allowedModels,
            allowedProviders: write.allowedProviders,
            limitDefaults: write.limitDefaults,
            hardCaps: write.hardCaps,
            userDefaults: write.userDefaults,
            alertThresholds: write.alertThresholds,
            updatedBy: write.updatedBy,
            updatedAt: at,
          },
        })
        .returning();
      return platformPolicyOf(row!);
    },

    async getPlatformOrgPolicy(orgId) {
      const [row] = await db
        .select()
        .from(platformOrgPolicy)
        .where(eq(platformOrgPolicy.orgId, orgId))
        .limit(1);
      return row ? platformOrgPolicyOf(row) : null;
    },

    async upsertPlatformOrgPolicy(write: PlatformOrgPolicyWrite, at: Date) {
      const [row] = await db
        .insert(platformOrgPolicy)
        .values({
          orgId: write.orgId,
          enabled: write.enabled,
          fundingOverride: write.fundingOverride,
          defaultModel: write.defaultModel,
          allowedModels: write.allowedModels,
          allowedProviders: write.allowedProviders,
          limits: write.limits,
          userLimits: write.userLimits,
          credentialIds: write.credentialIds,
          trialEnd: write.trialEnd,
          reason: write.reason,
          expiresAt: write.expiresAt,
          alertThresholds: write.alertThresholds,
          updatedBy: write.updatedBy,
          createdAt: at,
          updatedAt: at,
        })
        .onConflictDoUpdate({
          target: platformOrgPolicy.orgId,
          set: {
            enabled: write.enabled,
            fundingOverride: write.fundingOverride,
            defaultModel: write.defaultModel,
            allowedModels: write.allowedModels,
            allowedProviders: write.allowedProviders,
            limits: write.limits,
            userLimits: write.userLimits,
            credentialIds: write.credentialIds,
            trialEnd: write.trialEnd,
            reason: write.reason,
            expiresAt: write.expiresAt,
            alertThresholds: write.alertThresholds,
            updatedBy: write.updatedBy,
            updatedAt: at,
          },
        })
        .returning();
      return platformOrgPolicyOf(row!);
    },

    async getOrgPolicy(orgId) {
      const [row] = await db.select().from(orgPolicy).where(eq(orgPolicy.orgId, orgId)).limit(1);
      return row ? orgPolicyOf(row) : null;
    },

    async upsertOrgPolicy(write: OrgPolicyWrite, at: Date) {
      const [row] = await db
        .insert(orgPolicy)
        .values({
          orgId: write.orgId,
          defaultModel: write.defaultModel,
          allowedModels: write.allowedModels,
          limits: write.limits,
          defaultCredentialId: write.defaultCredentialId,
          defaultCredentialPerProvider: write.defaultCredentialPerProvider,
          userDefaults: write.userDefaults,
          agentTypeOverrides: write.agentTypeOverrides,
          channelOverrides: write.channelOverrides,
          allowPlatformFallback: write.allowPlatformFallback,
          alertThresholds: write.alertThresholds,
          updatedBy: write.updatedBy,
          createdAt: at,
          updatedAt: at,
        })
        .onConflictDoUpdate({
          target: orgPolicy.orgId,
          set: {
            defaultModel: write.defaultModel,
            allowedModels: write.allowedModels,
            limits: write.limits,
            defaultCredentialId: write.defaultCredentialId,
            defaultCredentialPerProvider: write.defaultCredentialPerProvider,
            userDefaults: write.userDefaults,
            agentTypeOverrides: write.agentTypeOverrides,
            channelOverrides: write.channelOverrides,
            allowPlatformFallback: write.allowPlatformFallback,
            alertThresholds: write.alertThresholds,
            updatedBy: write.updatedBy,
            updatedAt: at,
          },
        })
        .returning();
      return orgPolicyOf(row!);
    },

    async getOrgMemberPolicy(orgId, userId) {
      const [row] = await db
        .select()
        .from(orgMemberPolicy)
        .where(and(eq(orgMemberPolicy.orgId, orgId), eq(orgMemberPolicy.userId, userId)))
        .limit(1);
      return row ? memberPolicyOf(row) : null;
    },

    async upsertOrgMemberPolicy(write: OrgMemberPolicyWrite, at: Date) {
      const [row] = await db
        .insert(orgMemberPolicy)
        .values({
          orgId: write.orgId,
          userId: write.userId,
          limits: write.limits,
          allowedModels: write.allowedModels,
          defaultModel: write.defaultModel,
          defaultCredentialId: write.defaultCredentialId,
          updatedBy: write.updatedBy,
          createdAt: at,
          updatedAt: at,
        })
        .onConflictDoUpdate({
          target: [orgMemberPolicy.orgId, orgMemberPolicy.userId],
          set: {
            limits: write.limits,
            allowedModels: write.allowedModels,
            defaultModel: write.defaultModel,
            defaultCredentialId: write.defaultCredentialId,
            updatedBy: write.updatedBy,
            updatedAt: at,
          },
        })
        .returning();
      return memberPolicyOf(row!);
    },

    async listOrgMemberPolicies(orgId) {
      const rows = await db
        .select()
        .from(orgMemberPolicy)
        .where(eq(orgMemberPolicy.orgId, orgId))
        .orderBy(asc(orgMemberPolicy.userId));
      return rows.map(memberPolicyOf);
    },

    async listUsage(filter: LlmUsageFilter) {
      const rows = await db
        .select()
        .from(llmUsage)
        .where(and(...usageConditions(filter)))
        .orderBy(desc(llmUsage.createdAt), desc(llmUsage.id))
        .limit(Math.min(2000, Math.max(1, filter.limit ?? 500)));
      return rows.map(usageOf);
    },

    async sumUsage(filter: LlmUsageFilter): Promise<LlmUsageSum> {
      const [row] = await db
        .select({
          tokensIn: sql<number>`coalesce(sum(${llmUsage.tokensIn}), 0)::int`,
          tokensOut: sql<number>`coalesce(sum(${llmUsage.tokensOut}), 0)::int`,
          tokensTotal: sql<number>`coalesce(sum(${llmUsage.tokensTotal}), 0)::int`,
          runs: sql<number>`count(*)::int`,
        })
        .from(llmUsage)
        .where(and(...usageConditions(filter)));
      return {
        tokensIn: Number(row?.tokensIn ?? 0),
        tokensOut: Number(row?.tokensOut ?? 0),
        tokensTotal: Number(row?.tokensTotal ?? 0),
        runs: Number(row?.runs ?? 0),
      };
    },

    async aggregateUsage(
      filter: LlmUsageFilter,
      groupBy: LlmUsageGroupBy,
    ): Promise<LlmUsageBucketRow[]> {
      const column = groupColumn(groupBy);
      const rows = await db
        .select({
          key: column,
          tokensIn: sql<number>`coalesce(sum(${llmUsage.tokensIn}), 0)::int`,
          tokensOut: sql<number>`coalesce(sum(${llmUsage.tokensOut}), 0)::int`,
          tokensTotal: sql<number>`coalesce(sum(${llmUsage.tokensTotal}), 0)::int`,
          runs: sql<number>`count(*)::int`,
        })
        .from(llmUsage)
        .where(and(...usageConditions(filter)))
        .groupBy(column)
        .orderBy(desc(sql`coalesce(sum(${llmUsage.tokensTotal}), 0)`));
      return rows.map((row) => ({
        key: row.key === null || row.key === undefined ? null : String(row.key),
        tokensIn: Number(row.tokensIn),
        tokensOut: Number(row.tokensOut),
        tokensTotal: Number(row.tokensTotal),
        runs: Number(row.runs),
      }));
    },

    async insertUsage(record: LlmUsageInsert) {
      const [row] = await db
        .insert(llmUsage)
        .values({
          ...(record.id ? { id: record.id } : {}),
          orgId: record.orgId,
          userId: record.userId,
          agentType: record.agentType,
          runId: record.runId,
          taskId: record.taskId,
          credentialId: record.credentialId,
          providerId: record.providerId,
          funding: record.funding,
          model: record.model,
          tokensIn: record.tokensIn,
          tokensOut: record.tokensOut,
          tokensTotal: record.tokensTotal,
          period: record.period,
          createdAt: record.createdAt,
        })
        .returning();
      return usageOf(row!);
    },
  };
}
