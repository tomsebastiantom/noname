import type { LlmProviderKind, LlmScope } from "@noname/contracts";
import { llmError } from "../errors";
import type {
  FetchedModelInput,
  LlmProviderEndpointPort,
  ProviderCredentialVerification,
  ProviderModelListing,
} from "../ports";
import { assertProviderBaseUrlAllowed } from "../provider-url";
import {
  type ProviderVerificationProfile,
  resolveProviderVerificationProfile,
  verificationUrl,
} from "../provider-verification";

/**
 * The server-side provider endpoint client: list models for a provider row + key (RFC §10: "test
 * endpoint, fetch/select models"). The fetch is injectable so tests never touch a network, and the
 * error text never echoes a key or a raw provider payload.
 *
 * - `openai_compatible`: `GET {base_url}/models`, `Authorization: Bearer <key>`; rows have `id`.
 * - `anthropic`: `GET {base_url ?? https://api.anthropic.com}/v1/models`, `x-api-key` +
 *   `anthropic-version: 2023-06-01`; rows have `id` and `display_name`.
 *
 * SSRF: the base URL is validated again at fetch time (`assertProviderBaseUrlAllowed`) and every
 * request uses `redirect: "manual"` — a redirect is reported as an endpoint failure and never
 * followed, so a response cannot send the server-side call to an internal address.
 */

export const ANTHROPIC_DEFAULT_BASE_URL = "https://api.anthropic.com";
export const ANTHROPIC_VERSION = "2023-06-01";
const LIST_MODELS_TIMEOUT_MS = 15_000;

export type ProviderFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export interface ProviderEndpointInput {
  providerId: string;
  providerScope: LlmScope;
  kind: LlmProviderKind;
  baseUrl: string | null;
  apiKey: string;
  /**
   * Resolved server-side verification profile. Absent resolves the built-in host preset (no
   * operator override); the service always passes the row-resolved profile.
   */
  verification?: ProviderVerificationProfile;
}

export type { ProviderModelListing };

function modelsUrl(kind: LlmProviderKind, baseUrl: string | null): string {
  if (kind === "openai_compatible") {
    if (!baseUrl) {
      throw llmError(
        "LLM_CREDENTIAL_INVALID",
        "An openai_compatible provider needs a baseUrl to list models",
        { field: "baseUrl" },
      );
    }
    return `${baseUrl.replace(/\/$/, "")}/models`;
  }
  const base = (baseUrl ?? ANTHROPIC_DEFAULT_BASE_URL).replace(/\/$/, "");
  return base.endsWith("/v1") ? `${base}/models` : `${base}/v1/models`;
}

function headersFor(kind: LlmProviderKind, apiKey: string): Record<string, string> {
  if (kind === "openai_compatible") {
    return {
      Accept: "application/json",
      Authorization: `Bearer ${apiKey}`,
    };
  }
  return {
    Accept: "application/json",
    "x-api-key": apiKey,
    "anthropic-version": ANTHROPIC_VERSION,
  };
}

function parseListing(body: unknown): FetchedModelInput[] {
  if (typeof body !== "object" || body === null || !("data" in body)) {
    throw llmError(
      "LLM_MODEL_LIST_FAILED",
      "The provider returned a model list in an unexpected shape",
    );
  }
  const data = (body as { data?: unknown }).data;
  if (!Array.isArray(data)) {
    throw llmError(
      "LLM_MODEL_LIST_FAILED",
      "The provider returned a model list in an unexpected shape",
    );
  }
  const seen = new Set<string>();
  const models: FetchedModelInput[] = [];
  for (const entry of data) {
    if (typeof entry !== "object" || entry === null) continue;
    const record = entry as Record<string, unknown>;
    const id = typeof record.id === "string" ? record.id.trim() : "";
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const displayName =
      typeof record.display_name === "string" && record.display_name.trim()
        ? record.display_name.trim()
        : null;
    models.push({
      modelId: id,
      displayName,
      metadata: {
        ...(typeof record.owned_by === "string" ? { ownedBy: record.owned_by } : {}),
        ...(typeof record.created_at === "string" ? { providerCreatedAt: record.created_at } : {}),
      },
    });
  }
  return models;
}

/**
 * List the provider's models (the "test endpoint / fetch models" operation). A rejected key, a
 * non-2xx answer, a redirect, an unreachable host or a malformed body is a typed failure — never a
 * silent empty list and never a fallback provider.
 */
export async function listProviderModels(
  input: ProviderEndpointInput,
  fetchImpl: ProviderFetch = (request, init) => fetch(request, init),
): Promise<ProviderModelListing> {
  // Re-validate at fetch time: rows written before the create/update SSRF rule (or edited outside
  // the service) must not become a server-side request to an internal address.
  assertProviderBaseUrlAllowed(input.kind, input.baseUrl, input.providerScope);
  const url = modelsUrl(input.kind, input.baseUrl);
  const profile =
    input.verification ??
    resolveProviderVerificationProfile({
      kind: input.kind,
      baseUrl: input.baseUrl,
      capabilities: {},
    });
  const headers = headersFor(input.kind, input.apiKey);
  const startedAt = Date.now();
  const response = await providerGet(input.providerId, url, headers, fetchImpl);
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw llmError(
      "LLM_MODEL_LIST_FAILED",
      "The LLM provider returned a model list that is not JSON",
      { providerId: input.providerId },
    );
  }
  const models = parseListing(body);
  let credentialVerified = false;
  if (profile.method === "models-endpoint") {
    credentialVerified = true;
  } else if (profile.method === "authenticated-endpoint") {
    // A public catalogue is not a credential check: confirm the key against the authenticated
    // path resolved from the provider profile, never against an inferred host or a 2xx alone.
    const check = verificationUrl(input.baseUrl, input.kind, profile);
    await providerGet(input.providerId, check, headers, fetchImpl);
    credentialVerified = true;
  }
  return {
    models,
    latencyMs: Math.max(0, Date.now() - startedAt),
    credentialVerified,
    verificationMethod: profile.method,
  };
}

/**
 * Validate a key without importing a catalogue (credential create/rotate). A profile with an
 * authenticated check makes one authenticated provider call; a profile with `none` makes no
 * network call and reports `credentialVerified:false` — an uncheckable provider is never
 * presented as verified.
 */
export async function verifyProviderCredential(
  input: ProviderEndpointInput,
  fetchImpl: ProviderFetch = (request, init) => fetch(request, init),
): Promise<ProviderCredentialVerification> {
  assertProviderBaseUrlAllowed(input.kind, input.baseUrl, input.providerScope);
  const profile =
    input.verification ??
    resolveProviderVerificationProfile({
      kind: input.kind,
      baseUrl: input.baseUrl,
      capabilities: {},
    });
  if (profile.method === "none") {
    return { credentialVerified: false, verificationMethod: "none", latencyMs: 0 };
  }
  const headers = headersFor(input.kind, input.apiKey);
  const target =
    profile.method === "models-endpoint"
      ? modelsUrl(input.kind, input.baseUrl)
      : verificationUrl(input.baseUrl, input.kind, profile);
  const startedAt = Date.now();
  await providerGet(input.providerId, target, headers, fetchImpl);
  return {
    credentialVerified: true,
    verificationMethod: profile.method,
    latencyMs: Math.max(0, Date.now() - startedAt),
  };
}

/**
 * One authenticated GET with manual redirects and a bounded timeout. A 401/403 is a typed rejected
 * credential (the provider answered "this key is not valid"); other non-2xx/redirect/unreachable
 * answers are endpoint failures. The error never echoes the key or the provider body.
 */
async function providerGet(
  providerId: string,
  url: string,
  headers: Record<string, string>,
  fetchImpl: ProviderFetch,
): Promise<Response> {
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "GET",
      headers,
      redirect: "manual",
      signal: AbortSignal.timeout(LIST_MODELS_TIMEOUT_MS),
    });
  } catch {
    throw llmError(
      "LLM_PROVIDER_ENDPOINT_FAILED",
      "The LLM provider endpoint could not be reached",
      { providerId },
    );
  }
  if (response.status === 401 || response.status === 403) {
    throw llmError(
      "LLM_CREDENTIAL_REJECTED",
      `The LLM provider rejected the credential (status ${response.status})`,
      { providerId, status: response.status },
    );
  }
  if (response.status >= 300 && response.status < 400) {
    throw llmError(
      "LLM_PROVIDER_ENDPOINT_FAILED",
      "The LLM provider endpoint answered with a redirect; redirects are not followed",
      { providerId, status: response.status },
    );
  }
  if (!response.ok) {
    throw llmError(
      "LLM_PROVIDER_ENDPOINT_FAILED",
      `The LLM provider endpoint answered with status ${response.status}`,
      { providerId, status: response.status },
    );
  }
  return response;
}

/** The provider-endpoint port implementation injected into the service/composition. */
export function createProviderEndpointClient(
  options: { fetch?: ProviderFetch } = {},
): LlmProviderEndpointPort {
  const fetchImpl: ProviderFetch = options.fetch ?? ((request, init) => fetch(request, init));
  return {
    listModels(input) {
      return listProviderModels(input, fetchImpl);
    },
    verifyCredential(input) {
      return verifyProviderCredential(input, fetchImpl);
    },
  };
}
