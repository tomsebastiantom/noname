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
  LlmPlatformProviderSetupPreviewInput,
  LlmProviderDto,
  LlmProviderUpdateInput,
  LlmUsageRowDto,
  LlmUsageSummaryDto,
  TenantDirectoryEntryDto,
} from "@noname/contracts";
import {
  llmPlatformCredentialSetupInputSchema,
  llmPlatformProviderSetupInputSchema,
} from "@noname/contracts";
import {
  addPlatformLlmModel,
  createPlatformLlmCredential,
  createPlatformLlmCredentialSetup,
  createPlatformLlmProviderSetup,
  deletePlatformOrgPolicy,
  fetchPlatformLlmCredentialModelRefresh,
  fetchPlatformLlmCredentials,
  fetchPlatformLlmModels,
  fetchPlatformLlmPolicy,
  fetchPlatformLlmProviders,
  fetchPlatformLlmUsage,
  fetchPlatformOrgEffectivePolicy,
  fetchPlatformOrgPolicy,
  fetchSelectableLlmOrgs,
  previewPlatformLlmProviderSetup,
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
  describeLlmError,
  guardedActions,
  normalizeCredentialUpdate,
  normalizeProviderUpdate,
  readStateValue,
  withClears,
} from "./llm";
import { runModelRefresh } from "./llm-refresh";
import type { CatalogActionHandler, CatalogSetState } from "./types";

/**
 * Platform `Platform LLM` console actions (`/admin/platform/llm`).
 *
 * Platform-only (`platform:llm_manage`). Every per-org route names an org **id** of a selectable
 * org; the console offers the directory's selectable set and surfaces a 404 as an error. Platform
 * usage keeps raw credential ids and requires an org id.
 *
 * Any mutation that can change an organization's effective view (providers, platform keys, models,
 * platform policy) reloads the currently selected organization's override, effective preview and
 * usage as well as the base lists, so the console never shows a stale effective policy.
 */

export type PlatformLlmNotice =
  | { kind: "providerSetupCreated" }
  | { kind: "providerUpdated" }
  | { kind: "providerStatusUpdated" }
  | { kind: "credentialCreated" }
  | { kind: "credentialUpdated" }
  | { kind: "credentialGovernanceUpdated" }
  | { kind: "credentialStatusUpdated" }
  | { kind: "credentialRotated" }
  | { kind: "credentialRevoked" }
  | { kind: "modelsRefreshed"; fetched: number; markedUnavailable: number }
  | { kind: "modelsRefreshQueued" }
  | { kind: "modelsRefreshReconciled" }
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
  credentialVerified: boolean;
  verificationMethod: "models-endpoint" | "authenticated-endpoint" | "none";
  latencyMs: number | null;
  modelCount: number;
  error: string | null;
  loadedAt: number;
};

export type PlatformLlmSetupPreviewView = {
  providerId: string | null;
  credentialVerified: boolean;
  verificationMethod: "models-endpoint" | "authenticated-endpoint" | "none";
  latencyMs: number;
  models: Array<{ modelId: string; displayName: string | null }>;
  loadedAt: number;
};

const STATE = ADMIN_STATE.platformLlm;

function success(setState: CatalogSetState, notice: PlatformLlmNotice): void {
  setState(STATE.notice, notice);
}

function modelIdRef(value: unknown): { modelId: string } | null {
  const raw = asRecord(value);
  const modelId = typeof raw.modelId === "string" ? raw.modelId.trim() : "";
  return modelId ? { modelId } : null;
}

/** Selected setup models: preserves the source (default fetched) for the shared setup commands. */
function setupModelInputs(value: unknown) {
  return (Array.isArray(value) ? value : []).flatMap((entry) => {
    const raw = asRecord(entry);
    const modelId = String(raw.modelId ?? "").trim();
    if (!modelId) return [];
    const displayName =
      typeof raw.displayName === "string" && raw.displayName.trim()
        ? raw.displayName.trim()
        : undefined;
    const source = raw.source === "manual" ? "manual" : "fetched";
    return [{ modelId, ...(displayName ? { displayName } : {}), source }];
  });
}

/** Shared credential fields for the provider and existing-provider setup commands. */
function setupCredentialFields(value: unknown) {
  const raw = asRecord(value);
  const allowlistRaw = raw.modelAllowlist;
  return {
    label: String(raw.label ?? "").trim(),
    apiKey: String(raw.apiKey ?? "").trim(),
    trial: raw.trial === true,
    ...(typeof raw.expiresAt === "string" && raw.expiresAt.trim()
      ? { expiresAt: raw.expiresAt.trim() }
      : {}),
    ...(raw.limits !== undefined ? { limits: raw.limits } : {}),
    defaultModel: modelIdRef(raw.defaultModel),
    modelAllowlist: Array.isArray(allowlistRaw)
      ? allowlistRaw.flatMap((entry) => {
          const ref = modelIdRef(entry);
          return ref ? [ref] : [];
        })
      : null,
  };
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
    setState(STATE.orgUsageError, describeLlmError(error));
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
    setState(STATE.orgError, describeLlmError(error));
    setState(STATE.org, null);
    setState(STATE.orgUsage, null);
    setState(STATE.orgLoading, false);
    return;
  }
  setState(STATE.orgLoading, false);
  await loadOrgUsageFirst(setState, orgId, credentialId);
}

/**
 * Refresh the base lists and then re-derive the currently selected organization's view (override,
 * effective preview, usage). Used after any mutation that can change a tenant's effective policy.
 */
async function refreshLoadedAndOrg(
  setState: CatalogSetState,
  state: Record<string, unknown>,
): Promise<void> {
  await refreshLoaded(setState);
  const current = readStateValue<PlatformLlmOrgView | null>(state, STATE.org);
  if (current) await loadOrg(setState, current.orgId);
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
    setState(STATE.orgUsageError, describeLlmError(error));
  } finally {
    setState(STATE.orgUsageLoading, false);
  }
}

/** Governance patch: pass through so the strict server schema rejects unknown keys/types. */
function normalizeGovernance(value: unknown): Record<string, unknown> {
  const source = asRecord(value);
  const out: Record<string, unknown> = { ...source };
  return out;
}

export const platformLlmActions = guardedActions({
  loadPlatformLlm: (async (params, setState) => {
    const input = asRecord(params);
    const requestedOrgId =
      typeof input.orgId === "string" && input.orgId.trim() ? input.orgId.trim() : null;
    setState(STATE.loading, true);
    setState(STATE.error, null);
    setState(STATE.notice, null);
    try {
      const data = await loadBase();
      setState(STATE.loaded, { ...data, loadedAt: Date.now() });
      // Preserve the selected org across Refresh: a provided selectable org wins, otherwise the
      // first selectable org is auto-loaded. The view and the select derive from `org.orgId`.
      const preferredOrgId =
        requestedOrgId && data.orgs.some((org) => org.orgId === requestedOrgId)
          ? requestedOrgId
          : (data.orgs[0]?.orgId ?? null);
      if (preferredOrgId) {
        await loadOrg(setState, preferredOrgId);
      } else {
        setState(STATE.org, null);
        setState(STATE.orgUsage, null);
        setState(STATE.orgError, null);
        setState(STATE.orgUsageError, null);
      }
    } catch (error) {
      setState(STATE.error, describeLlmError(error));
      setState(STATE.loaded, null);
    } finally {
      setState(STATE.loading, false);
    }
  }) satisfies CatalogActionHandler,

  previewPlatformLlmProviderSetup: (async (params, setState) => {
    const input = asRecord(params);
    const apiKey = String(input.apiKey ?? "").trim();
    const providerId =
      typeof input.providerId === "string" && input.providerId.trim()
        ? input.providerId.trim()
        : null;
    let body: LlmPlatformProviderSetupPreviewInput;
    if (providerId) {
      body = { providerId, apiKey };
    } else {
      const raw = asRecord(input.provider);
      const name = String(raw.name ?? "").trim();
      const kind = raw.kind === "anthropic" ? "anthropic" : "openai_compatible";
      const baseUrl =
        typeof raw.baseUrl === "string" && raw.baseUrl.trim() ? raw.baseUrl.trim() : null;
      body = { provider: { name, kind, ...(baseUrl ? { baseUrl } : {}) }, apiKey };
    }
    const result = await previewPlatformLlmProviderSetup(body);
    setState(STATE.setupPreview, {
      providerId,
      credentialVerified: result.credentialVerified,
      verificationMethod: result.verificationMethod,
      latencyMs: result.latencyMs,
      models: result.models,
      loadedAt: Date.now(),
    } satisfies PlatformLlmSetupPreviewView);
  }) satisfies CatalogActionHandler,

  createPlatformLlmProviderSetup: (async (params, setState, state) => {
    const input = asRecord(params);
    const providerRaw = asRecord(input.provider);
    const body = llmPlatformProviderSetupInputSchema.parse({
      provider: {
        name: String(providerRaw.name ?? "").trim(),
        kind: providerRaw.kind === "anthropic" ? "anthropic" : "openai_compatible",
        ...(typeof providerRaw.baseUrl === "string" && providerRaw.baseUrl.trim()
          ? { baseUrl: providerRaw.baseUrl.trim() }
          : {}),
      },
      credential: setupCredentialFields(input.credential),
      models: setupModelInputs(input.models),
      ...(input.verification === "skip" ? { verification: "skip" } : {}),
    });
    await createPlatformLlmProviderSetup(body);
    await refreshLoadedAndOrg(setState, state);
    success(setState, { kind: "providerSetupCreated" });
  }) satisfies CatalogActionHandler,

  createPlatformLlmCredentialSetup: (async (params, setState, state) => {
    const input = asRecord(params);
    const body = llmPlatformCredentialSetupInputSchema.parse({
      providerId: String(input.providerId ?? "").trim(),
      credential: setupCredentialFields(input.credential),
      models: setupModelInputs(input.models),
      ...(input.verification === "skip" ? { verification: "skip" } : {}),
    });
    await createPlatformLlmCredentialSetup(body);
    await refreshLoadedAndOrg(setState, state);
    success(setState, { kind: "credentialCreated" });
  }) satisfies CatalogActionHandler,

  updatePlatformLlmProvider: (async (params, setState, state) => {
    const input = asRecord(params);
    await updatePlatformLlmProvider(
      String(input.providerId ?? ""),
      withClears(normalizeProviderUpdate(input.patch), input.clear, [
        "baseUrl",
      ]) as unknown as LlmProviderUpdateInput,
    );
    await refreshLoadedAndOrg(setState, state);
    success(setState, { kind: "providerUpdated" });
  }) satisfies CatalogActionHandler,

  setPlatformLlmProviderStatus: (async (params, setState, state) => {
    const input = asRecord(params);
    await updatePlatformLlmProvider(String(input.providerId ?? ""), {
      status: input.status === "active" ? "active" : "disabled",
    });
    await refreshLoadedAndOrg(setState, state);
    success(setState, { kind: "providerStatusUpdated" });
  }) satisfies CatalogActionHandler,

  createPlatformLlmCredential: (async (params, setState, state) => {
    const input = asRecord(params);
    const body = {
      providerId: String(input.providerId ?? ""),
      label: String(input.label ?? "").trim(),
      apiKey: String(input.apiKey ?? "").trim(),
      ...(input.funding !== undefined ? { funding: input.funding } : {}),
      ...(input.trial !== undefined ? { trial: input.trial } : {}),
      ...(input.expiresAt !== undefined ? { expiresAt: input.expiresAt } : {}),
      ...(input.modelAllowlist !== undefined ? { modelAllowlist: input.modelAllowlist } : {}),
      ...(input.defaultModel !== undefined ? { defaultModel: input.defaultModel } : {}),
      ...(input.limits !== undefined ? { limits: input.limits } : {}),
    } as LlmCredentialCreateInput;
    await createPlatformLlmCredential(body);
    await refreshLoadedAndOrg(setState, state);
    success(setState, { kind: "credentialCreated" });
  }) satisfies CatalogActionHandler,

  updatePlatformLlmCredential: (async (params, setState, state) => {
    const input = asRecord(params);
    await updatePlatformLlmCredential(
      String(input.credentialId ?? ""),
      withClears(normalizeCredentialUpdate(input.patch), input.clear, [
        "defaultModel",
        "modelAllowlist",
      ]) as LlmCredentialUpdateInput,
    );
    await refreshLoadedAndOrg(setState, state);
    success(setState, { kind: "credentialUpdated" });
  }) satisfies CatalogActionHandler,

  governPlatformLlmCredential: (async (params, setState, state) => {
    const input = asRecord(params);
    await updatePlatformLlmCredentialGovernance(
      String(input.credentialId ?? ""),
      withClears(normalizeGovernance(input.patch), input.clear, [
        "expiresAt",
        "disabledReason",
      ]) as LlmPlatformCredentialGovernanceInput,
    );
    await refreshLoadedAndOrg(setState, state);
    success(setState, { kind: "credentialGovernanceUpdated" });
  }) satisfies CatalogActionHandler,

  setPlatformLlmCredentialStatus: (async (params, setState, state) => {
    const input = asRecord(params);
    const status = input.status === "active" ? "active" : "disabled";
    await setPlatformLlmCredentialStatus(
      String(input.credentialId ?? ""),
      status,
      typeof input.reason === "string" ? input.reason : undefined,
    );
    await refreshLoadedAndOrg(setState, state);
    success(setState, { kind: "credentialStatusUpdated" });
  }) satisfies CatalogActionHandler,

  rotatePlatformLlmCredential: (async (params, setState, state) => {
    const input = asRecord(params);
    await rotatePlatformLlmCredential(
      String(input.credentialId ?? ""),
      String(input.apiKey ?? "").trim(),
    );
    await refreshLoadedAndOrg(setState, state);
    success(setState, { kind: "credentialRotated" });
  }) satisfies CatalogActionHandler,

  revokePlatformLlmCredential: (async (params, setState, state) => {
    const input = asRecord(params);
    await revokePlatformLlmCredential(
      String(input.credentialId ?? ""),
      typeof input.reason === "string" ? input.reason : undefined,
    );
    await refreshLoadedAndOrg(setState, state);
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
        credentialVerified: result.credentialVerified,
        verificationMethod: result.verificationMethod,
        latencyMs: result.latencyMs,
        modelCount: result.models.length,
        error: null,
        loadedAt: Date.now(),
      } satisfies PlatformLlmTestResultView);
    } catch (error) {
      setState(STATE.testResult, {
        credentialId,
        ok: false,
        credentialVerified: false,
        verificationMethod: "none",
        latencyMs: null,
        modelCount: 0,
        error: describeLlmError(error),
        loadedAt: Date.now(),
      } satisfies PlatformLlmTestResultView);
    }
  }) satisfies CatalogActionHandler,

  refreshPlatformLlmCredentialModels: (async (params, setState, state) => {
    const input = asRecord(params);
    const credentialId = String(input.credentialId ?? "");
    try {
      await runModelRefresh({
        trigger: () => refreshPlatformLlmCredentialModels(credentialId),
        read: () => fetchPlatformLlmCredentialModelRefresh(credentialId),
        refresh: () => refreshLoadedAndOrg(setState, state),
        notice: (notice) => {
          if (notice.kind === "queued") {
            success(setState, { kind: "modelsRefreshQueued" });
          } else if (notice.kind === "reconciled") {
            success(setState, { kind: "modelsRefreshReconciled" });
          } else {
            success(setState, {
              kind: "modelsRefreshed",
              fetched: notice.fetched,
              markedUnavailable: notice.markedUnavailable,
            });
          }
        },
      });
    } catch (error) {
      // A failed attempt must not leave the earlier "queued" notice looking like the final state.
      setState(STATE.notice, null);
      throw error;
    }
  }) satisfies CatalogActionHandler,

  addPlatformLlmModel: (async (params, setState, state) => {
    const input = asRecord(params);
    await addPlatformLlmModel({
      providerId: String(input.providerId ?? ""),
      modelId: String(input.modelId ?? "").trim(),
      ...(typeof input.displayName === "string" && input.displayName.trim()
        ? { displayName: input.displayName.trim() }
        : {}),
    });
    await refreshLoadedAndOrg(setState, state);
    success(setState, { kind: "modelAdded" });
  }) satisfies CatalogActionHandler,

  setPlatformLlmModelAvailability: (async (params, setState, state) => {
    const input = asRecord(params);
    await setPlatformLlmModelAvailability({
      providerId: String(input.providerId ?? ""),
      modelId: String(input.modelId ?? ""),
      available: input.available === true,
    });
    await refreshLoadedAndOrg(setState, state);
    success(setState, { kind: "modelAvailabilityUpdated" });
  }) satisfies CatalogActionHandler,

  setPlatformLlmDefaultCredential: (async (params, setState, state) => {
    const input = asRecord(params);
    const credentialId = String(input.credentialId ?? "").trim();
    if (!credentialId) return;
    await savePlatformLlmPolicy({ defaultCredentialId: credentialId });
    await refreshLoadedAndOrg(setState, state);
    success(setState, { kind: "defaultCredentialSet" });
  }) satisfies CatalogActionHandler,

  savePlatformLlmPolicy: (async (params, setState, state) => {
    const input = asRecord(params);
    const body = withClears(asRecord(input.patch), input.clear, [
      "defaultModel",
      "defaultCredentialId",
      "allowedModels",
      "allowedProviders",
      "alertThresholds",
    ]);
    await savePlatformLlmPolicy(body as LlmPlatformPolicyInput);
    await refreshLoadedAndOrg(setState, state);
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
    const body = withClears(asRecord(input.patch), input.clear, [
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
    const view = readStateValue<PlatformOrgUsageView | null>(state, STATE.orgUsage);
    if (!view?.nextCursor) return;
    await loadUsagePage(setState, view, view.index + 1, view.nextCursor);
  }) satisfies CatalogActionHandler,

  previousPlatformOrgUsagePage: (async (_params, setState, state) => {
    const view = readStateValue<PlatformOrgUsageView | null>(state, STATE.orgUsage);
    if (!view || view.index <= 0) return;
    await loadUsagePage(setState, view, view.index - 1, view.cursors[view.index - 1] ?? null);
  }) satisfies CatalogActionHandler,
});
