import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

/**
 * The LLM provider/key/model/policy/usage tables (RFC-LLM-PROVIDER-KEYS-MODELS-AND-LIMITS §5).
 *
 * Naming follows `CONTEXT.md`: every org-scoped row says `org_id`; `tenant` appears only as the
 * `tenant` value of `funding` (the org pays with its own key) and as the legacy `tenant_*` names
 * elsewhere in the schema. A secret is never stored here: `llm_credentials.vault_path` is a Vault
 * reference and `last4` is the only key material a response can expose.
 *
 * Closed vocabularies are text + CHECK rather than Postgres enums so a policy/status clearly named
 * in one table reads the same in another and a migration never has to ALTER TYPE.
 */

export const llmProviders = pgTable(
  "llm_providers",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    scope: text("scope").notNull(),
    orgId: text("org_id"),
    name: text("name").notNull(),
    kind: text("kind").notNull(),
    baseUrl: text("base_url"),
    status: text("status").notNull().default("active"),
    capabilities: jsonb("capabilities").notNull().default({}),
    createdBy: text("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("llm_providers_scope_org_idx").on(t.scope, t.orgId),
    uniqueIndex("llm_providers_platform_name_unique")
      .on(t.name)
      .where(sql`${t.orgId} is null`),
    uniqueIndex("llm_providers_org_name_unique")
      .on(t.orgId, t.name)
      .where(sql`${t.orgId} is not null`),
    // L116 review P2: provider names are unique case-insensitively per scope. The older
    // case-sensitive indexes stay for now (they are subsumed by these; dropping them is a separate
    // cleanup). The 0035 migration dedupes existing case-variant names before building these
    // concurrently.
    uniqueIndex("llm_providers_platform_name_ci_unique")
      .on(sql`lower(${t.name})`)
      .where(sql`${t.orgId} is null`),
    uniqueIndex("llm_providers_org_name_ci_unique")
      .on(t.orgId, sql`lower(${t.name})`)
      .where(sql`${t.orgId} is not null`),
    check(
      "llm_providers_scope_check",
      sql`(${t.scope} = 'platform' AND ${t.orgId} IS NULL) OR (${t.scope} = 'org' AND ${t.orgId} IS NOT NULL)`,
    ),
    check("llm_providers_kind_check", sql`${t.kind} IN ('openai_compatible', 'anthropic')`),
    check("llm_providers_status_check", sql`${t.status} IN ('active', 'disabled')`),
  ],
);

export const llmCredentials = pgTable(
  "llm_credentials",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    providerId: uuid("provider_id")
      .notNull()
      .references(() => llmProviders.id, { onDelete: "restrict" }),
    scope: text("scope").notNull(),
    orgId: text("org_id"),
    label: text("label").notNull(),
    /** Immutable Vault reference: platform `noname/platform/llm/<id>`, org `noname/orgs/<org>/llm/<id>`. */
    vaultPath: text("vault_path").notNull(),
    vaultKey: text("vault_key").notNull().default("apiKey"),
    funding: text("funding").notNull(),
    status: text("status").notNull().default("active"),
    trial: boolean("trial").notNull().default(false),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    modelAllowlist: jsonb("model_allowlist"),
    defaultModel: jsonb("default_model"),
    limits: jsonb("limits").notNull().default({}),
    /** Platform-controlled read metadata: status timestamps/actors, disabled reason, notes. */
    governance: jsonb("governance").notNull().default({}),
    /** Last four characters of the key for identification only; never the secret itself. */
    last4: text("last4"),
    createdBy: text("created_by"),
    updatedBy: text("updated_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("llm_credentials_vault_path_unique").on(t.vaultPath),
    index("llm_credentials_scope_org_idx").on(t.scope, t.orgId),
    index("llm_credentials_provider_idx").on(t.providerId),
    index("llm_credentials_org_funding_status_idx").on(t.orgId, t.funding, t.status),
    check(
      "llm_credentials_scope_check",
      sql`(${t.scope} = 'platform' AND ${t.orgId} IS NULL) OR (${t.scope} = 'org' AND ${t.orgId} IS NOT NULL)`,
    ),
    check("llm_credentials_funding_check", sql`${t.funding} IN ('platform', 'tenant')`),
    check("llm_credentials_status_check", sql`${t.status} IN ('active', 'disabled', 'revoked')`),
  ],
);

export const llmModels = pgTable(
  "llm_models",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    providerId: uuid("provider_id")
      .notNull()
      .references(() => llmProviders.id, { onDelete: "cascade" }),
    modelId: text("model_id").notNull(),
    displayName: text("display_name"),
    source: text("source").notNull().default("fetched"),
    available: boolean("available").notNull().default(true),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
    metadata: jsonb("metadata").notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("llm_models_provider_model_unique").on(t.providerId, t.modelId),
    index("llm_models_provider_available_idx").on(t.providerId, t.available),
    check("llm_models_source_check", sql`${t.source} IN ('fetched', 'manual')`),
  ],
);

/** One platform policy row. `hardCaps` cannot be exceeded by any override; `defaults` apply when unset. */
export const platformPolicy = pgTable(
  "platform_policy",
  {
    id: text("id").primaryKey().default("default"),
    defaultModel: jsonb("default_model"),
    defaultCredentialId: uuid("default_credential_id"),
    allowedModels: jsonb("allowed_models"),
    allowedProviders: jsonb("allowed_providers"),
    limitDefaults: jsonb("limit_defaults").notNull().default({}),
    hardCaps: jsonb("hard_caps").notNull().default({}),
    userDefaults: jsonb("user_defaults").notNull().default({}),
    alertThresholds: jsonb("alert_thresholds"),
    updatedBy: text("updated_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check("platform_policy_singleton_check", sql`${t.id} = 'default'`)],
);

/** Platform → one org: enable/disable platform funding, curated models/credentials, limits or trial grant. */
export const platformOrgPolicy = pgTable(
  "platform_org_policy",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: text("org_id").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    fundingOverride: text("funding_override"),
    defaultModel: jsonb("default_model"),
    allowedModels: jsonb("allowed_models"),
    allowedProviders: jsonb("allowed_providers"),
    limits: jsonb("limits").notNull().default({}),
    userLimits: jsonb("user_limits").notNull().default({}),
    credentialIds: jsonb("credential_ids"),
    trialEnd: timestamp("trial_end", { withTimezone: true }),
    reason: text("reason"),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    alertThresholds: jsonb("alert_thresholds"),
    updatedBy: text("updated_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("platform_org_policy_org_unique").on(t.orgId),
    index("platform_org_policy_expires_idx").on(t.expiresAt),
    check(
      "platform_org_policy_funding_check",
      sql`${t.fundingOverride} IS NULL OR ${t.fundingOverride} IN ('platform', 'tenant')`,
    ),
  ],
);

/** Org policy: default model, allowlist, caps, per-provider default credentials, team/channel narrowings. */
export const orgPolicy = pgTable(
  "org_policy",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: text("org_id").notNull(),
    defaultModel: jsonb("default_model"),
    allowedModels: jsonb("allowed_models"),
    limits: jsonb("limits").notNull().default({}),
    defaultCredentialId: uuid("default_credential_id"),
    defaultCredentialPerProvider: jsonb("default_credential_per_provider").notNull().default({}),
    userDefaults: jsonb("user_defaults").notNull().default({}),
    agentTypeOverrides: jsonb("agent_type_overrides").notNull().default({}),
    channelOverrides: jsonb("channel_overrides").notNull().default({}),
    allowPlatformFallback: boolean("allow_platform_fallback").notNull().default(false),
    alertThresholds: jsonb("alert_thresholds"),
    updatedBy: text("updated_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("org_policy_org_unique").on(t.orgId)],
);

/** Org + user narrowing: the most specific policy layer; can only narrow, never widen. */
export const orgMemberPolicy = pgTable(
  "org_member_policy",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: text("org_id").notNull(),
    userId: text("user_id").notNull(),
    limits: jsonb("limits").notNull().default({}),
    allowedModels: jsonb("allowed_models"),
    defaultModel: jsonb("default_model"),
    defaultCredentialId: uuid("default_credential_id"),
    updatedBy: text("updated_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("org_member_policy_org_user_unique").on(t.orgId, t.userId),
    index("org_member_policy_org_idx").on(t.orgId),
  ],
);

/**
 * One row per committed provider attempt (RFC §5.4). Starts at migration 0024: no backfill from
 * `agent_tasks`; monthly caps count only rows here. `run_id`/`task_id` are opaque attribution strings;
 * the table is read only by the `llm` domain (the cross-domain aggregate indexes live here).
 */
export const llmUsage = pgTable(
  "llm_usage",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: text("org_id").notNull(),
    userId: text("user_id"),
    agentType: text("agent_type"),
    runId: text("run_id"),
    taskId: text("task_id"),
    credentialId: uuid("credential_id"),
    providerId: uuid("provider_id"),
    funding: text("funding").notNull(),
    model: text("model").notNull(),
    tokensIn: integer("tokens_in").notNull().default(0),
    tokensOut: integer("tokens_out").notNull().default(0),
    tokensTotal: integer("tokens_total").notNull().default(0),
    period: text("period").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // Monthly caps: org total, org+credential, credential, org+user, org+funding, org+model.
    index("llm_usage_org_period_idx").on(t.orgId, t.period),
    index("llm_usage_org_credential_period_idx").on(t.orgId, t.credentialId, t.period),
    index("llm_usage_credential_period_idx").on(t.credentialId, t.period),
    index("llm_usage_org_user_period_idx").on(t.orgId, t.userId, t.period),
    index("llm_usage_org_funding_period_idx").on(t.orgId, t.funding, t.period),
    index("llm_usage_org_model_period_idx").on(t.orgId, t.model, t.period),
    index("llm_usage_org_provider_period_idx").on(t.orgId, t.providerId, t.period),
    // Attribution lookups: "what did this run/task spend".
    index("llm_usage_run_idx").on(t.runId),
    index("llm_usage_task_idx").on(t.taskId),
    index("llm_usage_org_created_idx").on(t.orgId, t.createdAt),
    check("llm_usage_funding_check", sql`${t.funding} IN ('platform', 'tenant')`),
    check(
      "llm_usage_tokens_check",
      sql`${t.tokensIn} >= 0 AND ${t.tokensOut} >= 0 AND ${t.tokensTotal} >= 0`,
    ),
    check("llm_usage_period_check", sql`${t.period} ~ '^[0-9]{4}-[0-9]{2}$'`),
  ],
);
