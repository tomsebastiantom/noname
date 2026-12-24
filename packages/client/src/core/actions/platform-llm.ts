import type {
  LlmCredentialCreateInput,
  LlmCredentialDto,
  LlmCredentialUpdateInput,
  LlmEffectivePolicyDto,
  LlmModelDto,
  LlmPlatformCredentialGovernanceInput,
  LlmPlatformOrgPolicyDto,
  LlmPlatformOrgPolicyInput,
  LlmPlatformPolicyDto,
  LlmPlatformPolicyInput,
  LlmProviderCreateInput,
  LlmProviderDto,
  LlmProviderUpdateInput,
  LlmUsageRowDto,
  LlmUsageSummaryDto,
  TenantDirectoryEntryDto,
} from "@noname/contracts";
import {
  addPlatformLlmModel,
  createPlatformLlmCredential,
  createPlatformLlmProvider,
  deletePlatformOrgPolicy,
  fetchPlatformLlmCredentials,
  fetchPlatformLlmModels,
  fetchPlatformLlmPolicy,
  fetchPlatformLlmProviders,
  fetchPlatformLlmUsage,
  fetchPlatformOrgEffectivePolicy,
  fetchPlatformOrgPolicy,
  fetchSelectableLlmOrgs,
  refreshPlatformLlmCredentialModels,
  revokePlatformLlmCredential,
  rotatePlatformLlmCredential,
  savePlatformLlmPolicy,
  savePlatformOrgPolicy,
  setPlatformLlmCredentialStatus,
  setPlatformLlmModelAvailability,
  testPlatformLlmCredential,
  updatePlatformLlmCredential,
  updatePlatformLlmCredentialGovernance,
  updatePlatformLlmProvider,
} from "../../auth/platform-llm-settings";
import { ADMIN_STATE } from "../admin-state";
import {
  asRecord,
  normalizeAlertThresholds,
  normalizeAllowlist,
  normalizeCredentialUpdate,
  normalizeLimits,
  normalizeModelRef,
  normalizeProviderUpdate,
  normalizeScopedMap,
  withClears,
} from "./llm";
import type { CatalogActionHandler, CatalogSetState } from "./types";

/**
 * Platform `Platform LLM` console actions (`/admin/platform/llm`).
 *
 * Platform-only (`platform:llm_manage`). Every per-org route names an org **id** of a selectable
 * org; the console offers the directory's selectable set and surfaces a 404 as an error. Platform
 * usage keeps raw credential ids and requires an org id.
 */

export type PlatformLlmNotice =
  | { kind: "providerCreated" }
  | { kind: "providerUpdated" }
  | { kind: "providerStatusUpdated" }
  | { kind: "credentialCreated" }
  | { kind: "credentialUpdated" }
  | { kind: "credentialGovernanceUpdated" }
  | { kind: "credentialStatusUpdated" }
  | { kind: "credentialRotated" }
  | { kind: "credentialRevoked" }
  | { kind: "modelsRefreshed"; fetched: number; markedUnavailable: number }
  | { kind: "defaultCredentialSet" }
  | { kind: "modelAdded" }
  | { kind: "modelAvailabilityUpdated" }
  | { kind: "policySaved" }
  | { kind: "orgPolicySaved" }
  | { kind: "orgPolicyDeleted" };

export type PlatformLlmLoaded = {
  providers: LlmProviderDto[];
  credentials: LlmCredentialDto[];
  models: LlmModelDto[];
  policy: LlmPlatformPolicyDto;
  orgs: TenantDirectoryEntryDto[];
  loadedAt: number;
};

export type PlatformLlmOrgView = {
  orgId: string;
  policy: LlmPlatformOrgPolicyDto | null;
  effective: LlmEffectivePolicyDto;
  loadedAt: number;
};

export type PlatformOrgUsageView = {
  orgId: string;
  items: LlmUsageRowDto[];
  nextCursor: string | null;
  summary: LlmUsageSummaryDto;
  /** The server-resolved month; sent explicitly on cursor continuation. */
  period: string;
  credentialId: string | null;
  cursors: Array<string | null>;
  index: number;
  loadedAt: number;
};

export type PlatformLlmTestResultView = {
  credentialId: string;
  ok: boolean;
  latencyMs: number | null;
  modelCount: number;
  error: string | null;
  loadedAt: number;
};

const STATE = ADMIN_STATE.platformLlm;

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function success(setState: CatalogSetState, notice: PlatformLlmNotice): void {
  setState(STATE.notice, notice);
}

async function loadBase(): Promise<Omit<PlatformLlmLoaded, "loadedAt">> {
  const [providers, credentials, models, policy, orgs] = await Promise.all([
    fetchPlatformLlmProviders(),
    fetchPlatformLlmCredentials(),
    fetchPlatformLlmModels(),
    fetchPlatformLlmPolicy(),
    fetchSelectableLlmOrgs(),
  ]);
  return { providers, credentials, models, policy, orgs };
}

async function refreshLoaded(setState: CatalogSetState): Promise<void> {
  const data = await loadBase();
  setState(STATE.loaded, { ...data, loadedAt: Date.now() });
}

async function loadOrgUsageFirst(
  setState: CatalogSetState,
  orgId: string,
  credentialId: string | null,
): Promise<void> {
  setState(STATE.orgUsageLoading, true);
  setState(STATE.orgUsageError, null);
  try {
    const page = await fetchPlatformLlmUsage({
      orgId,
      ...(credentialId ? { credentialId } : {}),
    });
    setState(STATE.orgUsage, {
      orgId,
      items: page.items,
      nextCursor: page.nextCursor,
      summary: page.summary,
      period: page.summary.period,
      credentialId,
      cursors: [null],
      index: 0,
      loadedAt: Date.now(),
    } satisfies PlatformOrgUsageView);
  } catch (error) {
    setState(STATE.orgUsageError, message(error));
    setState(STATE.orgUsage, null);
  } finally {
    setState(STATE.orgUsageLoading, false);
  }
}

async function loadOrg(
  setState: CatalogSetState,
  orgId: string,
  credentialId: string | null = null,
): Promise<void> {
  setState(STATE.orgLoading, true);
  setState(STATE.orgError, null);
  try {
    const [policy, effective] = await Promise.all([
      fetchPlatformOrgPolicy(orgId),
      fetchPlatformOrgEffectivePolicy(orgId),
    ]);
    setState(STATE.org, {
      orgId,
      policy,
      effective,
      loadedAt: Date.now(),
    } satisfies PlatformLlmOrgView);
  } catch (error) {
    setState(STATE.orgError, message(error));
    setState(STATE.org, null);
    setState(STATE.orgUsage, null);
    setState(STATE.orgLoading, false);
    return;
  }
  setState(STATE.orgLoading, false);
  await loadOrgUsageFirst(setState, orgId, credentialId);
}

async function loadUsagePage(
  setState: CatalogSetState,
  view: PlatformOrgUsageView,
  targetIndex: number,
  cursor: string | null,
): Promise<void> {
  setState(STATE.orgUsageLoading, true);
  setState(STATE.orgUsageError, null);
  try {
    const page = await fetchPlatformLlmUsage({
      orgId: view.orgId,
      ...(view.credentialId ? { credentialId: view.credentialId } : {}),
      period: view.period,
      ...(cursor ? { cursor } : {}),
    });
    const cursors = [...view.cursors];
    cursors[targetIndex] = cursor;
    setState(STATE.orgUsage, {
      orgId: view.orgId,
      items: page.items,
      nextCursor: page.nextCursor,
      summary: page.summary,
      period: page.summary.period,
      credentialId: view.credentialId,
      cursors,
      index: targetIndex,
      loadedAt: Date.now(),
    } satisfies PlatformOrgUsageView);
  } catch (error) {
    setState(STATE.orgUsageError, message(error));
  } finally {
    setState(STATE.orgUsageLoading, false);
  }
}

function normalizeUserLimits(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (entry === null) {
      out[key] = null;
      continue;
    }
    const limits = normalizeLimits(entry);
    if (limits) out[key] = limits;
  }
  return out;
}

function normalizeStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter((entry): entry is string => typeof entry === "string" && entry.length > 0);
}

function normalizePlatformPolicyPatch(value: unknown): Record<string, unknown> {
  const source = asRecord(value);
  const out: Record<string, unknown> = {};
  const defaultModel = normalizeModelRef(source.defaultModel);
  if (defaultModel) out.defaultModel = defaultModel;
  if (typeof source.defaultCredentialId === "string")
    out.defaultCredentialId = source.defaultCredentialId;
  if (Array.isArray(source.allowedModels))
    out.allowedModels = normalizeAllowlist(source.allowedModels);
  const allowedProviders = normalizeStringArray(source.allowedProviders);
  if (allowedProviders) out.allowedProviders = allowedProviders;
  const limitDefaults = normalizeLimits(source.limitDefaults);
  if (limitDefaults) out.limitDefaults = limitDefaults;
  const hardCaps = normalizeLimits(source.hardCaps);
  if (hardCaps) out.hardCaps = hardCaps;
  const userDefaults = normalizeLimits(source.userDefaults);
  if (userDefaults) out.userDefaults = userDefaults;
  const alertThresholds = normalizeAlertThresholds(source.alertThresholds);
  if (alertThresholds) out.alertThresholds = alertThresholds;
  return out;
}

function normalizePlatformOrgPolicyPatch(value: unknown): Record<string, unknown> {
  const source = asRecord(value);
  const out: Record<string, unknown> = {};
  if (typeof source.enabled === "boolean") out.enabled = source.enabled;
  if (source.fundingOverride === "platform" || source.fundingOverride === "tenant") {
    out.fundingOverride = source.fundingOverride;
  }
  const defaultModel = normalizeModelRef(source.defaultModel);
  if (defaultModel) out.defaultModel = defaultModel;
  if (Array.isArray(source.allowedModels))
    out.allowedModels = normalizeAllowlist(source.allowedModels);
  const allowedProviders = normalizeStringArray(source.allowedProviders);
  if (allowedProviders) out.allowedProviders = allowedProviders;
  const limits = normalizeLimits(source.limits);
  if (limits) out.limits = limits;
  const userLimits = normalizeUserLimits(source.userLimits);
  if (userLimits) out.userLimits = userLimits;
  const credentialIds = normalizeStringArray(source.credentialIds);
  if (credentialIds) out.credentialIds = credentialIds;
  if (typeof source.trialEnd === "string") out.trialEnd = source.trialEnd;
  if (typeof source.expiresAt === "string") out.expiresAt = source.expiresAt;
  if (typeof source.reason === "string") out.reason = source.reason;
  const alertThresholds = normalizeAlertThresholds(source.alertThresholds);
  if (alertThresholds) out.alertThresholds = alertThresholds;
  return out;
}

/** The editable patch sent by a credential card (label/allowlist/default/limits). */
function normalizePlatformCredentialPatch(value: unknown): Record<string, unknown> {
  return normalizeCredentialUpdate(value);
}

function normalizeGovernance(value: unknown): Record<string, unknown> {
  const source = asRecord(value);
  const out: Record<string, unknown> = {};
  if (source.funding === "platform" || source.funding === "tenant") out.funding = source.funding;
  if (typeof source.trial === "boolean") out.trial = source.trial;
  if (typeof source.expiresAt === "string") out.expiresAt = source.expiresAt;
  if (typeof source.disabledReason === "string") out.disabledReason = source.disabledReason;
  return out;
}

export const platformLlmActions = {
  loadPlatformLlm: (async (_params, setState) => {
    setState(STATE.loading, true);
    setState(STATE.error, null);
    setState(STATE.notice, null);
    setState(STATE.org, null);
    setState(STATE.orgUsage, null);
    setState(STATE.orgError, null);
    try {
      const data = await loadBase();
      setState(STATE.loaded, { ...data, loadedAt: Date.now() });
      const firstOrg = data.orgs[0]?.orgId;
      if (firstOrg) await loadOrg(setState, firstOrg);
    } catch (error) {
      setState(STATE.error, message(error));
      setState(STATE.loaded, null);
    } finally {
      setState(STATE.loading, false);
    }
  }) satisfies CatalogActionHandler,

  createPlatformLlmProvider: (async (params, setState) => {
    const input = asRecord(params);
    const body: LlmProviderCreateInput = {
      name: String(input.name ?? "").trim(),
      kind: input.kind === "anthropic" ? "anthropic" : "openai_compatible",
      ...(typeof input.baseUrl === "string" && input.baseUrl.trim()
        ? { baseUrl: input.baseUrl.trim() }
        : {}),
    };
    await createPlatformLlmProvider(body);
    await refreshLoaded(setState);
    success(setState, { kind: "providerCreated" });
  }) satisfies CatalogActionHandler,

  updatePlatformLlmProvider: (async (params, setState) => {
    const input = asRecord(params);
    const patch = normalizeProviderUpdate(input.patch);
    await updatePlatformLlmProvider(
      String(input.providerId ?? ""),
      withClears(patch, input.clear, ["baseUrl"]) as LlmProviderUpdateInput,
    );
    await refreshLoaded(setState);
    success(setState, { kind: "providerUpdated" });
  }) satisfies CatalogActionHandler,

  setPlatformLlmProviderStatus: (async (params, setState) => {
    const input = asRecord(params);
    await updatePlatformLlmProvider(String(input.providerId ?? ""), {
      status: input.status === "active" ? "active" : "disabled",
    });
    await refreshLoaded(setState);
    success(setState, { kind: "providerStatusUpdated" });
  }) satisfies CatalogActionHandler,

  createPlatformLlmCredential: (async (params, setState) => {
    const input = asRecord(params);
    const body: LlmCredentialCreateInput = {
      providerId: String(input.providerId ?? ""),
      label: String(input.label ?? "").trim(),
      apiKey: String(input.apiKey ?? "").trim(),
      ...(input.funding === "platform" || input.funding === "tenant"
        ? { funding: input.funding }
        : {}),
      ...(typeof input.trial === "boolean" ? { trial: input.trial } : {}),
      ...(typeof input.expiresAt === "string" && input.expiresAt
        ? { expiresAt: input.expiresAt }
        : {}),
      ...(Array.isArray(input.modelAllowlist)
        ? { modelAllowlist: normalizeAllowlist(input.modelAllowlist) }
        : {}),
      ...(normalizeModelRef(input.defaultModel)
        ? { defaultModel: normalizeModelRef(input.defaultModel) }
        : {}),
      ...(normalizeLimits(input.limits) ? { limits: normalizeLimits(input.limits) } : {}),
    };
    await createPlatformLlmCredential(body);
    await refreshLoaded(setState);
    success(setState, { kind: "credentialCreated" });
  }) satisfies CatalogActionHandler,

  updatePlatformLlmCredential: (async (params, setState) => {
    const input = asRecord(params);
    const patch = normalizePlatformCredentialPatch(input.patch);
    await updatePlatformLlmCredential(
      String(input.credentialId ?? ""),
      withClears(patch, input.clear, [
        "defaultModel",
        "modelAllowlist",
      ]) as LlmCredentialUpdateInput,
    );
    await refreshLoaded(setState);
    success(setState, { kind: "credentialUpdated" });
  }) satisfies CatalogActionHandler,

  governPlatformLlmCredential: (async (params, setState) => {
    const input = asRecord(params);
    const patch = normalizeGovernance(input.patch);
    await updatePlatformLlmCredentialGovernance(
      String(input.credentialId ?? ""),
      withClears(patch, input.clear, [
        "expiresAt",
        "disabledReason",
      ]) as LlmPlatformCredentialGovernanceInput,
    );
    await refreshLoaded(setState);
    success(setState, { kind: "credentialGovernanceUpdated" });
  }) satisfies CatalogActionHandler,

  setPlatformLlmCredentialStatus: (async (params, setState) => {
    const input = asRecord(params);
    const status = input.status === "active" ? "active" : "disabled";
    await setPlatformLlmCredentialStatus(
      String(input.credentialId ?? ""),
      status,
      typeof input.reason === "string" ? input.reason : undefined,
    );
    await refreshLoaded(setState);
    success(setState, { kind: "credentialStatusUpdated" });
  }) satisfies CatalogActionHandler,

  rotatePlatformLlmCredential: (async (params, setState) => {
    const input = asRecord(params);
    await rotatePlatformLlmCredential(
      String(input.credentialId ?? ""),
      String(input.apiKey ?? "").trim(),
    );
    await refreshLoaded(setState);
    success(setState, { kind: "credentialRotated" });
  }) satisfies CatalogActionHandler,

  revokePlatformLlmCredential: (async (params, setState) => {
    const input = asRecord(params);
    await revokePlatformLlmCredential(
      String(input.credentialId ?? ""),
      typeof input.reason === "string" ? input.reason : undefined,
    );
    await refreshLoaded(setState);
    success(setState, { kind: "credentialRevoked" });
  }) satisfies CatalogActionHandler,

  testPlatformLlmCredential: (async (params, setState) => {
    const input = asRecord(params);
    const credentialId = String(input.credentialId ?? "");
    try {
      const result = await testPlatformLlmCredential(
        credentialId,
        typeof input.apiKey === "string" ? input.apiKey : undefined,
      );
      setState(STATE.testResult, {
        credentialId,
        ok: true,
        latencyMs: result.latencyMs,
        modelCount: result.models.length,
        error: null,
        loadedAt: Date.now(),
      } satisfies PlatformLlmTestResultView);
    } catch (error) {
      setState(STATE.testResult, {
        credentialId,
        ok: false,
        latencyMs: null,
        modelCount: 0,
        error: message(error),
        loadedAt: Date.now(),
      } satisfies PlatformLlmTestResultView);
    }
  }) satisfies CatalogActionHandler,

  refreshPlatformLlmCredentialModels: (async (params, setState) => {
    const input = asRecord(params);
    const result = await refreshPlatformLlmCredentialModels(String(input.credentialId ?? ""));
    await refreshLoaded(setState);
    success(setState, {
      kind: "modelsRefreshed",
      fetched: result.fetched,
      markedUnavailable: result.markedUnavailable,
    });
  }) satisfies CatalogActionHandler,

  addPlatformLlmModel: (async (params, setState) => {
    const input = asRecord(params);
    await addPlatformLlmModel({
      providerId: String(input.providerId ?? ""),
      modelId: String(input.modelId ?? "").trim(),
      ...(typeof input.displayName === "string" && input.displayName.trim()
        ? { displayName: input.displayName.trim() }
        : {}),
    });
    await refreshLoaded(setState);
    success(setState, { kind: "modelAdded" });
  }) satisfies CatalogActionHandler,

  setPlatformLlmModelAvailability: (async (params, setState) => {
    const input = asRecord(params);
    await setPlatformLlmModelAvailability({
      providerId: String(input.providerId ?? ""),
      modelId: String(input.modelId ?? ""),
      available: input.available === true,
    });
    await refreshLoaded(setState);
    success(setState, { kind: "modelAvailabilityUpdated" });
  }) satisfies CatalogActionHandler,

  setPlatformLlmDefaultCredential: (async (params, setState) => {
    const input = asRecord(params);
    const credentialId = String(input.credentialId ?? "").trim();
    if (!credentialId) return;
    await savePlatformLlmPolicy({ defaultCredentialId: credentialId });
    await refreshLoaded(setState);
    success(setState, { kind: "defaultCredentialSet" });
  }) satisfies CatalogActionHandler,

  savePlatformLlmPolicy: (async (params, setState, state) => {
    const input = asRecord(params);
    const patch = normalizePlatformPolicyPatch(input.patch);
    const body = withClears(patch, input.clear, [
      "defaultModel",
      "defaultCredentialId",
      "allowedModels",
      "allowedProviders",
      "alertThresholds",
    ]);
    await savePlatformLlmPolicy(body as LlmPlatformPolicyInput);
    await refreshLoaded(setState);
    const current = state[STATE.org] as PlatformLlmOrgView | null | undefined;
    if (current) await loadOrg(setState, current.orgId);
    success(setState, { kind: "policySaved" });
  }) satisfies CatalogActionHandler,

  loadPlatformOrgLlm: (async (params, setState) => {
    const input = asRecord(params);
    const orgId = String(input.orgId ?? "").trim();
    if (!orgId) return;
    await loadOrg(setState, orgId);
  }) satisfies CatalogActionHandler,

  savePlatformOrgLlmPolicy: (async (params, setState) => {
    const input = asRecord(params);
    const orgId = String(input.orgId ?? "").trim();
    const patch = normalizePlatformOrgPolicyPatch(input.patch);
    const body = withClears(patch, input.clear, [
      "fundingOverride",
      "defaultModel",
      "allowedModels",
      "allowedProviders",
      "credentialIds",
      "trialEnd",
      "expiresAt",
      "reason",
      "alertThresholds",
    ]);
    await savePlatformOrgPolicy(orgId, body as LlmPlatformOrgPolicyInput);
    await loadOrg(setState, orgId);
    success(setState, { kind: "orgPolicySaved" });
  }) satisfies CatalogActionHandler,

  deletePlatformOrgLlmPolicy: (async (params, setState) => {
    const input = asRecord(params);
    const orgId = String(input.orgId ?? "").trim();
    await deletePlatformOrgPolicy(orgId);
    await loadOrg(setState, orgId);
    success(setState, { kind: "orgPolicyDeleted" });
  }) satisfies CatalogActionHandler,

  reloadPlatformOrgUsage: (async (params, setState) => {
    const input = asRecord(params);
    const orgId = String(input.orgId ?? "").trim();
    if (!orgId) return;
    const credentialId =
      typeof input.credentialId === "string" && input.credentialId ? input.credentialId : null;
    await loadOrgUsageFirst(setState, orgId, credentialId);
  }) satisfies CatalogActionHandler,

  nextPlatformOrgUsagePage: (async (_params, setState, state) => {
    const view = state[STATE.orgUsage] as PlatformOrgUsageView | null | undefined;
    if (!view?.nextCursor) return;
    await loadUsagePage(setState, view, view.index + 1, view.nextCursor);
  }) satisfies CatalogActionHandler,

  previousPlatformOrgUsagePage: (async (_params, setState, state) => {
    const view = state[STATE.orgUsage] as PlatformOrgUsageView | null | undefined;
    if (!view || view.index <= 0) return;
    await loadUsagePage(setState, view, view.index - 1, view.cursors[view.index - 1] ?? null);
  }) satisfies CatalogActionHandler,
};

/** Re-exported for tests that build org override payloads from the same normalization. */
export { normalizePlatformOrgPolicyPatch, normalizePlatformPolicyPatch, normalizeScopedMap };
