import type {
  LlmCredentialDto,
  LlmEffectivePolicyDto,
  LlmModelDto,
  LlmOrgCredentialCreateInput,
  LlmOrgMemberPolicyDto,
  LlmOrgMemberPolicyInput,
  LlmOrgPolicyDto,
  LlmOrgPolicyInput,
  LlmProviderCreateInput,
  LlmProviderDto,
  LlmProviderModelImportInput,
  LlmProviderUpdateInput,
  LlmUsageRowDto,
  LlmUsageSummaryDto,
} from "@noname/contracts";
import {
  addLlmModel,
  createLlmCredential,
  createLlmProvider,
  fetchLlmCredentialModelRefresh,
  fetchLlmCredentials,
  fetchLlmEffectivePolicy,
  fetchLlmMemberPolicy,
  fetchLlmModels,
  fetchLlmOrgPolicy,
  fetchLlmProviders,
  fetchLlmUsage,
  importLlmProviderModels,
  previewLlmProviderModels,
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
import { runModelRefresh } from "./llm-refresh";
import type { CatalogActionHandler, CatalogSetState } from "./types";

/**
 * Tenant AI & LLM console actions (`/admin/settings/ai`).
 *
 * Components never fetch: every request is an action here, written to `$state` under
 * `ADMIN_STATE.integrations.llm`. Successes are stored as a structured `notice` (the component maps
 * the kind to its flat label props); failures throw with the server code preserved
 * (`CODE: message`) so `useCatalogSubmit` renders the typed refusal.
 *
 * PATCH/PUT bodies are passed through to the server's strict schemas **unnormalized**: a typo or a
 * wrong-typed nested value (e.g. `userLimits: {"u":{"monthlyTokens":"5000"}}`) must reach the server
 * and come back as a 400, not be silently stripped into an empty object with a 200.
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
  | { kind: "modelsRefreshQueued" }
  | { kind: "modelsRefreshReconciled" }
  | { kind: "modelAdded" }
  | { kind: "modelsImported"; count: number }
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
  /** Roster read failure (the member picker falls back to a typed user id). */
  membersError: string | null;
  /** The roster had more pages than the bounded walk fetched. */
  membersTruncated: boolean;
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

/** Unfiltered org-scope summary used for per-key "remaining this month" (never the filtered view). */
export type LlmKeySummaryView = {
  summary: LlmUsageSummaryDto;
  period: string;
  loadedAt: number;
};

export type LlmTestResultView = {
  credentialId: string;
  ok: boolean;
  credentialVerified: boolean;
  verificationMethod: "models-endpoint" | "authenticated-endpoint" | "none";
  latencyMs: number | null;
  modelCount: number;
  error: string | null;
  loadedAt: number;
};

/** Read-only provider+key model discovery for the Add API key form (never stores the key). */
export type LlmModelPreviewView = {
  providerId: string;
  models: Array<{ modelId: string; displayName: string | null }>;
  credentialVerified: boolean;
  verificationMethod: "models-endpoint" | "authenticated-endpoint" | "none";
  latencyMs: number;
  loadedAt: number;
};

const STATE = ADMIN_STATE.integrations.llm;
const MEMBER_PAGE_LIMIT = 200;
const MEMBER_MAX_PAGES = 10;

/** `CODE: message` for a typed server/transport failure (`ApiFailureError` carries `code`). */
export function describeLlmError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (error && typeof error === "object" && "code" in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && code.length > 0) return `${code}: ${message}`;
  }
  return message;
}

export function asRecord(params: unknown): Record<string, unknown> {
  return params && typeof params === "object" ? (params as Record<string, unknown>) : {};
}

/**
 * Read a `$state` path from the value json-render hands an action.
 *
 * The real store's snapshot is a nested tree (`/admin/integrations/llm/usage` →
 * `state.admin.integrations.llm.usage`), while unit harnesses pass a flat `path → value` map.
 * Try the flat key first, then walk the nested path, so pagination and org-reload logic work in both.
 */
export function readStateValue<T>(state: Record<string, unknown>, path: string): T | undefined {
  if (path in state) return state[path] as T;
  let current: unknown = state;
  for (const segment of path.split("/").filter(Boolean)) {
    if (current === null || current === undefined || typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current as T | undefined;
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

/** Wrap every handler so a thrown failure carries its typed code in the message. */
export function guardedActions<T extends Record<string, CatalogActionHandler>>(actions: T): T {
  const wrapped: Record<string, CatalogActionHandler> = {};
  for (const [name, handler] of Object.entries(actions)) {
    wrapped[name] = async (params, setState, state) => {
      try {
        await handler(params, setState, state);
      } catch (error) {
        throw new Error(describeLlmError(error), { cause: error });
      }
    };
  }
  return wrapped as T;
}

export function normalizeProviderUpdate(value: unknown): Record<string, unknown> {
  const source = asRecord(value);
  const out: Record<string, unknown> = { ...source };
  if (typeof out.name === "string") out.name = out.name.trim();
  if (typeof out.baseUrl === "string") out.baseUrl = out.baseUrl.trim();
  return out;
}

export function normalizeCredentialUpdate(value: unknown): Record<string, unknown> {
  const source = asRecord(value);
  const out: Record<string, unknown> = { ...source };
  if (typeof out.label === "string") out.label = out.label.trim();
  return out;
}

async function loadMembers(): Promise<
  Pick<LlmConsoleLoaded, "members" | "membersError" | "membersTruncated">
> {
  try {
    let page = await fetchTeamUsers({ limit: MEMBER_PAGE_LIMIT });
    const members: TeamUser[] = [...page.items];
    let pages = 1;
    while (page.nextCursor && pages < MEMBER_MAX_PAGES) {
      page = await fetchTeamUsers({ limit: MEMBER_PAGE_LIMIT, cursor: page.nextCursor });
      members.push(...page.items);
      pages += 1;
    }
    return { members, membersError: null, membersTruncated: Boolean(page.nextCursor) };
  } catch (error) {
    return { members: [], membersError: describeLlmError(error), membersTruncated: false };
  }
}

async function loadConsole(): Promise<Omit<LlmConsoleLoaded, "loadedAt">> {
  const [providers, credentials, models, policy, effective, roster] = await Promise.all([
    fetchLlmProviders(),
    fetchLlmCredentials(),
    fetchLlmModels(),
    fetchLlmOrgPolicy(),
    fetchLlmEffectivePolicy(),
    loadMembers(),
  ]);
  return { providers, credentials, models, policy, effective, ...roster };
}

async function refreshConsole(setState: CatalogSetState): Promise<void> {
  const data = await loadConsole();
  setState(STATE.loaded, { ...data, loadedAt: Date.now() });
}

/** Load one usage page; returns its complete summary (for the unfiltered key-remaining reuse). */
async function loadUsage(
  setState: CatalogSetState,
  query: { scope: "org" | "own"; credentialId: string | null },
): Promise<{ summary: LlmUsageSummaryDto; error: null } | { summary: null; error: string }> {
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
    return { summary: page.summary, error: null };
  } catch (error) {
    const described = describeLlmError(error);
    setState(STATE.usageError, described);
    setState(STATE.usage, null);
    return { summary: null, error: described };
  } finally {
    setState(STATE.usageLoading, false);
  }
}

/**
 * Key remaining is computed from an **unfiltered org-scope** summary: the usage page the user
 * filters to one key (or switches to "Only me") must never make every other key look unspent.
 */
async function loadKeySummary(
  setState: CatalogSetState,
  reuse: { summary: LlmUsageSummaryDto | null; error: string | null },
): Promise<void> {
  if (reuse.summary) {
    setState(STATE.keySummary, {
      summary: reuse.summary,
      period: reuse.summary.period,
      loadedAt: Date.now(),
    } satisfies LlmKeySummaryView);
    setState(STATE.keySummaryError, null);
    return;
  }
  if (reuse.error) {
    // The unfiltered org page failed for the same request; do not retry into a misleading value.
    setState(STATE.keySummaryError, reuse.error);
    setState(STATE.keySummary, null);
    return;
  }
  try {
    const page = await fetchLlmUsage({ scope: "org" });
    setState(STATE.keySummary, {
      summary: page.summary,
      period: page.summary.period,
      loadedAt: Date.now(),
    } satisfies LlmKeySummaryView);
    setState(STATE.keySummaryError, null);
  } catch (error) {
    setState(STATE.keySummaryError, describeLlmError(error));
    setState(STATE.keySummary, null);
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
    setState(STATE.usageError, describeLlmError(error));
  } finally {
    setState(STATE.usageLoading, false);
  }
}

function success(setState: CatalogSetState, notice: LlmNotice): void {
  setState(STATE.notice, notice);
}

export const llmActions = guardedActions({
  loadLlmSettings: (async (params, setState) => {
    const input = asRecord(params);
    const usageScope = input.usageScope === "own" ? "own" : "org";
    const usageCredentialId =
      typeof input.usageCredentialId === "string" && input.usageCredentialId
        ? input.usageCredentialId
        : null;
    setState(STATE.loading, true);
    setState(STATE.error, null);
    setState(STATE.notice, null);
    try {
      const data = await loadConsole();
      setState(STATE.loaded, { ...data, loadedAt: Date.now() });
      const usage = await loadUsage(setState, {
        scope: usageScope,
        credentialId: usageCredentialId,
      });
      await loadKeySummary(
        setState,
        usageScope === "org" && usageCredentialId === null
          ? { summary: usage.summary, error: usage.error }
          : { summary: null, error: null },
      );
    } catch (error) {
      setState(STATE.error, describeLlmError(error));
      setState(STATE.loaded, null);
      setState(STATE.keySummary, null);
      setState(STATE.keySummaryError, describeLlmError(error));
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
    await updateLlmProvider(
      String(input.providerId ?? ""),
      withClears(normalizeProviderUpdate(input.patch), input.clear, [
        "baseUrl",
      ]) as unknown as LlmProviderUpdateInput,
    );
    await refreshConsole(setState);
    success(setState, { kind: "providerUpdated" });
  }) satisfies CatalogActionHandler,

  createLlmCredential: (async (params, setState) => {
    const input = asRecord(params);
    const providerId = String(input.providerId ?? "").trim();
    // D-039: models the form fetched from this organization-owned provider that are not yet
    // catalogue rows are imported in ONE batch call before the credential: the credential's
    // allowlist/default must reference catalogue models, and a failed import must leave no active,
    // unrestricted key behind. The server records them source:"fetched", so a later refresh can
    // retire them; a failed credential create leaves only retirable fetched rows.
    const imports = Array.isArray(input.importModels) ? input.importModels : [];
    const models = imports.flatMap((raw) => {
      const model = asRecord(raw);
      const modelId = String(model.modelId ?? "").trim();
      if (!modelId) return [];
      const displayName =
        typeof model.displayName === "string" && model.displayName.trim()
          ? model.displayName.trim()
          : undefined;
      return [{ modelId, ...(displayName ? { displayName } : {}) }];
    });
    if (models.length > 0) {
      await importLlmProviderModels(providerId, { models });
    }
    const body = {
      providerId,
      label: String(input.label ?? "").trim(),
      apiKey: String(input.apiKey ?? "").trim(),
      ...(input.modelAllowlist !== undefined ? { modelAllowlist: input.modelAllowlist } : {}),
      ...(input.defaultModel !== undefined ? { defaultModel: input.defaultModel } : {}),
      ...(input.limits !== undefined ? { limits: input.limits } : {}),
    } as LlmOrgCredentialCreateInput;
    await createLlmCredential(body);
    await refreshConsole(setState);
    success(setState, { kind: "credentialCreated" });
  }) satisfies CatalogActionHandler,

  updateLlmCredential: (async (params, setState) => {
    const input = asRecord(params);
    await updateLlmCredential(
      String(input.credentialId ?? ""),
      withClears(normalizeCredentialUpdate(input.patch), input.clear, [
        "defaultModel",
        "modelAllowlist",
      ]) as never,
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
        credentialVerified: result.credentialVerified,
        verificationMethod: result.verificationMethod,
        latencyMs: result.latencyMs,
        modelCount: result.models.length,
        error: null,
        loadedAt: Date.now(),
      } satisfies LlmTestResultView);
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
      } satisfies LlmTestResultView);
    }
  }) satisfies CatalogActionHandler,

  previewLlmProviderModels: (async (params, setState) => {
    const input = asRecord(params);
    const providerId = String(input.providerId ?? "");
    const result = await previewLlmProviderModels(providerId, String(input.apiKey ?? ""));
    setState(STATE.modelPreview, {
      providerId,
      models: result.models,
      credentialVerified: result.credentialVerified,
      verificationMethod: result.verificationMethod,
      latencyMs: result.latencyMs,
      loadedAt: Date.now(),
    } satisfies LlmModelPreviewView);
  }) satisfies CatalogActionHandler,

  refreshLlmCredentialModels: (async (params, setState) => {
    const input = asRecord(params);
    const credentialId = String(input.credentialId ?? "");
    try {
      await runModelRefresh({
        trigger: () => refreshLlmCredentialModels(credentialId),
        read: () => fetchLlmCredentialModelRefresh(credentialId),
        refresh: () => refreshConsole(setState),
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

  importLlmProviderModels: (async (params, setState) => {
    const input = asRecord(params);
    const models = (Array.isArray(input.models) ? input.models : []).flatMap((raw) => {
      const model = asRecord(raw);
      const modelId = String(model.modelId ?? "").trim();
      if (!modelId) return [];
      const displayName =
        typeof model.displayName === "string" && model.displayName.trim()
          ? model.displayName.trim()
          : undefined;
      return [{ modelId, ...(displayName ? { displayName } : {}) }];
    });
    const body: LlmProviderModelImportInput = { models };
    await importLlmProviderModels(String(input.providerId ?? "").trim(), body);
    await refreshConsole(setState);
    success(setState, { kind: "modelsImported", count: models.length });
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
    const body = withClears(asRecord(input.patch), input.clear, [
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
      setState(STATE.memberPolicyError, describeLlmError(error));
      setState(STATE.memberPolicy, null);
    } finally {
      setState(STATE.memberPolicyLoading, false);
    }
  }) satisfies CatalogActionHandler,

  saveLlmMemberPolicy: (async (params, setState) => {
    const input = asRecord(params);
    const userId = String(input.userId ?? "").trim();
    const body = withClears(asRecord(input.patch), input.clear, [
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
    const view = readStateValue<LlmUsageView | null>(state, STATE.usage);
    if (!view?.nextCursor) return;
    await loadUsagePage(setState, view, view.index + 1, view.nextCursor);
  }) satisfies CatalogActionHandler,

  previousLlmUsagePage: (async (_params, setState, state) => {
    const view = readStateValue<LlmUsageView | null>(state, STATE.usage);
    if (!view || view.index <= 0) return;
    await loadUsagePage(setState, view, view.index - 1, view.cursors[view.index - 1] ?? null);
  }) satisfies CatalogActionHandler,
});
