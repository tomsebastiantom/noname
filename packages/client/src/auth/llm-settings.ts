import {
  type LlmComposerEligibilityDto,
  type LlmCredentialDto,
  type LlmCredentialUpdateInput,
  type LlmEffectivePolicyDto,
  type LlmModelDto,
  type LlmModelRefreshAttempt,
  type LlmOrgCredentialCreateInput,
  type LlmOrgMemberPolicyDto,
  type LlmOrgPolicyDto,
  type LlmOrgPolicyInput,
  type LlmProviderCreateInput,
  type LlmProviderDto,
  type LlmProviderModelImportInput,
  type LlmProviderTestResult,
  type LlmProviderUpdateInput,
  type LlmUsagePage,
  llmComposerEligibilityDtoSchema,
  llmCredentialDtoSchema,
  llmCredentialListDtoSchema,
  llmEffectivePolicyDtoSchema,
  llmModelDtoSchema,
  llmModelListDtoSchema,
  llmModelRefreshAttemptSchema,
  llmOrgMemberPolicyDtoSchema,
  llmOrgMemberPolicyEnvelopeSchema,
  llmOrgPolicyDtoSchema,
  llmOrgRouteTable,
  llmPath,
  llmProviderDtoSchema,
  llmProviderListDtoSchema,
  llmProviderTestResultSchema,
  llmUsagePageSchema,
} from "@noname/contracts";
import { apiFetchDataParsed } from "../lib/api";
import { buildPageUrl } from "../lib/pagination";
import { requireStoreSlug } from "./org";

/**
 * Org-facing LLM settings client (LLM RFC §6.4/§8/§11).
 *
 * Every request goes through `llmOrgRouteTable`/`llmPath` — `:orgId` is the store slug and the route
 * table is the only place paths live. Secrets only travel *in* on create/rotate; nothing here ever
 * reads one back (the DTO has `last4` only).
 */

export type LlmPolicyScope = {
  userId?: string;
  agentType?: string;
  channel?: string;
};

export type LlmUsagePageQuery = {
  scope?: "org" | "own";
  period?: string;
  from?: string;
  to?: string;
  userId?: string;
  credentialId?: string;
  providerId?: string;
  funding?: "platform" | "tenant";
  model?: string;
  limit?: number;
  cursor?: string;
};

function orgPath(route: { path: string }, params: Record<string, string> = {}): string {
  return llmPath(route, { orgId: requireStoreSlug(), ...params });
}

function jsonInit(method: string, body: unknown, allowEmpty = false): RequestInit {
  return {
    method,
    // `allowEmpty` writes `{}` so a route whose strict body schema has only optional fields still gets JSON.
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body ?? (allowEmpty ? {} : undefined)),
  };
}

function scopeFilters(scope?: LlmPolicyScope): Record<string, string | undefined> {
  return {
    userId: scope?.userId || undefined,
    agentType: scope?.agentType || undefined,
    channel: scope?.channel || undefined,
  };
}

export async function fetchLlmProviders(): Promise<LlmProviderDto[]> {
  const data = await apiFetchDataParsed(
    orgPath(llmOrgRouteTable.providers),
    llmProviderListDtoSchema,
  );
  return data.providers;
}

export async function fetchLlmCredentials(): Promise<LlmCredentialDto[]> {
  const data = await apiFetchDataParsed(
    orgPath(llmOrgRouteTable.credentials),
    llmCredentialListDtoSchema,
  );
  return data.credentials;
}

export async function fetchLlmModels(providerId?: string): Promise<LlmModelDto[]> {
  const data = await apiFetchDataParsed(
    buildPageUrl(orgPath(llmOrgRouteTable.models), {}, { providerId: providerId || undefined }),
    llmModelListDtoSchema,
  );
  return data.models;
}

export async function fetchLlmOrgPolicy(): Promise<LlmOrgPolicyDto> {
  return apiFetchDataParsed(orgPath(llmOrgRouteTable.policy), llmOrgPolicyDtoSchema);
}

export async function fetchLlmMemberPolicy(userId: string): Promise<LlmOrgMemberPolicyDto | null> {
  const data = await apiFetchDataParsed(
    orgPath(llmOrgRouteTable.memberPolicy, { userId }),
    llmOrgMemberPolicyEnvelopeSchema,
  );
  return data.policy;
}

export async function fetchLlmEffectivePolicy(
  scope: LlmPolicyScope = {},
): Promise<LlmEffectivePolicyDto> {
  const base = orgPath(llmOrgRouteTable.effectivePolicy);
  const query = scopeFilters(scope);
  const url = Object.values(query).some(Boolean) ? buildPageUrl(base, {}, query) : base;
  return apiFetchDataParsed(url, llmEffectivePolicyDtoSchema);
}

export async function fetchLlmComposerEligibility(
  scope: LlmPolicyScope = {},
): Promise<LlmComposerEligibilityDto> {
  const base = orgPath(llmOrgRouteTable.composerEligibility);
  const query = scopeFilters(scope);
  const url = Object.values(query).some(Boolean) ? buildPageUrl(base, {}, query) : base;
  return apiFetchDataParsed(url, llmComposerEligibilityDtoSchema);
}

export async function fetchLlmUsage(query: LlmUsagePageQuery = {}): Promise<LlmUsagePage> {
  const { limit, cursor, ...filters } = query;
  const url = buildPageUrl(
    orgPath(llmOrgRouteTable.usage),
    {
      ...(limit !== undefined ? { limit } : {}),
      ...(cursor ? { cursor } : {}),
    },
    filters,
  );
  return apiFetchDataParsed(url, llmUsagePageSchema);
}

export async function createLlmProvider(input: LlmProviderCreateInput): Promise<LlmProviderDto> {
  return apiFetchDataParsed(
    orgPath(llmOrgRouteTable.createProvider),
    llmProviderDtoSchema,
    jsonInit("POST", input),
  );
}

export async function updateLlmProvider(
  providerId: string,
  input: LlmProviderUpdateInput,
): Promise<LlmProviderDto> {
  return apiFetchDataParsed(
    orgPath(llmOrgRouteTable.updateProvider, { providerId }),
    llmProviderDtoSchema,
    jsonInit("PATCH", input),
  );
}

export async function createLlmCredential(
  input: LlmOrgCredentialCreateInput,
): Promise<LlmCredentialDto> {
  return apiFetchDataParsed(
    orgPath(llmOrgRouteTable.createCredential),
    llmCredentialDtoSchema,
    jsonInit("POST", input),
  );
}

export async function updateLlmCredential(
  credentialId: string,
  input: LlmCredentialUpdateInput,
): Promise<LlmCredentialDto> {
  return apiFetchDataParsed(
    orgPath(llmOrgRouteTable.updateCredential, { credentialId }),
    llmCredentialDtoSchema,
    jsonInit("PATCH", input),
  );
}

export async function rotateLlmCredential(
  credentialId: string,
  apiKey: string,
): Promise<LlmCredentialDto> {
  return apiFetchDataParsed(
    orgPath(llmOrgRouteTable.rotateCredential, { credentialId }),
    llmCredentialDtoSchema,
    jsonInit("POST", { apiKey }),
  );
}

export type LlmCredentialLifecycleAction = "disable" | "enable" | "revoke";

export async function setLlmCredentialLifecycle(
  credentialId: string,
  action: LlmCredentialLifecycleAction,
  reason?: string,
): Promise<LlmCredentialDto> {
  const route =
    action === "disable"
      ? llmOrgRouteTable.disableCredential
      : action === "enable"
        ? llmOrgRouteTable.enableCredential
        : llmOrgRouteTable.revokeCredential;
  const body =
    action === "enable" ? undefined : { ...(reason?.trim() ? { reason: reason.trim() } : {}) };
  return apiFetchDataParsed(
    orgPath(route, { credentialId }),
    llmCredentialDtoSchema,
    body === undefined ? { method: "POST" } : jsonInit("POST", body, true),
  );
}

export async function testLlmCredential(
  credentialId: string,
  apiKey?: string,
): Promise<LlmProviderTestResult> {
  return apiFetchDataParsed(
    orgPath(llmOrgRouteTable.testCredential, { credentialId }),
    llmProviderTestResultSchema,
    jsonInit("POST", apiKey?.trim() ? { apiKey: apiKey.trim() } : {}, true),
  );
}

/**
 * Read-only provider+key model discovery for the Add API key flow. The key is sent to the provider
 * through the server and is never stored by this call; the route returns the same model-list shape
 * as a stored-credential test.
 */
export async function previewLlmProviderModels(
  providerId: string,
  apiKey: string,
): Promise<LlmProviderTestResult> {
  return apiFetchDataParsed(
    orgPath(llmOrgRouteTable.previewProviderModels, { providerId }),
    llmProviderTestResultSchema,
    jsonInit("POST", { apiKey: apiKey.trim() }),
  );
}

export async function refreshLlmCredentialModels(
  credentialId: string,
): Promise<LlmModelRefreshAttempt> {
  return apiFetchDataParsed(
    orgPath(llmOrgRouteTable.refreshCredentialModels, { credentialId }),
    llmModelRefreshAttemptSchema,
    { method: "POST" },
  );
}

/** Read the durable attempt behind a refresh (used after an accepted 202 or an ambiguous 5xx). */
export async function fetchLlmCredentialModelRefresh(
  credentialId: string,
): Promise<LlmModelRefreshAttempt> {
  return apiFetchDataParsed(
    orgPath(llmOrgRouteTable.refreshCredentialModelsStatus, { credentialId }),
    llmModelRefreshAttemptSchema,
  );
}

export async function addLlmModel(input: {
  providerId: string;
  modelId: string;
  displayName?: string | null;
}): Promise<LlmModelDto> {
  return apiFetchDataParsed(
    orgPath(llmOrgRouteTable.addModel),
    llmModelDtoSchema,
    jsonInit("POST", input),
  );
}

/**
 * D-039: import the models selected from a draft-key preview as fetched catalogue rows in ONE call,
 * before the credential is created. The server owns the batch statement and the source/availability
 * merge rules; the client never loops per model.
 */
export async function importLlmProviderModels(
  providerId: string,
  input: LlmProviderModelImportInput,
): Promise<LlmModelDto[]> {
  const data = await apiFetchDataParsed(
    orgPath(llmOrgRouteTable.importProviderModels, { providerId }),
    llmModelListDtoSchema,
    jsonInit("POST", input),
  );
  return data.models;
}

export async function setLlmModelAvailability(input: {
  providerId: string;
  modelId: string;
  available: boolean;
}): Promise<LlmModelDto> {
  return apiFetchDataParsed(
    orgPath(llmOrgRouteTable.setModelAvailability),
    llmModelDtoSchema,
    jsonInit("PATCH", input),
  );
}

export async function saveLlmOrgPolicy(input: LlmOrgPolicyInput): Promise<LlmOrgPolicyDto> {
  return apiFetchDataParsed(
    orgPath(llmOrgRouteTable.updatePolicy),
    llmOrgPolicyDtoSchema,
    jsonInit("PATCH", input),
  );
}

export async function saveLlmMemberPolicy(
  userId: string,
  input: {
    limits?: LlmOrgMemberPolicyDto["limits"];
    allowedModels?: LlmOrgMemberPolicyDto["allowedModels"];
    defaultModel?: LlmOrgMemberPolicyDto["defaultModel"];
    defaultCredentialId?: LlmOrgMemberPolicyDto["defaultCredentialId"];
  },
): Promise<LlmOrgMemberPolicyDto> {
  return apiFetchDataParsed(
    orgPath(llmOrgRouteTable.setMemberPolicy, { userId }),
    llmOrgMemberPolicyDtoSchema,
    jsonInit("PUT", input),
  );
}
