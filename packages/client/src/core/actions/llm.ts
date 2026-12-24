import type {
  LlmCredentialDto,
  LlmCredentialUpdateInput,
  LlmEffectivePolicyDto,
  LlmModelDto,
  LlmModelRef,
  LlmOrgCredentialCreateInput,
  LlmOrgMemberPolicyDto,
  LlmOrgMemberPolicyInput,
  LlmOrgPolicyDto,
  LlmOrgPolicyInput,
  LlmProviderCreateInput,
  LlmProviderDto,
  LlmProviderUpdateInput,
  LlmUsagePage,
  LlmUsageRowDto,
  LlmUsageSummaryDto,
} from "@noname/contracts";
import {
  addLlmModel,
  createLlmCredential,
  createLlmProvider,
  fetchLlmCredentials,
  fetchLlmEffectivePolicy,
  fetchLlmMemberPolicy,
  fetchLlmModels,
  fetchLlmOrgPolicy,
  fetchLlmProviders,
  fetchLlmUsage,
  refreshLlmCredentialModels,
  rotateLlmCredential,
  saveLlmMemberPolicy,
  saveLlmOrgPolicy,
  setLlmCredentialLifecycle,
  setLlmModelAvailability,
  testLlmCredential,
  updateLlmCredential,
  updateLlmProvider,
} from "../../auth/llm-settings";
import { fetchTeamUsers, type TeamUser } from "../../auth/team-users";
import { ADMIN_STATE } from "../admin-state";
import type { CatalogActionHandler, CatalogSetState } from "./types";

/**
 * Tenant AI & LLM console actions (`/admin/settings/integrations`).
 *
 * Components never fetch: every request is an action here, written to `$state` under
 * `ADMIN_STATE.integrations.llm`. Successes are stored as a structured `notice` (the component maps
 * the kind to its flat label props); failures throw so `useCatalogSubmit` shows the server message
 * (a policy PATCH's all-or-nothing 400 therefore surfaces verbatim).
 */

export type LlmNotice =
  | { kind: "providerCreated" }
  | { kind: "providerUpdated" }
  | { kind: "credentialCreated" }
  | { kind: "credentialUpdated" }
  | { kind: "credentialRotated" }
  | { kind: "credentialDisabled" }
  | { kind: "credentialEnabled" }
  | { kind: "credentialRevoked" }
  | { kind: "modelsRefreshed"; fetched: number; markedUnavailable: number }
  | { kind: "modelAdded" }
  | { kind: "modelAvailabilityUpdated" }
  | { kind: "policySaved" }
  | { kind: "memberPolicySaved" };

export type LlmConsoleLoaded = {
  providers: LlmProviderDto[];
  credentials: LlmCredentialDto[];
  models: LlmModelDto[];
  policy: LlmOrgPolicyDto;
  effective: LlmEffectivePolicyDto;
  members: TeamUser[];
  loadedAt: number;
};

export type LlmMemberPolicyView = {
  userId: string;
  policy: LlmOrgMemberPolicyDto | null;
  loadedAt: number;
};

export type LlmUsageView = {
  items: LlmUsageRowDto[];
  nextCursor: string | null;
  summary: LlmUsageSummaryDto;
  /** The server-resolved month this page and summary describe; sent explicitly on cursor continuation. */
  period: string;
  scope: "org" | "own";
  credentialId: string | null;
  /** Cursor history: index 0 is the first page (`null`); `nextCursor` from page N is appended on Next. */
  cursors: Array<string | null>;
  index: number;
  loadedAt: number;
};

export type LlmTestResultView = {
  credentialId: string;
  ok: boolean;
  latencyMs: number | null;
  modelCount: number;
  error: string | null;
  loadedAt: number;
};

const STATE = ADMIN_STATE.integrations.llm;

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function asRecord(params: unknown): Record<string, unknown> {
  return params && typeof params === "object" ? (params as Record<string, unknown>) : {};
}

/**
 * Apply explicit top-level `null` clears to a nested patch body.
 *
 * json-render's `resolveDynamicValue` maps a top-level `null` action param to `undefined`, which
 * `JSON.stringify` then drops — a PATCH/PUT would read it as "omitted" instead of "clear". The
 * consoles therefore name nullable top-level fields in a separate `clear` list (nested `null`s
 * inside `patch`, e.g. a limits dimension or a `defaultCredentialPerProvider` entry, survive as-is).
 */
export function withClears(
  patch: Record<string, unknown>,
  clear: unknown,
  allowed: readonly string[],
): Record<string, unknown> {
  const body: Record<string, unknown> = { ...patch };
  if (Array.isArray(clear)) {
    for (const key of clear) {
      if (typeof key === "string" && allowed.includes(key)) body[key] = null;
    }
  }
  return body;
}

export function normalizeLimits(value: unknown): LlmCredentialUpdateInput["limits"] | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const source = value as Record<string, unknown>;
  const out: Record<string, number | null> = {};
  for (const key of ["monthlyTokens", "runTokens", "ratePerMinute", "concurrency"] as const) {
    if (key in source) {
      const raw = source[key];
      if (raw === null || typeof raw === "number") out[key] = raw;
    }
  }
  return out as LlmCredentialUpdateInput["limits"];
}

export function normalizeModelRef(value: unknown): LlmModelRef | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const source = value as Record<string, unknown>;
  if (typeof source.providerId !== "string" || typeof source.modelId !== "string") return undefined;
  if (!source.providerId || !source.modelId) return undefined;
  return { providerId: source.providerId, modelId: source.modelId };
}

async function loadConsole(): Promise<Omit<LlmConsoleLoaded, "loadedAt">> {
  const [providers, credentials, models, policy, effective] = await Promise.all([
    fetchLlmProviders(),
    fetchLlmCredentials(),
    fetchLlmModels(),
    fetchLlmOrgPolicy(),
    fetchLlmEffectivePolicy(),
  ]);
  // The member roster is for the optional per-user policy picker: a caller without team access still
  // gets a working console (the picker simply has no members to offer).
  const members = await fetchTeamUsers({ limit: 200 })
    .then((page) => page.items)
    .catch(() => []);
  return { providers, credentials, models, policy, effective, members };
}

async function refreshConsole(setState: CatalogSetState): Promise<void> {
  const data = await loadConsole();
  setState(STATE.loaded, { ...data, loadedAt: Date.now() });
}

async function loadUsage(
  setState: CatalogSetState,
  query: { scope: "org" | "own"; credentialId: string | null },
): Promise<void> {
  setState(STATE.usageLoading, true);
  setState(STATE.usageError, null);
  try {
    const page = await fetchLlmUsage({
      scope: query.scope,
      ...(query.credentialId ? { credentialId: query.credentialId } : {}),
    });
    setState(STATE.usage, {
      items: page.items,
      nextCursor: page.nextCursor,
      summary: page.summary,
      period: page.summary.period,
      scope: query.scope,
      credentialId: query.credentialId,
      cursors: [null],
      index: 0,
      loadedAt: Date.now(),
    } satisfies LlmUsageView);
  } catch (error) {
    setState(STATE.usageError, message(error));
    setState(STATE.usage, null);
  } finally {
    setState(STATE.usageLoading, false);
  }
}

async function loadUsagePage(
  setState: CatalogSetState,
  view: LlmUsageView,
  targetIndex: number,
  cursor: string | null,
): Promise<void> {
  setState(STATE.usageLoading, true);
  setState(STATE.usageError, null);
  try {
    // The period is passed explicitly on every cursor continuation so a month rollover cannot
    // silently re-scope the page or refuse the cursor (`INVALID_CURSOR wrong_query`).
    const page = await fetchLlmUsage({
      scope: view.scope,
      ...(view.credentialId ? { credentialId: view.credentialId } : {}),
      period: view.period,
      ...(cursor ? { cursor } : {}),
    });
    const cursors = [...view.cursors];
    cursors[targetIndex] = cursor;
    setState(STATE.usage, {
      items: page.items,
      nextCursor: page.nextCursor,
      summary: page.summary,
      period: page.summary.period,
      scope: view.scope,
      credentialId: view.credentialId,
      cursors,
      index: targetIndex,
      loadedAt: Date.now(),
    } satisfies LlmUsageView);
  } catch (error) {
    setState(STATE.usageError, message(error));
  } finally {
    setState(STATE.usageLoading, false);
  }
}

function success(setState: CatalogSetState, notice: LlmNotice): void {
  setState(STATE.notice, notice);
}

export const llmActions = {
  loadLlmSettings: (async (_params, setState) => {
    setState(STATE.loading, true);
    setState(STATE.error, null);
    setState(STATE.notice, null);
    try {
      const data = await loadConsole();
      setState(STATE.loaded, { ...data, loadedAt: Date.now() });
      await loadUsage(setState, { scope: "org", credentialId: null });
    } catch (error) {
      setState(STATE.error, message(error));
      setState(STATE.loaded, null);
    } finally {
      setState(STATE.loading, false);
    }
  }) satisfies CatalogActionHandler,

  createLlmProvider: (async (params, setState) => {
    const input = asRecord(params);
    const body: LlmProviderCreateInput = {
      name: String(input.name ?? "").trim(),
      kind: input.kind === "anthropic" ? "anthropic" : "openai_compatible",
      ...(typeof input.baseUrl === "string" && input.baseUrl.trim()
        ? { baseUrl: input.baseUrl.trim() }
        : {}),
    };
    await createLlmProvider(body);
    await refreshConsole(setState);
    success(setState, { kind: "providerCreated" });
  }) satisfies CatalogActionHandler,

  updateLlmProvider: (async (params, setState) => {
    const input = asRecord(params);
    const providerId = String(input.providerId ?? "");
    const patch = normalizeProviderUpdate(input.patch);
    await updateLlmProvider(
      providerId,
      withClears(patch, input.clear, ["baseUrl"]) as LlmProviderUpdateInput,
    );
    await refreshConsole(setState);
    success(setState, { kind: "providerUpdated" });
  }) satisfies CatalogActionHandler,

  createLlmCredential: (async (params, setState) => {
    const input = asRecord(params);
    const body: LlmOrgCredentialCreateInput = {
      providerId: String(input.providerId ?? ""),
      label: String(input.label ?? "").trim(),
      apiKey: String(input.apiKey ?? "").trim(),
      ...(Array.isArray(input.modelAllowlist)
        ? { modelAllowlist: normalizeAllowlist(input.modelAllowlist) }
        : {}),
      ...(normalizeModelRef(input.defaultModel)
        ? { defaultModel: normalizeModelRef(input.defaultModel) }
        : {}),
      ...(normalizeLimits(input.limits) ? { limits: normalizeLimits(input.limits) } : {}),
    };
    await createLlmCredential(body);
    await refreshConsole(setState);
    success(setState, { kind: "credentialCreated" });
  }) satisfies CatalogActionHandler,

  updateLlmCredential: (async (params, setState) => {
    const input = asRecord(params);
    const credentialId = String(input.credentialId ?? "");
    const patch = normalizeCredentialUpdate(input.patch);
    await updateLlmCredential(
      credentialId,
      withClears(patch, input.clear, [
        "defaultModel",
        "modelAllowlist",
      ]) as LlmCredentialUpdateInput,
    );
    await refreshConsole(setState);
    success(setState, { kind: "credentialUpdated" });
  }) satisfies CatalogActionHandler,

  rotateLlmCredential: (async (params, setState) => {
    const input = asRecord(params);
    await rotateLlmCredential(String(input.credentialId ?? ""), String(input.apiKey ?? "").trim());
    await refreshConsole(setState);
    success(setState, { kind: "credentialRotated" });
  }) satisfies CatalogActionHandler,

  disableLlmCredential: (async (params, setState) => {
    const input = asRecord(params);
    await setLlmCredentialLifecycle(
      String(input.credentialId ?? ""),
      "disable",
      typeof input.reason === "string" ? input.reason : undefined,
    );
    await refreshConsole(setState);
    success(setState, { kind: "credentialDisabled" });
  }) satisfies CatalogActionHandler,

  enableLlmCredential: (async (params, setState) => {
    const input = asRecord(params);
    await setLlmCredentialLifecycle(String(input.credentialId ?? ""), "enable");
    await refreshConsole(setState);
    success(setState, { kind: "credentialEnabled" });
  }) satisfies CatalogActionHandler,

  revokeLlmCredential: (async (params, setState) => {
    const input = asRecord(params);
    await setLlmCredentialLifecycle(
      String(input.credentialId ?? ""),
      "revoke",
      typeof input.reason === "string" ? input.reason : undefined,
    );
    await refreshConsole(setState);
    success(setState, { kind: "credentialRevoked" });
  }) satisfies CatalogActionHandler,

  testLlmCredential: (async (params, setState) => {
    const input = asRecord(params);
    const credentialId = String(input.credentialId ?? "");
    try {
      const result = await testLlmCredential(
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
      } satisfies LlmTestResultView);
    } catch (error) {
      setState(STATE.testResult, {
        credentialId,
        ok: false,
        latencyMs: null,
        modelCount: 0,
        error: message(error),
        loadedAt: Date.now(),
      } satisfies LlmTestResultView);
    }
  }) satisfies CatalogActionHandler,

  refreshLlmCredentialModels: (async (params, setState) => {
    const input = asRecord(params);
    const result = await refreshLlmCredentialModels(String(input.credentialId ?? ""));
    await refreshConsole(setState);
    success(setState, {
      kind: "modelsRefreshed",
      fetched: result.fetched,
      markedUnavailable: result.markedUnavailable,
    });
  }) satisfies CatalogActionHandler,

  addLlmModel: (async (params, setState) => {
    const input = asRecord(params);
    await addLlmModel({
      providerId: String(input.providerId ?? ""),
      modelId: String(input.modelId ?? "").trim(),
      ...(typeof input.displayName === "string" && input.displayName.trim()
        ? { displayName: input.displayName.trim() }
        : {}),
    });
    await refreshConsole(setState);
    success(setState, { kind: "modelAdded" });
  }) satisfies CatalogActionHandler,

  setLlmModelAvailability: (async (params, setState) => {
    const input = asRecord(params);
    await setLlmModelAvailability({
      providerId: String(input.providerId ?? ""),
      modelId: String(input.modelId ?? ""),
      available: input.available === true,
    });
    await refreshConsole(setState);
    success(setState, { kind: "modelAvailabilityUpdated" });
  }) satisfies CatalogActionHandler,

  saveLlmOrgPolicy: (async (params, setState) => {
    const input = asRecord(params);
    const patch = normalizeOrgPolicyPatch(input.patch);
    const body = withClears(patch, input.clear, [
      "defaultModel",
      "allowedModels",
      "defaultCredentialId",
      "alertThresholds",
    ]);
    await saveLlmOrgPolicy(body as LlmOrgPolicyInput);
    await refreshConsole(setState);
    success(setState, { kind: "policySaved" });
  }) satisfies CatalogActionHandler,

  loadLlmMemberPolicy: (async (params, setState) => {
    const input = asRecord(params);
    const userId = String(input.userId ?? "").trim();
    if (!userId) {
      setState(STATE.memberPolicy, null);
      return;
    }
    setState(STATE.memberPolicyLoading, true);
    setState(STATE.memberPolicyError, null);
    try {
      const policy = await fetchLlmMemberPolicy(userId);
      setState(STATE.memberPolicy, {
        userId,
        policy,
        loadedAt: Date.now(),
      } satisfies LlmMemberPolicyView);
    } catch (error) {
      setState(STATE.memberPolicyError, message(error));
      setState(STATE.memberPolicy, null);
    } finally {
      setState(STATE.memberPolicyLoading, false);
    }
  }) satisfies CatalogActionHandler,

  saveLlmMemberPolicy: (async (params, setState) => {
    const input = asRecord(params);
    const userId = String(input.userId ?? "").trim();
    const patch = normalizeMemberPolicyPatch(input.patch);
    const body = withClears(patch, input.clear, [
      "allowedModels",
      "defaultModel",
      "defaultCredentialId",
    ]);
    const policy = await saveLlmMemberPolicy(userId, body as LlmOrgMemberPolicyInput);
    setState(STATE.memberPolicy, {
      userId,
      policy,
      loadedAt: Date.now(),
    } satisfies LlmMemberPolicyView);
    success(setState, { kind: "memberPolicySaved" });
  }) satisfies CatalogActionHandler,

  loadLlmUsage: (async (params, setState) => {
    const input = asRecord(params);
    await loadUsage(setState, {
      scope: input.scope === "own" ? "own" : "org",
      credentialId:
        typeof input.credentialId === "string" && input.credentialId ? input.credentialId : null,
    });
  }) satisfies CatalogActionHandler,

  nextLlmUsagePage: (async (_params, setState, state) => {
    const view = state[STATE.usage] as LlmUsageView | null | undefined;
    if (!view?.nextCursor) return;
    await loadUsagePage(setState, view, view.index + 1, view.nextCursor);
  }) satisfies CatalogActionHandler,

  previousLlmUsagePage: (async (_params, setState, state) => {
    const view = state[STATE.usage] as LlmUsageView | null | undefined;
    if (!view || view.index <= 0) return;
    await loadUsagePage(setState, view, view.index - 1, view.cursors[view.index - 1] ?? null);
  }) satisfies CatalogActionHandler,
};

export function normalizeAllowlist(value: unknown[]): LlmModelRef[] {
  return value.map(normalizeModelRef).filter((entry): entry is LlmModelRef => entry !== undefined);
}

export function normalizeProviderUpdate(value: unknown): Record<string, unknown> {
  const source = asRecord(value);
  const out: Record<string, unknown> = {};
  if (typeof source.name === "string") out.name = source.name.trim();
  if (source.kind === "openai_compatible" || source.kind === "anthropic") out.kind = source.kind;
  if (typeof source.baseUrl === "string") out.baseUrl = source.baseUrl.trim();
  if (source.status === "active" || source.status === "disabled") out.status = source.status;
  return out;
}

export function normalizeCredentialUpdate(value: unknown): Record<string, unknown> {
  const source = asRecord(value);
  const out: Record<string, unknown> = {};
  if (typeof source.label === "string") out.label = source.label.trim();
  if (Array.isArray(source.modelAllowlist)) {
    if (source.modelAllowlist.length === 0) out.modelAllowlist = [];
    else out.modelAllowlist = normalizeAllowlist(source.modelAllowlist);
  }
  const defaultModel = normalizeModelRef(source.defaultModel);
  if (defaultModel) out.defaultModel = defaultModel;
  const limits = normalizeLimits(source.limits);
  if (limits) out.limits = limits;
  return out;
}

export function normalizeScopedMap(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

function normalizeOrgPolicyPatch(value: unknown): Record<string, unknown> {
  const source = asRecord(value);
  const out: Record<string, unknown> = {};
  const defaultModel = normalizeModelRef(source.defaultModel);
  if (defaultModel) out.defaultModel = defaultModel;
  if (Array.isArray(source.allowedModels))
    out.allowedModels = normalizeAllowlist(source.allowedModels);
  const limits = normalizeLimits(source.limits);
  if (limits) out.limits = limits;
  if (typeof source.defaultCredentialId === "string")
    out.defaultCredentialId = source.defaultCredentialId;
  const perProvider = normalizeScopedMap(source.defaultCredentialPerProvider);
  if (perProvider) out.defaultCredentialPerProvider = perProvider;
  const userDefaults = normalizeLimits(source.userDefaults);
  if (userDefaults) out.userDefaults = userDefaults;
  const agentTypeOverrides = normalizeScopedMap(source.agentTypeOverrides);
  if (agentTypeOverrides) out.agentTypeOverrides = agentTypeOverrides;
  const channelOverrides = normalizeScopedMap(source.channelOverrides);
  if (channelOverrides) out.channelOverrides = channelOverrides;
  if (typeof source.allowPlatformFallback === "boolean") {
    out.allowPlatformFallback = source.allowPlatformFallback;
  }
  const alertThresholds = normalizeAlertThresholds(source.alertThresholds);
  if (alertThresholds) out.alertThresholds = alertThresholds;
  return out;
}

export function normalizeAlertThresholds(
  value: unknown,
): { monthlyTokensPercent: number | null } | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const percent = (value as Record<string, unknown>).monthlyTokensPercent;
  if (percent === null || typeof percent === "number") return { monthlyTokensPercent: percent };
  return undefined;
}

function normalizeMemberPolicyPatch(value: unknown): Record<string, unknown> {
  const source = asRecord(value);
  const out: Record<string, unknown> = {};
  const limits = normalizeLimits(source.limits);
  if (limits) out.limits = limits;
  if (Array.isArray(source.allowedModels))
    out.allowedModels = normalizeAllowlist(source.allowedModels);
  const defaultModel = normalizeModelRef(source.defaultModel);
  if (defaultModel) out.defaultModel = defaultModel;
  if (typeof source.defaultCredentialId === "string")
    out.defaultCredentialId = source.defaultCredentialId;
  return out;
}

/** Re-exported for tests that drive the page state directly. */
export type { LlmUsagePage };
