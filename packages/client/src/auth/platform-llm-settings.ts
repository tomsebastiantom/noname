import {
  apiDeletedSchema,
  type LlmCredentialCreateInput,
  type LlmCredentialDto,
  type LlmCredentialUpdateInput,
  type LlmEffectivePolicyDto,
  type LlmModelDto,
  type LlmModelRefreshAttempt,
  type LlmPlatformCredentialGovernanceInput,
  type LlmPlatformCredentialSetup,
  type LlmPlatformCredentialSetupInput,
  type LlmPlatformOrgPolicyDto,
  type LlmPlatformOrgPolicyInput,
  type LlmPlatformPolicyDto,
  type LlmPlatformPolicyInput,
  type LlmPlatformProviderSetup,
  type LlmPlatformProviderSetupInput,
  type LlmPlatformProviderSetupPreview,
  type LlmPlatformProviderSetupPreviewInput,
  type LlmProviderDto,
  type LlmProviderTestResult,
  type LlmProviderUpdateInput,
  type LlmUsagePage,
  llmCredentialDtoSchema,
  llmCredentialListDtoSchema,
  llmEffectivePolicyDtoSchema,
  llmModelDtoSchema,
  llmModelListDtoSchema,
  llmModelRefreshAttemptSchema,
  llmPath,
  llmPlatformCredentialSetupSchema,
  llmPlatformOrgPolicyDtoSchema,
  llmPlatformOrgPolicyEnvelopeSchema,
  llmPlatformPolicyDtoSchema,
  llmPlatformProviderSetupPreviewSchema,
  llmPlatformProviderSetupSchema,
  llmPlatformRouteTable,
  llmProviderDtoSchema,
  llmProviderListDtoSchema,
  llmProviderTestResultSchema,
  llmUsagePageSchema,
  platformRouteTable,
  type TenantDirectoryEntryDto,
  tenantListDtoSchema,
} from "@noname/contracts";
import { apiFetchDataParsed } from "../lib/api";
import { buildPageUrl } from "../lib/pagination";

/**
 * Platform LLM console client (`/api/platform/llm`, LLM RFC §10/§11).
 *
 * Platform-only: every route is guarded by `platform:llm_manage`. `:orgId` segments and the usage
 * `orgId` are **org ids** (not slugs) of selectable orgs; the platform console picks them from the
 * tenant directory. Platform usage keeps full credential-id fidelity.
 */

export type PlatformLlmScope = {
  userId?: string;
  agentType?: string;
  channel?: string;
};

export type PlatformLlmUsagePageQuery = {
  orgId: string;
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

function jsonInit(method: string, body: unknown, allowEmpty = false): RequestInit {
  return {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body ?? (allowEmpty ? {} : undefined)),
  };
}

function path(route: { path: string }, params: Record<string, string> = {}): string {
  return llmPath(route, params);
}

function scopeFilters(scope?: PlatformLlmScope): Record<string, string | undefined> {
  return {
    userId: scope?.userId || undefined,
    agentType: scope?.agentType || undefined,
    channel: scope?.channel || undefined,
  };
}

/**
 * Selectable orgs for per-org override/usage routes: the tenant directory's own selectability rule
 * (active + provisioning ready + not excluded + not the platform org). The server repeats this check
 * and answers 404 for anything else.
 */
export async function fetchSelectableLlmOrgs(): Promise<TenantDirectoryEntryDto[]> {
  const data = await apiFetchDataParsed(platformRouteTable.tenants.path, tenantListDtoSchema);
  return data.tenants.filter(
    (tenant) =>
      tenant.status === "active" &&
      tenant.provisioningState === "ready" &&
      !tenant.excludedReason &&
      !tenant.isPlatform,
  );
}

export async function fetchPlatformLlmProviders(): Promise<LlmProviderDto[]> {
  const data = await apiFetchDataParsed(
    path(llmPlatformRouteTable.providers),
    llmProviderListDtoSchema,
  );
  return data.providers;
}

export async function fetchPlatformLlmCredentials(): Promise<LlmCredentialDto[]> {
  const data = await apiFetchDataParsed(
    path(llmPlatformRouteTable.credentials),
    llmCredentialListDtoSchema,
  );
  return data.credentials;
}

export async function fetchPlatformLlmModels(providerId?: string): Promise<LlmModelDto[]> {
  const data = await apiFetchDataParsed(
    buildPageUrl(path(llmPlatformRouteTable.models), {}, { providerId: providerId || undefined }),
    llmModelListDtoSchema,
  );
  return data.models;
}

export async function fetchPlatformLlmPolicy(): Promise<LlmPlatformPolicyDto> {
  return apiFetchDataParsed(path(llmPlatformRouteTable.policy), llmPlatformPolicyDtoSchema);
}

export async function fetchPlatformOrgPolicy(
  orgId: string,
): Promise<LlmPlatformOrgPolicyDto | null> {
  const data = await apiFetchDataParsed(
    path(llmPlatformRouteTable.orgPolicy, { orgId }),
    llmPlatformOrgPolicyEnvelopeSchema,
  );
  return data.policy;
}

export async function fetchPlatformOrgEffectivePolicy(
  orgId: string,
  scope: PlatformLlmScope = {},
): Promise<LlmEffectivePolicyDto> {
  const base = path(llmPlatformRouteTable.orgEffectivePolicy, { orgId });
  const query = scopeFilters(scope);
  const url = Object.values(query).some(Boolean) ? buildPageUrl(base, {}, query) : base;
  return apiFetchDataParsed(url, llmEffectivePolicyDtoSchema);
}

export async function fetchPlatformLlmUsage(
  query: PlatformLlmUsagePageQuery,
): Promise<LlmUsagePage> {
  const { limit, cursor, ...filters } = query;
  const url = buildPageUrl(
    path(llmPlatformRouteTable.usage),
    {
      ...(limit !== undefined ? { limit } : {}),
      ...(cursor ? { cursor } : {}),
    },
    filters,
  );
  return apiFetchDataParsed(url, llmUsagePageSchema);
}

export async function previewPlatformLlmProviderSetup(
  input: LlmPlatformProviderSetupPreviewInput,
): Promise<LlmPlatformProviderSetupPreview> {
  return apiFetchDataParsed(
    path(llmPlatformRouteTable.previewProviderSetup),
    llmPlatformProviderSetupPreviewSchema,
    jsonInit("POST", input),
  );
}

export async function createPlatformLlmProviderSetup(
  input: LlmPlatformProviderSetupInput,
): Promise<LlmPlatformProviderSetup> {
  return apiFetchDataParsed(
    path(llmPlatformRouteTable.createProviderSetup),
    llmPlatformProviderSetupSchema,
    jsonInit("POST", input),
  );
}

export async function createPlatformLlmCredentialSetup(
  input: LlmPlatformCredentialSetupInput,
): Promise<LlmPlatformCredentialSetup> {
  return apiFetchDataParsed(
    path(llmPlatformRouteTable.createCredentialSetup),
    llmPlatformCredentialSetupSchema,
    jsonInit("POST", input),
  );
}

export async function updatePlatformLlmProvider(
  providerId: string,
  input: LlmProviderUpdateInput,
): Promise<LlmProviderDto> {
  return apiFetchDataParsed(
    path(llmPlatformRouteTable.updateProvider, { providerId }),
    llmProviderDtoSchema,
    jsonInit("PATCH", input),
  );
}

export async function createPlatformLlmCredential(
  input: LlmCredentialCreateInput,
): Promise<LlmCredentialDto> {
  return apiFetchDataParsed(
    path(llmPlatformRouteTable.createCredential),
    llmCredentialDtoSchema,
    jsonInit("POST", input),
  );
}

export async function updatePlatformLlmCredential(
  credentialId: string,
  input: LlmCredentialUpdateInput,
): Promise<LlmCredentialDto> {
  return apiFetchDataParsed(
    path(llmPlatformRouteTable.updateCredential, { credentialId }),
    llmCredentialDtoSchema,
    jsonInit("PATCH", input),
  );
}

export async function updatePlatformLlmCredentialGovernance(
  credentialId: string,
  input: LlmPlatformCredentialGovernanceInput,
): Promise<LlmCredentialDto> {
  return apiFetchDataParsed(
    path(llmPlatformRouteTable.updateCredentialGovernance, { credentialId }),
    llmCredentialDtoSchema,
    jsonInit("PATCH", input),
  );
}

export async function setPlatformLlmCredentialStatus(
  credentialId: string,
  status: "active" | "disabled",
  reason?: string,
): Promise<LlmCredentialDto> {
  return apiFetchDataParsed(
    path(llmPlatformRouteTable.setCredentialStatus, { credentialId }),
    llmCredentialDtoSchema,
    jsonInit("POST", {
      status,
      ...(reason?.trim() ? { reason: reason.trim() } : {}),
    }),
  );
}

export async function rotatePlatformLlmCredential(
  credentialId: string,
  apiKey: string,
): Promise<LlmCredentialDto> {
  return apiFetchDataParsed(
    path(llmPlatformRouteTable.rotateCredential, { credentialId }),
    llmCredentialDtoSchema,
    jsonInit("POST", { apiKey }),
  );
}

export async function revokePlatformLlmCredential(
  credentialId: string,
  reason?: string,
): Promise<LlmCredentialDto> {
  return apiFetchDataParsed(
    path(llmPlatformRouteTable.revokeCredential, { credentialId }),
    llmCredentialDtoSchema,
    jsonInit("POST", reason?.trim() ? { reason: reason.trim() } : {}, true),
  );
}

export async function testPlatformLlmCredential(
  credentialId: string,
  apiKey?: string,
): Promise<LlmProviderTestResult> {
  return apiFetchDataParsed(
    path(llmPlatformRouteTable.testCredential, { credentialId }),
    llmProviderTestResultSchema,
    jsonInit("POST", apiKey?.trim() ? { apiKey: apiKey.trim() } : {}, true),
  );
}

export async function refreshPlatformLlmCredentialModels(
  credentialId: string,
): Promise<LlmModelRefreshAttempt> {
  return apiFetchDataParsed(
    path(llmPlatformRouteTable.refreshCredentialModels, { credentialId }),
    llmModelRefreshAttemptSchema,
    { method: "POST" },
  );
}

/** Read the durable attempt behind a platform refresh (accepted 202 or ambiguous 5xx). */
export async function fetchPlatformLlmCredentialModelRefresh(
  credentialId: string,
): Promise<LlmModelRefreshAttempt> {
  return apiFetchDataParsed(
    path(llmPlatformRouteTable.refreshCredentialModelsStatus, { credentialId }),
    llmModelRefreshAttemptSchema,
  );
}

export async function addPlatformLlmModel(input: {
  providerId: string;
  modelId: string;
  displayName?: string | null;
}): Promise<LlmModelDto> {
  return apiFetchDataParsed(
    path(llmPlatformRouteTable.addModel),
    llmModelDtoSchema,
    jsonInit("POST", input),
  );
}

export async function setPlatformLlmModelAvailability(input: {
  providerId: string;
  modelId: string;
  available: boolean;
}): Promise<LlmModelDto> {
  return apiFetchDataParsed(
    path(llmPlatformRouteTable.setModelAvailability),
    llmModelDtoSchema,
    jsonInit("PATCH", input),
  );
}

export async function savePlatformLlmPolicy(
  input: LlmPlatformPolicyInput,
): Promise<LlmPlatformPolicyDto> {
  return apiFetchDataParsed(
    path(llmPlatformRouteTable.updatePolicy),
    llmPlatformPolicyDtoSchema,
    jsonInit("PUT", input),
  );
}

export async function savePlatformOrgPolicy(
  orgId: string,
  input: LlmPlatformOrgPolicyInput,
): Promise<LlmPlatformOrgPolicyDto> {
  return apiFetchDataParsed(
    path(llmPlatformRouteTable.setOrgPolicy, { orgId }),
    llmPlatformOrgPolicyDtoSchema,
    jsonInit("PUT", input),
  );
}

export async function deletePlatformOrgPolicy(orgId: string): Promise<void> {
  await apiFetchDataParsed(
    path(llmPlatformRouteTable.deleteOrgPolicy, { orgId }),
    apiDeletedSchema,
    { method: "DELETE" },
  );
}
