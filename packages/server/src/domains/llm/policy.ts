import type {
  LlmEffectiveAlertThresholds,
  LlmEffectiveLimits,
  LlmErrorCode,
  LlmFunding,
  LlmLimits,
  LlmModelRef,
  LlmOverrideState,
  LlmScopedPolicy,
} from "@noname/contracts";
import {
  credentialAllowlistAllows,
  credentialStateError,
  EMPTY_PLATFORM_POLICY,
  emptyOrgPolicy,
  isPlatformCredentialRecord,
  isTenantCredentialRecord,
  type LlmCredentialRecord,
  type LlmModelRecord,
  type LlmProviderRecord,
  type OrgMemberPolicyRecord,
  type OrgPolicyRecord,
  type PlatformOrgPolicyRecord,
  type PlatformPolicyRecord,
} from "./entity";
import { llmError } from "./errors";
import { type LlmPathLimits, resolveAlertThresholds, resolvePathLimits } from "./limits";

/**
 * Pure policy resolution (RFC §6.1–§6.3, §7, §8).
 *
 * Two funding paths are resolved separately because the payer decides the caps:
 *
 * ```
 * platform-funded:  platform hard caps ∩ per-org override ∩ platform defaults ∩ org policy
 *                   ∩ org member policy ∩ agent-type/channel policy ∩ credential limits
 * BYOK (tenant):    org policy ∩ org member policy ∩ agent-type/channel policy ∩ credential limits
 * ```
 *
 * Caps take the field-by-field minimum; model allowlists intersect; a default or choice outside the
 * effective set is a typed error, never a silent fallback. Platform caps, platform disables and
 * platform model curation never apply to the BYOK path. An override or trial is evaluated at
 * resolution time: once expired its grants are ignored and platform defaults apply again, with the
 * expiry recorded on the effective policy and reported when a caller relies on the expired grant.
 *
 * No I/O here: the caller passes the loaded policy snapshot, so every rule is testable with a truth
 * table and deterministic clock.
 */

export interface LlmPolicyContext {
  orgId: string;
  userId: string | null;
  agentType: string | null;
  channel: string | null;
  now: Date;
  platformPolicy: PlatformPolicyRecord | null;
  platformOrgPolicy: PlatformOrgPolicyRecord | null;
  orgPolicy: OrgPolicyRecord | null;
  memberPolicy: OrgMemberPolicyRecord | null;
  providers: readonly LlmProviderRecord[];
  credentials: readonly LlmCredentialRecord[];
  models: readonly LlmModelRecord[];
}

export function emptyPolicyContext(orgId: string, now: Date): LlmPolicyContext {
  return {
    orgId,
    userId: null,
    agentType: null,
    channel: null,
    now,
    platformPolicy: null,
    platformOrgPolicy: null,
    orgPolicy: null,
    memberPolicy: null,
    providers: [],
    credentials: [],
    models: [],
  };
}

export function platformPolicyOf(ctx: LlmPolicyContext): PlatformPolicyRecord {
  return ctx.platformPolicy ?? EMPTY_PLATFORM_POLICY;
}

export function orgPolicyOf(ctx: LlmPolicyContext): OrgPolicyRecord {
  return ctx.orgPolicy ?? emptyOrgPolicy(ctx.orgId);
}

export interface LlmCredentialCandidate {
  credential: LlmCredentialRecord;
  provider: LlmProviderRecord;
}

export interface LlmDefaultCandidate {
  model: LlmModelRef;
  source: string;
}

export interface LlmDefaultIssue {
  code: LlmErrorCode;
  message: string;
  model: LlmModelRef;
  source: string;
}

export interface ResolvedPathPolicy {
  path: LlmFunding;
  available: boolean;
  unavailableCode: LlmErrorCode | null;
  unavailableReason: string | null;
  allowedModels: LlmModelRef[];
  defaultModel: LlmModelRef | null;
  defaultModelSource: string | null;
  defaultIssue: LlmDefaultIssue | null;
  defaultCredentialId: string | null;
  limits: LlmPathLimits;
  /**
   * Org/platform layers only — no agent-type/channel narrowing and no user/member layers. This is the
   * org aggregate tier the shared Redis limiter keys as `rate:org`/`lease:org`; an agent or channel
   * override belongs in the `scope`/`user` tiers and must not narrow unrelated runs.
   */
  orgLimits: LlmEffectiveLimits;
  /**
   * Un-narrowed per-user tier: org/platform layers + member/userDefaults (and platform user defaults /
   * active-override user caps) without agent-type/channel narrowing. Shared `rate:user:<id>` /
   * `lease:user:<id>` keys use this tier so an agent/channel override cannot narrow other agents'
   * runs for the same user (review round 2 P1-2).
   */
  userLimits: LlmEffectiveLimits;
  /**
   * Un-narrowed per-key tier: org/platform layers + the selected credential's own caps, without
   * agent-type/channel narrowing. Shared `rate:credential:<key>` / `lease:credential:<key>` keys use
   * this tier so one agent's override cannot narrow another agent's runs on the same key.
   */
  credentialLimits: LlmEffectiveLimits;
  alertThresholds: LlmEffectiveAlertThresholds | null;
  override: LlmOverrideState;
  /** Eligible credentials for this path, default credential first. */
  credentials: LlmCredentialCandidate[];
}

export interface LlmEffectivePolicy {
  orgId: string;
  userId: string | null;
  agentType: string | null;
  channel: string | null;
  platform: ResolvedPathPolicy;
  byok: ResolvedPathPolicy;
  override: LlmOverrideState;
  /**
   * Org policy: when the org has eligible BYOK credentials, may the platform-funded path be used
   * as a fallback (default fallback and call-time key fallback)? A tenant with NO eligible BYOK
   * credentials always uses the platform-funded trial path when platform funding is enabled —
   * `allowPlatformFallback` only governs the BYOK-already-configured case (RFC §8, §13.1).
   */
  allowPlatformFallback: boolean;
  /** Active override `funding_override`, if any (`tenant` disables platform; `platform` forces it). */
  fundingOverride: LlmFunding | null;
  /** True when an active platform override forces the platform-funded path (`funding_override: "platform"`). */
  platformForced: boolean;
}

function modelKey(model: LlmModelRef): string {
  return `${model.providerId}\u0000${model.modelId}`;
}

/** Field-by-field replacement: `overlay` wins where it defines a value, `base` fills the rest. */
function mergeLimits(base: LlmLimits | undefined, overlay: LlmLimits | undefined): LlmLimits {
  const result: LlmLimits = {};
  for (const dimension of ["monthlyTokens", "runTokens", "ratePerMinute", "concurrency"] as const) {
    const value = overlay?.[dimension] ?? base?.[dimension];
    if (value !== null && value !== undefined) result[dimension] = value;
  }
  return result;
}

export function modelRefEquals(
  a: LlmModelRef | null | undefined,
  b: LlmModelRef | null | undefined,
): boolean {
  return Boolean(a && b && a.providerId === b.providerId && a.modelId === b.modelId);
}

export function modelRefsEqual(
  a: readonly LlmModelRef[] | null | undefined,
  b: readonly LlmModelRef[] | null | undefined,
): boolean {
  if (!a || !b || a.length !== b.length) return false;
  const keys = new Set(a.map(modelKey));
  return b.every((entry) => keys.has(modelKey(entry)));
}

/**
 * An override list: `null`/`undefined` means "not set" so the platform default applies (a
 * limits/expiry-only override never drops the platform allowlist, round 1 S3/P1-1). An explicit
 * empty array `[]` IS a curated list and denies everything at that layer (round 2 P2-H):
 * clearing a multi-select to empty must never widen access to the platform default.
 */
function curatedList<T>(list: readonly T[] | null | undefined): readonly T[] | null {
  return Array.isArray(list) ? list : null;
}

/**
 * Override/trial state at resolution time. Only an active (`enabled`) override with a future
 * `expires_at` and a future `trial_end` contributes its grants; otherwise the platform defaults apply.
 */
export function resolveOverrideState(
  record: PlatformOrgPolicyRecord | null,
  now: Date,
): LlmOverrideState {
  if (!record) {
    return {
      present: false,
      active: false,
      state: "none",
      expiresAt: null,
      trialEnd: null,
      reason: null,
    };
  }
  const base = {
    present: true,
    expiresAt: record.expiresAt ? record.expiresAt.toISOString() : null,
    trialEnd: record.trialEnd ? record.trialEnd.toISOString() : null,
    reason: record.reason ?? null,
  };
  if (!record.enabled) {
    return { ...base, active: false, state: "disabled" };
  }
  if (record.expiresAt && record.expiresAt.getTime() <= now.getTime()) {
    return { ...base, active: false, state: "expired" };
  }
  if (record.trialEnd && record.trialEnd.getTime() <= now.getTime()) {
    return { ...base, active: false, state: "trial_expired" };
  }
  return { ...base, active: true, state: "active" };
}

function providerMap(ctx: LlmPolicyContext): Map<string, LlmProviderRecord> {
  return new Map(ctx.providers.map((provider) => [provider.id, provider]));
}

function agentOverrideOf(ctx: LlmPolicyContext): LlmScopedPolicy | null {
  if (!ctx.agentType) return null;
  return orgPolicyOf(ctx).agentTypeOverrides[ctx.agentType] ?? null;
}

function channelOverrideOf(ctx: LlmPolicyContext): LlmScopedPolicy | null {
  if (!ctx.channel) return null;
  return orgPolicyOf(ctx).channelOverrides[ctx.channel] ?? null;
}

function sortedPool(
  records: readonly LlmCredentialRecord[],
  preferredIds: readonly string[],
): LlmCredentialRecord[] {
  const byId = new Map(records.map((record) => [record.id, record]));
  const ordered: LlmCredentialRecord[] = [];
  const seen = new Set<string>();
  for (const id of preferredIds) {
    const record = byId.get(id);
    if (record && !seen.has(record.id)) {
      ordered.push(record);
      seen.add(record.id);
    }
  }
  const rest = records
    .filter((record) => !seen.has(record.id))
    .sort((a, b) => {
      const created = a.createdAt.getTime() - b.createdAt.getTime();
      return created !== 0 ? created : a.id.localeCompare(b.id);
    });
  return [...ordered, ...rest];
}

function platformPreferredCredentialIds(
  ctx: LlmPolicyContext,
  override: LlmOverrideState,
): string[] {
  const platform = platformPolicyOf(ctx);
  const ids: string[] = [];
  if (platform.defaultCredentialId) ids.push(platform.defaultCredentialId);
  const overrideIds = override.active ? curatedList(ctx.platformOrgPolicy?.credentialIds) : null;
  if (overrideIds) {
    ids.push(...overrideIds);
  }
  return ids;
}

/** Per-provider default credentials in deterministic order (provider name, then provider id). */
function perProviderDefaultCredentialIds(ctx: LlmPolicyContext): string[] {
  const org = orgPolicyOf(ctx);
  const providerOrder = new Map(
    [...ctx.providers]
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
      .map((provider, index) => [provider.id, index]),
  );
  return Object.entries(org.defaultCredentialPerProvider)
    .sort(([a], [b]) => {
      const byOrder =
        (providerOrder.get(a) ?? Number.MAX_SAFE_INTEGER) -
        (providerOrder.get(b) ?? Number.MAX_SAFE_INTEGER);
      return byOrder !== 0 ? byOrder : a.localeCompare(b);
    })
    .map(([, credentialId]) => credentialId);
}

/** Scoped → member → org → per-provider credential defaults (BYOK; all are org tenant credentials). */
function byokPreferredCredentialIds(ctx: LlmPolicyContext): string[] {
  const org = orgPolicyOf(ctx);
  const agent = agentOverrideOf(ctx);
  const channel = channelOverrideOf(ctx);
  const ids: string[] = [];
  if (agent?.defaultCredentialId) ids.push(agent.defaultCredentialId);
  if (channel?.defaultCredentialId) ids.push(channel.defaultCredentialId);
  if (ctx.memberPolicy?.defaultCredentialId) ids.push(ctx.memberPolicy.defaultCredentialId);
  if (org.defaultCredentialId) ids.push(org.defaultCredentialId);
  ids.push(...perProviderDefaultCredentialIds(ctx));
  return ids;
}

function platformPool(ctx: LlmPolicyContext, override: LlmOverrideState): LlmCredentialCandidate[] {
  const providers = providerMap(ctx);
  const platform = platformPolicyOf(ctx);
  const curatedCredentialIds = override.active
    ? curatedList(ctx.platformOrgPolicy?.credentialIds)
    : null;
  const overrideCredentialIds = curatedCredentialIds ? new Set(curatedCredentialIds) : null;
  // An active override's provider allowlist replaces the platform default for this org (it may
  // grant a provider the default does not offer); without a curated list the platform default applies.
  const providerAllowlist =
    (override.active ? curatedList(ctx.platformOrgPolicy?.allowedProviders) : null) ??
    platform.allowedProviders;
  const allowedProviders = providerAllowlist ? new Set(providerAllowlist) : null;
  const records = ctx.credentials.filter((credential) => {
    // Only canonical platform rows (`scope:"platform"`, `orgId:null`, `funding:"platform"`) are
    // platform candidates; legacy org-scoped platform-funded rows are ineligible (round 2 P2-I).
    if (!isPlatformCredentialRecord(credential)) return false;
    if (overrideCredentialIds && !overrideCredentialIds.has(credential.id)) return false;
    return true;
  });
  const eligible: LlmCredentialCandidate[] = [];
  for (const record of sortedPool(records, platformPreferredCredentialIds(ctx, override))) {
    const provider = providers.get(record.providerId);
    if (provider?.status !== "active") continue;
    if (allowedProviders && !allowedProviders.has(provider.id)) continue;
    if (credentialStateError(record, ctx.now)) continue;
    eligible.push({ credential: record, provider });
  }
  return eligible;
}

function byokPool(ctx: LlmPolicyContext): LlmCredentialCandidate[] {
  const providers = providerMap(ctx);
  const records = ctx.credentials.filter((credential) =>
    isTenantCredentialRecord(credential, ctx.orgId),
  );
  const eligible: LlmCredentialCandidate[] = [];
  for (const record of sortedPool(records, byokPreferredCredentialIds(ctx))) {
    const provider = providers.get(record.providerId);
    if (provider?.status !== "active") continue;
    if (credentialStateError(record, ctx.now)) continue;
    eligible.push({ credential: record, provider });
  }
  return eligible;
}

function policyAllowlistLayers(
  ctx: LlmPolicyContext,
  path: LlmFunding,
  override: LlmOverrideState,
): (readonly LlmModelRef[] | null)[] {
  const platform = platformPolicyOf(ctx);
  const org = orgPolicyOf(ctx);
  const member = ctx.memberPolicy;
  const agent = agentOverrideOf(ctx);
  const channel = channelOverrideOf(ctx);
  const layers: (readonly LlmModelRef[] | null)[] = [];
  if (path === "platform") {
    // An active override's curated allowlist replaces the platform default for this org, so it can
    // grant an extra model; without a non-empty curated list the platform default allowlist applies
    // (a limits/expiry-only override stores allowed_models = null and must NOT drop the platform list).
    layers.push(
      (override.active ? curatedList(ctx.platformOrgPolicy?.allowedModels) : null) ??
        platform.allowedModels,
    );
  }
  layers.push(org.allowedModels);
  layers.push(member?.allowedModels ?? null);
  layers.push(agent?.allowedModels ?? null);
  layers.push(channel?.allowedModels ?? null);
  return layers;
}

function modelAllowedByLayers(
  model: LlmModelRef,
  layers: readonly (readonly LlmModelRef[] | null)[],
): boolean {
  for (const layer of layers) {
    if (layer === null) continue;
    if (!layer.some((entry) => modelRefEquals(entry, model))) return false;
  }
  return true;
}

function availableModelsForPool(
  ctx: LlmPolicyContext,
  path: LlmFunding,
  override: LlmOverrideState,
  pool: readonly LlmCredentialCandidate[],
): LlmModelRef[] {
  const layers = policyAllowlistLayers(ctx, path, override);
  const providerIds = new Set(pool.map((candidate) => candidate.provider.id));
  const seen = new Set<string>();
  const models: LlmModelRef[] = [];
  for (const row of ctx.models) {
    if (!row.available || !providerIds.has(row.providerId)) continue;
    const ref: LlmModelRef = { providerId: row.providerId, modelId: row.modelId };
    const key = modelKey(ref);
    if (seen.has(key)) continue;
    if (!modelAllowedByLayers(ref, layers)) continue;
    // A model is offered in a path when at least one eligible credential for its provider allows it.
    const credentialAllows = pool.some(
      (candidate) =>
        candidate.credential.providerId === ref.providerId &&
        credentialAllowlistAllows(candidate.credential, ref),
    );
    if (!credentialAllows) continue;
    seen.add(key);
    models.push(ref);
  }
  const providerOrder = new Map(
    [...ctx.providers]
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
      .map((provider, index) => [provider.id, index]),
  );
  models.sort((a, b) => {
    const byProvider =
      (providerOrder.get(a.providerId) ?? 0) - (providerOrder.get(b.providerId) ?? 0);
    if (byProvider !== 0) return byProvider;
    return a.modelId.localeCompare(b.modelId);
  });
  return models;
}

/**
 * The "key default" candidates: the path's default credentials in preference order — the global
 * default credential (platform policy / member / org) first, then the scoped agent/channel default,
 * then per-provider defaults (`org.defaultCredentialPerProvider`, sorted by provider name/id) for
 * BYOK. If none of the preferred ids is in the pool, the first ordered pool credential is the
 * default key. Each of these credentials' `defaultModel` is a "credential" default candidate.
 */
function defaultCredentialsForPath(
  ctx: LlmPolicyContext,
  path: LlmFunding,
  override: LlmOverrideState,
  pool: readonly LlmCredentialCandidate[],
): LlmCredentialCandidate[] {
  if (pool.length === 0) return [];
  const preferred =
    path === "platform"
      ? platformPreferredCredentialIds(ctx, override)
      : byokPreferredCredentialIds(ctx);
  const ordered: LlmCredentialCandidate[] = [];
  const seen = new Set<string>();
  for (const id of preferred) {
    const found = pool.find((candidate) => candidate.credential.id === id);
    if (found && !seen.has(found.credential.id)) {
      ordered.push(found);
      seen.add(found.credential.id);
    }
  }
  if (ordered.length === 0 && pool[0]) ordered.push(pool[0]);
  return ordered;
}

function defaultCredentialForPath(
  ctx: LlmPolicyContext,
  path: LlmFunding,
  override: LlmOverrideState,
  pool: readonly LlmCredentialCandidate[],
): LlmCredentialCandidate | null {
  return defaultCredentialsForPath(ctx, path, override, pool)[0] ?? null;
}

function defaultCandidatesForPath(
  ctx: LlmPolicyContext,
  path: LlmFunding,
  override: LlmOverrideState,
  pool: readonly LlmCredentialCandidate[],
): LlmDefaultCandidate[] {
  const platform = platformPolicyOf(ctx);
  const org = orgPolicyOf(ctx);
  const member = ctx.memberPolicy;
  const agent = agentOverrideOf(ctx);
  const channel = channelOverrideOf(ctx);
  const candidates: LlmDefaultCandidate[] = [];
  const push = (model: LlmModelRef | null | undefined, source: string) => {
    if (model) candidates.push({ model, source });
  };
  // "key default" first: the path's default credential(s) may name a default model of their own.
  // Per-provider defaults (`org.defaultCredentialPerProvider`) are part of this ordering.
  for (const defaultCredential of defaultCredentialsForPath(ctx, path, override, pool)) {
    push(defaultCredential.credential.defaultModel, "credential");
  }
  push(agent?.defaultModel, "agent_type");
  push(channel?.defaultModel, "channel");
  if (path === "platform") {
    push(member?.defaultModel, "member");
    push(org.defaultModel, "org");
    if (override.active) push(ctx.platformOrgPolicy?.defaultModel, "platform_override");
    push(platform.defaultModel, "platform");
  } else {
    push(member?.defaultModel, "member");
    push(org.defaultModel, "org");
  }
  return candidates;
}

function resolveDefault(
  candidates: readonly LlmDefaultCandidate[],
  allowedModels: readonly LlmModelRef[],
): {
  defaultModel: LlmModelRef | null;
  defaultModelSource: string | null;
  defaultIssue: LlmDefaultIssue | null;
} {
  const first = candidates[0];
  if (!first) {
    return { defaultModel: null, defaultModelSource: null, defaultIssue: null };
  }
  if (allowedModels.some((entry) => modelRefEquals(entry, first.model))) {
    return { defaultModel: first.model, defaultModelSource: first.source, defaultIssue: null };
  }
  return {
    defaultModel: null,
    defaultModelSource: null,
    defaultIssue: {
      code: "LLM_MODEL_NOT_ALLOWED",
      message: `The default model from ${first.source} (${first.model.modelId}) is not in the effective model allowlist`,
      model: first.model,
      source: first.source,
    },
  };
}

function limitLayers(
  ctx: LlmPolicyContext,
  path: LlmFunding,
  override: LlmOverrideState,
  options: { scoped?: boolean } = {},
): {
  orgLayers: Parameters<typeof resolvePathLimits>[0]["orgLayers"];
  userLayers: NonNullable<Parameters<typeof resolvePathLimits>[0]["userLayers"]>;
  alertThresholds: LlmEffectiveAlertThresholds | null;
} {
  const scoped = options.scoped ?? true;
  const platform = platformPolicyOf(ctx);
  const org = orgPolicyOf(ctx);
  const member = ctx.memberPolicy;
  const agent = agentOverrideOf(ctx);
  const channel = channelOverrideOf(ctx);
  const userLayers = [];
  if (ctx.userId) {
    userLayers.push(member?.limits ?? null);
    userLayers.push(org.userDefaults);
    if (path === "platform") {
      // A per-user cap in an active override replaces the platform user default for that user
      // field-by-field (so an override can raise it, bounded by hard caps).
      const overrideUser = override.active
        ? ctx.platformOrgPolicy?.userLimits[ctx.userId]
        : undefined;
      userLayers.push(mergeLimits(platform.userDefaults, overrideUser));
    }
  }
  if (path === "platform") {
    // An active override's limits replace the platform limit defaults field-by-field: an override
    // may raise a limit above the platform default, never above the platform hard caps (which stay
    // in the min chain). Tenant/org policy and agent-type/channel layers still only narrow.
    const platformDefaults = mergeLimits(
      platform.limitDefaults,
      override.active ? ctx.platformOrgPolicy?.limits : undefined,
    );
    const orgLayers = [
      platform.hardCaps,
      platformDefaults,
      org.limits,
      ...(scoped ? [agent?.limits ?? null, channel?.limits ?? null] : []),
    ];
    return {
      orgLayers,
      userLayers,
      alertThresholds: resolveAlertThresholds([
        org.alertThresholds,
        override.active ? (ctx.platformOrgPolicy?.alertThresholds ?? null) : null,
        platform.alertThresholds,
      ]),
    };
  }
  return {
    orgLayers: [org.limits, ...(scoped ? [agent?.limits ?? null, channel?.limits ?? null] : [])],
    userLayers,
    alertThresholds: resolveAlertThresholds([
      org.alertThresholds,
      override.active ? (ctx.platformOrgPolicy?.alertThresholds ?? null) : null,
      platform.alertThresholds,
    ]),
  };
}

function resolvePath(
  ctx: LlmPolicyContext,
  path: LlmFunding,
  override: LlmOverrideState,
): ResolvedPathPolicy {
  const overrideRecord = ctx.platformOrgPolicy;
  const platformDisabledByPolicy =
    path === "platform" &&
    (override.state === "disabled" ||
      (override.active && overrideRecord?.fundingOverride === "tenant"));
  const pool = path === "platform" ? platformPool(ctx, override) : byokPool(ctx);
  const effectivePool = platformDisabledByPolicy ? [] : pool;
  const allowedModels = availableModelsForPool(ctx, path, override, effectivePool);
  const candidates = platformDisabledByPolicy
    ? []
    : defaultCandidatesForPath(ctx, path, override, effectivePool);
  const resolvedDefault = resolveDefault(candidates, allowedModels);
  const layers = limitLayers(ctx, path, override);
  const limits = resolvePathLimits({
    orgLayers: layers.orgLayers,
    userLayers: layers.userLayers,
  });
  const defaultCredential = defaultCredentialForPath(ctx, path, override, effectivePool);
  // Un-narrowed shared tiers: platform/org layers only (org), + user/member layers (user) and + the
  // selected key's own caps (credential), WITHOUT agent-type/channel narrowing. Agent/channel
  // narrowing stays in `limits` (scope + per-run admission).
  const unscoped = limitLayers(ctx, path, override, { scoped: false });
  const orgLimits = resolvePathLimits({ orgLayers: unscoped.orgLayers }).org;
  const userLimits = resolvePathLimits({
    orgLayers: unscoped.orgLayers,
    userLayers: unscoped.userLayers,
  }).user;
  const credentialLimits = resolvePathLimits({
    orgLayers: unscoped.orgLayers,
    credentialLimits: defaultCredential?.credential.limits,
  }).credential;

  let available = effectivePool.length > 0;
  let unavailableCode: LlmErrorCode | null = null;
  let unavailableReason: string | null = null;
  if (path === "platform") {
    if (override.state === "disabled") {
      available = false;
      unavailableCode = "LLM_PLATFORM_FUNDING_DISABLED";
      unavailableReason =
        overrideRecord?.reason ?? "Platform-funded access is disabled for this organization";
    } else if (override.active && overrideRecord?.fundingOverride === "tenant") {
      available = false;
      unavailableCode = "LLM_PLATFORM_FUNDING_DISABLED";
      unavailableReason = "Platform funding is overridden to the organization's own credentials";
    } else if (effectivePool.length === 0) {
      unavailableCode = "LLM_NO_ELIGIBLE_CREDENTIAL";
      unavailableReason = "No active platform credential is available";
    }
  } else if (effectivePool.length === 0) {
    unavailableCode = "LLM_NO_ELIGIBLE_CREDENTIAL";
    unavailableReason = "No active organization credential is available";
  }

  return {
    path,
    available,
    unavailableCode,
    unavailableReason,
    allowedModels,
    defaultModel: resolvedDefault.defaultModel,
    defaultModelSource: resolvedDefault.defaultModelSource,
    defaultIssue: resolvedDefault.defaultIssue,
    defaultCredentialId: defaultCredential?.credential.id ?? null,
    limits,
    orgLimits,
    userLimits,
    credentialLimits,
    alertThresholds: layers.alertThresholds,
    override,
    credentials: effectivePool,
  };
}

/** Resolve both funding paths for one org/user/agent-type/channel at a point in time. */
export function resolveEffectivePolicy(ctx: LlmPolicyContext): LlmEffectivePolicy {
  const override = resolveOverrideState(ctx.platformOrgPolicy, ctx.now);
  const fundingOverride = override.active ? (ctx.platformOrgPolicy?.fundingOverride ?? null) : null;
  return {
    orgId: ctx.orgId,
    userId: ctx.userId,
    agentType: ctx.agentType,
    channel: ctx.channel,
    platform: resolvePath(ctx, "platform", override),
    byok: resolvePath(ctx, "tenant", override),
    override,
    allowPlatformFallback: orgPolicyOf(ctx).allowPlatformFallback,
    fundingOverride,
    platformForced: fundingOverride === "platform",
  };
}

/**
 * A fallback model the agent/generation gateway may try after the primary model's candidates
 * exhaust retryable attempts. `funding` pins the payer for that fallback (cross-model platform
 * fallback after a BYOK model fails), so the gateway's call-time re-resolution uses that path.
 */
export interface LlmModelFallback extends LlmModelRef {
  funding?: LlmFunding;
}

/** The limiter/run-tree tiers resolved from the active funding path's policy. */
export interface LlmActivePathLimits {
  /** `null` when no path is usable (no eligible credential / blocked default path). */
  path: LlmFunding | null;
  /** Org/platform layers only (the shared org limiter tier / workflow envelope). */
  org: LlmEffectiveLimits;
  /** Org + agent-type/channel layers (the limiter scope tier). */
  scope: LlmEffectiveLimits;
  /** Org/platform + user/member layers, WITHOUT agent/channel narrowing (shared user tier). */
  user: LlmEffectiveLimits;
  /** Org/platform layers + selected key's own caps, WITHOUT agent/channel narrowing (shared key tier). */
  credential: LlmEffectiveLimits;
}

const UNLIMITED_EFFECTIVE: LlmEffectiveLimits = {
  monthlyTokens: null,
  runTokens: null,
  ratePerMinute: null,
  concurrency: null,
};

/**
 * Which funding path an org would use by default, mirroring `chooseDefault`:
 * - a forced-platform override → platform (when available);
 * - BYOK available with a valid default → BYOK;
 * - BYOK available with an invalid/missing default → platform only when `allowPlatformFallback`
 *   and platform is available, else no path (blocked default);
 * - no BYOK → platform when available.
 *
 * One source for the limiter/run-tree/generation helpers so they cannot diverge from selection
 * (e.g. BYOK present without a valid default + fallback allowed → selection uses platform).
 */
export function activeFundingPath(policy: LlmEffectivePolicy): LlmFunding | null {
  if (policy.platformForced) return policy.platform.available ? "platform" : null;
  if (policy.byok.available) {
    if (policy.byok.defaultIssue || !policy.byok.defaultModel) {
      return policy.allowPlatformFallback && policy.platform.available ? "platform" : null;
    }
    return "tenant";
  }
  return policy.platform.available ? "platform" : null;
}

/** Active path + its org/scope/user limit tiers (org tier is un-narrowed). */
export function activePathLimits(policy: LlmEffectivePolicy): LlmActivePathLimits {
  const path = activeFundingPath(policy);
  if (path === null) {
    return {
      path: null,
      org: UNLIMITED_EFFECTIVE,
      scope: UNLIMITED_EFFECTIVE,
      user: UNLIMITED_EFFECTIVE,
      credential: UNLIMITED_EFFECTIVE,
    };
  }
  const pathPolicy = path === "platform" ? policy.platform : policy.byok;
  return {
    path,
    org: pathPolicy.orgLimits,
    scope: pathPolicy.limits.org,
    user: pathPolicy.userLimits,
    credential: pathPolicy.credentialLimits,
  };
}

/**
 * Cross-model platform fallback candidates (RFC §8): the platform path's default model, tried after
 * a BYOK model fails, only when the org allows platform fallback, platform is available and the
 * default differs from the selected model. Never a silent fallback: the platform default is already
 * in the platform allowlist by construction.
 */
export function platformFallbackModels(
  policy: LlmEffectivePolicy,
  input: { funding: LlmFunding; model: LlmModelRef },
): LlmModelFallback[] {
  const platformDefault = policy.platform.defaultModel;
  if (
    input.funding !== "tenant" ||
    !policy.allowPlatformFallback ||
    !policy.platform.available ||
    !platformDefault ||
    modelRefEquals(platformDefault, input.model)
  ) {
    return [];
  }
  return [{ ...platformDefault, funding: "platform" }];
}

// `resolvePath` takes the wire funding value; the BYOK path is keyed `"byok"` on the policy object.
function pathFunding(path: "platform" | "byok"): LlmFunding {
  return path === "platform" ? "platform" : "tenant";
}

export function resolvePathPolicy(
  ctx: LlmPolicyContext,
  path: "platform" | "byok",
): ResolvedPathPolicy {
  const override = resolveOverrideState(ctx.platformOrgPolicy, ctx.now);
  const resolved = resolvePath(ctx, pathFunding(path), override);
  return resolved;
}

/** Whether a model would have been offered while an expired override/trial was still active. */
export function modelWouldNeedExpiredOverride(
  ctx: LlmPolicyContext,
  model: LlmModelRef,
): "LLM_OVERRIDE_EXPIRED" | "LLM_TRIAL_EXPIRED" | null {
  const overrideRecord = ctx.platformOrgPolicy;
  if (!overrideRecord) return null;
  const state = resolveOverrideState(overrideRecord, ctx.now);
  if (state.state !== "expired" && state.state !== "trial_expired") return null;
  // Only a model the expired grant allowed and the current defaults do NOT allow needs the expiry code.
  const current = resolvePathPolicy(ctx, "platform");
  if (current.allowedModels.some((entry) => modelRefEquals(entry, model))) return null;
  const activeOverride: PlatformOrgPolicyRecord = {
    ...overrideRecord,
    expiresAt: null,
    trialEnd: null,
  };
  const withOverride: LlmPolicyContext = { ...ctx, platformOrgPolicy: activeOverride };
  const policy = resolvePathPolicy(withOverride, "platform");
  if (!policy.allowedModels.some((entry) => modelRefEquals(entry, model))) return null;
  return state.state === "expired" ? "LLM_OVERRIDE_EXPIRED" : "LLM_TRIAL_EXPIRED";
}

/** Typed error for a model outside a path's effective set. Never falls back to another model. */
export function modelNotAllowedError(
  model: LlmModelRef,
  path: "platform" | "byok",
  details: Record<string, unknown> = {},
): ReturnType<typeof llmError> {
  return llmError(
    "LLM_MODEL_NOT_ALLOWED",
    `Model ${model.modelId} is not in the effective allowlist for ${path === "platform" ? "platform-funded" : "BYOK"} runs`,
    { model, funding: pathFunding(path), ...details },
  );
}
