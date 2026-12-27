import { and, asc, desc, eq, getTableColumns, gte, inArray, isNull, lte, sql } from "drizzle-orm";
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
import { llmError } from "../errors";
import { isUuidText } from "../ids";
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
  LlmUsagePageQuery,
  LlmUsagePageRow,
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
import {
  parseAlertThresholdsJson,
  parseLimitsJson,
  parseLimitsMapJson,
  parseModelRefJson,
  parseModelRefListJson,
  parseScopedPolicyMapJson,
  parseStringListJson,
  parseStringMapJson,
} from "./policy-json";
import { throwProviderNameConflict } from "./provider-name-conflict";

/**
 * Drizzle adapter for the `llm` storage port. Every query is scoped by `org_id` (or platform scope)
 * in SQL; no other domain reads these tables directly.
 */

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** postgres-js returns a RowList (array-like); drizzle's `execute` surfaces it directly. */
function rawRows(result: unknown): Record<string, unknown>[] {
  if (Array.isArray(result)) return result as Record<string, unknown>[];
  const rows = (result as { rows?: unknown }).rows;
  return Array.isArray(rows) ? (rows as Record<string, unknown>[]) : [];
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
    // Fail closed: a malformed stored policy/allowlist raises LLM_SCHEMA_INVALID, never null (= all).
    modelAllowlist: parseModelRefListJson(row.modelAllowlist, "llm_credentials.model_allowlist"),
    defaultModel: parseModelRefJson(row.defaultModel, "llm_credentials.default_model"),
    limits: parseLimitsJson(row.limits, "llm_credentials.limits"),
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
    defaultModel: parseModelRefJson(row.defaultModel, "platform_policy.default_model"),
    defaultCredentialId: row.defaultCredentialId,
    allowedModels: parseModelRefListJson(row.allowedModels, "platform_policy.allowed_models"),
    allowedProviders: parseStringListJson(
      row.allowedProviders,
      "platform_policy.allowed_providers",
    ),
    limitDefaults: parseLimitsJson(row.limitDefaults, "platform_policy.limit_defaults"),
    hardCaps: parseLimitsJson(row.hardCaps, "platform_policy.hard_caps"),
    userDefaults: parseLimitsJson(row.userDefaults, "platform_policy.user_defaults"),
    alertThresholds: parseAlertThresholdsJson(
      row.alertThresholds,
      "platform_policy.alert_thresholds",
    ),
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
    defaultModel: parseModelRefJson(row.defaultModel, "platform_org_policy.default_model"),
    allowedModels: parseModelRefListJson(row.allowedModels, "platform_org_policy.allowed_models"),
    allowedProviders: parseStringListJson(
      row.allowedProviders,
      "platform_org_policy.allowed_providers",
    ),
    limits: parseLimitsJson(row.limits, "platform_org_policy.limits"),
    userLimits: parseLimitsMapJson(row.userLimits, "platform_org_policy.user_limits"),
    credentialIds: parseStringListJson(row.credentialIds, "platform_org_policy.credential_ids"),
    trialEnd: row.trialEnd,
    reason: row.reason,
    expiresAt: row.expiresAt,
    alertThresholds: parseAlertThresholdsJson(
      row.alertThresholds,
      "platform_org_policy.alert_thresholds",
    ),
    updatedBy: row.updatedBy,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function orgPolicyOf(row: typeof orgPolicy.$inferSelect): OrgPolicyRecord {
  return {
    id: row.id,
    orgId: row.orgId,
    defaultModel: parseModelRefJson(row.defaultModel, "org_policy.default_model"),
    allowedModels: parseModelRefListJson(row.allowedModels, "org_policy.allowed_models"),
    limits: parseLimitsJson(row.limits, "org_policy.limits"),
    defaultCredentialId: row.defaultCredentialId,
    defaultCredentialPerProvider: parseStringMapJson(
      row.defaultCredentialPerProvider,
      "org_policy.default_credential_per_provider",
    ),
    userDefaults: parseLimitsJson(row.userDefaults, "org_policy.user_defaults"),
    agentTypeOverrides: parseScopedPolicyMapJson(
      row.agentTypeOverrides,
      "org_policy.agent_type_overrides",
    ),
    channelOverrides: parseScopedPolicyMapJson(
      row.channelOverrides,
      "org_policy.channel_overrides",
    ),
    allowPlatformFallback: row.allowPlatformFallback,
    alertThresholds: parseAlertThresholdsJson(row.alertThresholds, "org_policy.alert_thresholds"),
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
    limits: parseLimitsJson(row.limits, "org_member_policy.limits"),
    allowedModels: parseModelRefListJson(row.allowedModels, "org_member_policy.allowed_models"),
    defaultModel: parseModelRefJson(row.defaultModel, "org_member_policy.default_model"),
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
  assertUsageUuidFilters(filter);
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

/**
 * Usage filters name Postgres `uuid` columns (`credential_id`, `provider_id`). A non-UUID filter
 * value cannot match a row and would raise SQLSTATE 22P02 on the wire; answer a typed 400
 * (`LLM_INVALID_SELECTION`) at the adapter boundary instead of a 500. The HTTP layer also
 * shape-checks these filters, so both edges agree.
 */
export function assertUsageUuidFilters(
  filter: Pick<LlmUsageFilter, "credentialId" | "providerId">,
): void {
  if (filter.credentialId !== undefined && !isUuidText(filter.credentialId)) {
    throw llmError("LLM_INVALID_SELECTION", "usage credentialId filter must be a UUID", {
      field: "credentialId",
    });
  }
  if (filter.providerId !== undefined && !isUuidText(filter.providerId)) {
    throw llmError("LLM_INVALID_SELECTION", "usage providerId filter must be a UUID", {
      field: "providerId",
    });
  }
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
      // `llm_providers.id` is a uuid column: a non-UUID path id cannot match a row and is a typed
      // not-found (404 at the service), never a Postgres 22P02 → 500.
      if (!isUuidText(id)) return null;
      const [row] = await db.select().from(llmProviders).where(eq(llmProviders.id, id)).limit(1);
      return row ? providerOf(row) : null;
    },

    async insertProvider(record) {
      try {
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
      } catch (cause) {
        throwProviderNameConflict(cause);
      }
    },

    async updateProvider(id, patch: LlmProviderPatch, at) {
      try {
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
      } catch (cause) {
        throwProviderNameConflict(cause);
      }
    },

    async insertProviderSetup(write) {
      // L116 guided setup: the provider row, its first platform credential and the selected
      // fetched models are one unit. `db.transaction` commits all three on success and rolls back
      // every row when any insert fails, so a provider never exists without its key/model rows.
      try {
        return await db.transaction(async (tx) => {
          const [providerRow] = await tx
            .insert(llmProviders)
            .values({
              id: write.provider.id,
              scope: write.provider.scope,
              orgId: write.provider.orgId,
              name: write.provider.name,
              kind: write.provider.kind,
              baseUrl: write.provider.baseUrl,
              status: write.provider.status,
              capabilities: write.provider.capabilities,
              createdBy: write.provider.createdBy,
              createdAt: write.provider.createdAt,
              updatedAt: write.provider.updatedAt,
            })
            .returning();
          const [credentialRow] = await tx
            .insert(llmCredentials)
            .values({
              id: write.credential.id,
              providerId: write.credential.providerId,
              scope: write.credential.scope,
              orgId: write.credential.orgId,
              label: write.credential.label,
              vaultPath: write.credential.vaultPath,
              vaultKey: write.credential.vaultKey,
              funding: write.credential.funding,
              status: write.credential.status,
              trial: write.credential.trial,
              expiresAt: write.credential.expiresAt,
              modelAllowlist: write.credential.modelAllowlist,
              defaultModel: write.credential.defaultModel,
              limits: write.credential.limits,
              governance: write.credential.governance,
              last4: write.credential.last4,
              createdBy: write.credential.createdBy,
              updatedBy: write.credential.updatedBy,
              createdAt: write.credential.createdAt,
              updatedAt: write.credential.updatedAt,
            })
            .returning();
          const modelRows =
            write.models.length === 0
              ? []
              : await tx
                  .insert(llmModels)
                  .values(
                    write.models.map((entry) => ({
                      providerId: write.provider.id,
                      modelId: entry.modelId,
                      displayName: entry.displayName ?? null,
                      source: entry.source,
                      available: true,
                      lastSeenAt: entry.source === "fetched" ? write.at : null,
                      metadata: entry.metadata ?? {},
                      createdAt: write.at,
                      updatedAt: write.at,
                    })),
                  )
                  .returning();
          return {
            provider: providerOf(providerRow!),
            credential: credentialOf(credentialRow!),
            models: modelRows
              .map(modelOf)
              .sort((a, b) => a.modelId.localeCompare(b.modelId) || a.id.localeCompare(b.id)),
          };
        });
      } catch (cause) {
        throwProviderNameConflict(cause);
      }
    },

    async insertCredentialSetup(write) {
      // L119 Add key: the new credential and the selected model rows are one unit. Fetched rows
      // follow the D-039 merge (refresh only existing fetched rows, never re-enable a disabled row,
      // never touch manual rows); manual rows are insert-only. Any failure rolls the credential and
      // every model change back together; no provider row is written.
      return await db.transaction(async (tx) => {
        const [credentialRow] = await tx
          .insert(llmCredentials)
          .values({
            id: write.credential.id,
            providerId: write.credential.providerId,
            scope: write.credential.scope,
            orgId: write.credential.orgId,
            label: write.credential.label,
            vaultPath: write.credential.vaultPath,
            vaultKey: write.credential.vaultKey,
            funding: write.credential.funding,
            status: write.credential.status,
            trial: write.credential.trial,
            expiresAt: write.credential.expiresAt,
            modelAllowlist: write.credential.modelAllowlist,
            defaultModel: write.credential.defaultModel,
            limits: write.credential.limits,
            governance: write.credential.governance,
            last4: write.credential.last4,
            createdBy: write.credential.createdBy,
            updatedBy: write.credential.updatedBy,
            createdAt: write.credential.createdAt,
            updatedAt: write.credential.updatedAt,
          })
          .returning();
        const fetched = write.models.filter((entry) => entry.source === "fetched");
        const manual = write.models.filter((entry) => entry.source === "manual");
        if (fetched.length > 0) {
          await tx
            .insert(llmModels)
            .values(
              fetched.map((entry) => ({
                providerId: write.providerId,
                modelId: entry.modelId,
                displayName: entry.displayName ?? null,
                source: "fetched" as const,
                available: true,
                lastSeenAt: write.at,
                metadata: entry.metadata ?? {},
                createdAt: write.at,
                updatedAt: write.at,
              })),
            )
            .onConflictDoUpdate({
              target: [llmModels.providerId, llmModels.modelId],
              set: {
                displayName: sql`coalesce(excluded.display_name, ${llmModels.displayName})`,
                lastSeenAt: write.at,
                metadata: sql`${llmModels.metadata} || excluded.metadata`,
                updatedAt: write.at,
              },
              setWhere: eq(llmModels.source, "fetched"),
            });
        }
        if (manual.length > 0) {
          await tx
            .insert(llmModels)
            .values(
              manual.map((entry) => ({
                providerId: write.providerId,
                modelId: entry.modelId,
                displayName: entry.displayName ?? null,
                source: "manual" as const,
                available: true,
                lastSeenAt: null,
                metadata: entry.metadata ?? {},
                createdAt: write.at,
                updatedAt: write.at,
              })),
            )
            .onConflictDoNothing({ target: [llmModels.providerId, llmModels.modelId] });
        }
        const selectedIds = write.models.map((entry) => entry.modelId);
        const modelRows =
          selectedIds.length === 0
            ? []
            : await tx
                .select()
                .from(llmModels)
                .where(
                  and(
                    eq(llmModels.providerId, write.providerId),
                    inArray(llmModels.modelId, selectedIds),
                  ),
                )
                .orderBy(asc(llmModels.modelId), asc(llmModels.id));
        return { credential: credentialOf(credentialRow!), models: modelRows.map(modelOf) };
      });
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
      // Same guard as `getProvider`: a non-UUID id (path, policy default, curated credential id)
      // is "not found", not a 22P02 cast failure.
      if (!isUuidText(id)) return null;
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
      // D-044: ONE data-modifying statement upserts every fetched row and marks vanished fetched
      // rows unavailable atomically. No transaction wrapper is needed, so `check:surface`'s
      // transactions-in-adapters budget stays untouched. The CTEs share one snapshot; the response
      // read below runs after the statement commits (a read, not a second write).
      // Merge rules are preserved: display name/metadata merge with the stored row (manual rows
      // stay manual), and only source='fetched' rows are marked unavailable.
      const atIso = at.toISOString();
      // jsonb_to_recordset matches JSON object keys to the declared column names **exactly**; keep
      // these snake_case keys in lockstep with the recordset below (a camelCase mismatch silently
      // yields NULL model_id and aborts the whole insert).
      const incoming = JSON.stringify(
        models.map((entry) => ({
          model_id: entry.modelId,
          display_name: entry.displayName ?? null,
          metadata: entry.metadata ?? {},
        })),
      );
      const result = await db.execute(sql`
        with incoming as (
          select model_id, display_name, metadata
          from jsonb_to_recordset(${incoming}::jsonb)
            as x(model_id text, display_name text, metadata jsonb)
        ),
        upserted as (
          insert into llm_models (
            provider_id, model_id, display_name, source, available, last_seen_at, metadata,
            created_at, updated_at
          )
          select
            ${providerId}::uuid, i.model_id, i.display_name, 'fetched', true,
            ${atIso}::timestamptz, coalesce(i.metadata, '{}'::jsonb),
            ${atIso}::timestamptz, ${atIso}::timestamptz
          from incoming i
          on conflict (provider_id, model_id) do update set
            display_name = coalesce(excluded.display_name, llm_models.display_name),
            available = true,
            last_seen_at = excluded.last_seen_at,
            metadata = llm_models.metadata || excluded.metadata,
            updated_at = excluded.updated_at
          returning id
        ),
        staled as (
          update llm_models
          set available = false, updated_at = ${atIso}::timestamptz
          where provider_id = ${providerId}::uuid
            and source = 'fetched'
            and available = true
            and model_id not in (select model_id from incoming)
          returning id
        )
        select (select count(*)::int from staled) as marked_unavailable,
               (select count(*)::int from upserted) as upserted
      `);
      const summary = rawRows(result)[0];
      const markedUnavailable = Number(summary?.marked_unavailable ?? 0);
      const rows = await db
        .select()
        .from(llmModels)
        .where(eq(llmModels.providerId, providerId))
        .orderBy(asc(llmModels.modelId));
      return { models: rows.map(modelOf), markedUnavailable };
    },

    async importFetchedModels(providerId: string, models: readonly FetchedModelInput[], at: Date) {
      // D-039: ONE data-modifying statement imports the preview-selected rows as fetched models.
      // Merge rules: a new row is available; an existing **fetched** row refreshes display name,
      // metadata and lastSeen without touching `available` (an admin-disabled row stays disabled);
      // a manual row is never touched (the conflict update is filtered to fetched rows), so source
      // is never flipped and an older manual row cannot be silently re-enabled.
      const atIso = at.toISOString();
      const incoming = JSON.stringify(
        models.map((entry) => ({
          model_id: entry.modelId,
          display_name: entry.displayName ?? null,
          metadata: entry.metadata ?? {},
        })),
      );
      await db.execute(sql`
        with incoming as (
          select model_id, display_name, metadata
          from jsonb_to_recordset(${incoming}::jsonb)
            as x(model_id text, display_name text, metadata jsonb)
        )
        insert into llm_models (
          provider_id, model_id, display_name, source, available, last_seen_at, metadata,
          created_at, updated_at
        )
        select
          ${providerId}::uuid, i.model_id, i.display_name, 'fetched', true,
          ${atIso}::timestamptz, coalesce(i.metadata, '{}'::jsonb),
          ${atIso}::timestamptz, ${atIso}::timestamptz
        from incoming i
        on conflict (provider_id, model_id) do update set
          display_name = coalesce(excluded.display_name, llm_models.display_name),
          last_seen_at = excluded.last_seen_at,
          metadata = llm_models.metadata || excluded.metadata,
          updated_at = excluded.updated_at
        where llm_models.source = 'fetched'
      `);
      const rows = await db
        .select()
        .from(llmModels)
        .where(eq(llmModels.providerId, providerId))
        .orderBy(asc(llmModels.modelId), asc(llmModels.id));
      return rows.map(modelOf);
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

    async deletePlatformOrgPolicy(orgId) {
      await db.delete(platformOrgPolicy).where(eq(platformOrgPolicy.orgId, orgId));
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

    async listUsagePage(
      filter: LlmUsageFilter,
      page: LlmUsagePageQuery,
    ): Promise<LlmUsagePageRow[]> {
      const conditions = usageConditions(filter);
      if (page.after) {
        // Keyset boundary: strictly after the last returned row in `(created_at DESC, id DESC)`.
        // The position's UTC microsecond literal is produced by the same `to_char` expression below
        // (`...Z`), parsed back as `timestamptz` — the schedules/documents cursor precedent.
        conditions.push(
          sql`(${llmUsage.createdAt}, ${llmUsage.id}) < (${page.after.at}::timestamptz, ${page.after.id}::uuid)`,
        );
      }
      const rows = await db
        .select({
          ...getTableColumns(llmUsage),
          cursorCreatedAt: sql<string>`to_char(${llmUsage.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
        })
        .from(llmUsage)
        .where(and(...conditions))
        .orderBy(desc(llmUsage.createdAt), desc(llmUsage.id))
        .limit(page.limit + 1);
      return rows.map((row) => ({ ...usageOf(row), cursorCreatedAt: row.cursorCreatedAt }));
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
