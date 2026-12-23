import type { LlmProviderKind, LlmScope } from "@noname/contracts";
import { llmError } from "../errors";
import type { FetchedModelInput, LlmProviderEndpointPort, ProviderModelListing } from "../ports";
import { assertProviderBaseUrlAllowed } from "../provider-url";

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
  const startedAt = Date.now();
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "GET",
      headers: headersFor(input.kind, input.apiKey),
      redirect: "manual",
      signal: AbortSignal.timeout(LIST_MODELS_TIMEOUT_MS),
    });
  } catch (cause) {
    void cause;
    throw llmError(
      "LLM_PROVIDER_ENDPOINT_FAILED",
      "The LLM provider endpoint could not be reached",
      { providerId: input.providerId },
    );
  }
  if (response.status >= 300 && response.status < 400) {
    throw llmError(
      "LLM_PROVIDER_ENDPOINT_FAILED",
      "The LLM provider endpoint answered with a redirect; redirects are not followed",
      { providerId: input.providerId, status: response.status },
    );
  }
  if (!response.ok) {
    throw llmError(
      "LLM_PROVIDER_ENDPOINT_FAILED",
      `The LLM provider endpoint answered with status ${response.status}`,
      { providerId: input.providerId, status: response.status },
    );
  }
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
  return { models, latencyMs: Math.max(0, Date.now() - startedAt) };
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
  };
}
