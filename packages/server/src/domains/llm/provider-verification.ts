import type { LlmProviderKind, LlmVerificationMethod } from "@noname/contracts";
import { noteSwallowed } from "../../platform/swallowed";
import { llmError } from "./errors";

/**
 * Provider verification profiles (D-043).
 *
 * A bare 2xx from `GET {baseUrl}/models` is not evidence that a key is valid: OpenRouter's
 * catalogue is public, so an invalid key still lists ~490 models. Verification is therefore a
 * **server-side provider profile**, never a host check scattered through the service:
 *
 * - `authenticated-endpoint`: list models, then call an authenticated check path on the provider
 *   origin (OpenRouter: `GET /api/v1/key`; Nango's providers.yaml verifies OpenRouter the same way).
 * - `models-endpoint`: the model list itself is auth-gated (OpenAI `/models`, Anthropic
 *   `/v1/models`); a successful list proves the key.
 * - `none`: no authenticated check is known. The list is still fetched, but the result must say
 *   `credentialVerified:false` and the UI shows a model-list fetch, never "connection test passed".
 *
 * Known hosts carry a built-in profile so existing provider rows (e.g. an OpenRouter row created
 * before this change) get the truthful check without a migration. An operator may override the
 * profile via `capabilities.verification` — validated here and again at resolution (fail-closed for
 * a legacy/hand-edited row).
 *
 * Operator assertion boundary: choosing `models-endpoint` is an explicit assertion that this
 * provider's `/models` is auth-gated. The server validates the configuration shape/path and runs
 * the check; it cannot independently prove a custom endpoint is not a public catalogue. Choosing
 * `none` (or omitting an override for an unknown host) always reports `credentialVerified:false`.
 */

export interface ProviderVerificationProfile {
  method: LlmVerificationMethod;
  /** Origin-relative path for `authenticated-endpoint`; null for the other two methods. */
  checkPath: string | null;
}

const HOST_PROFILES: ReadonlyArray<{ host: string; profile: ProviderVerificationProfile }> = [
  {
    host: "openrouter.ai",
    profile: { method: "authenticated-endpoint", checkPath: "/api/v1/key" },
  },
  { host: "api.openai.com", profile: { method: "models-endpoint", checkPath: null } },
  { host: "api.anthropic.com", profile: { method: "models-endpoint", checkPath: null } },
];

const ANTHROPIC_DEFAULT_HOST = "api.anthropic.com";
const SAFE_CHECK_PATH = /^\/[A-Za-z0-9._~!$&'()*+,;=:@%/-]*$/;
const VERIFICATION_METHODS = new Set(["models-endpoint", "authenticated-endpoint", "none"]);

function invalidProfile(message: string): never {
  throw llmError("LLM_CREDENTIAL_INVALID", message, { field: "capabilities.verification" });
}

/** Validate an operator override's shape and path; SSRF safety comes from staying origin-relative. */
export function validateVerificationOverride(value: unknown): ProviderVerificationProfile {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    invalidProfile("capabilities.verification must be an object");
  }
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (key !== "method" && key !== "path") {
      invalidProfile(`capabilities.verification does not allow the field ${key}`);
    }
  }
  const method = record.method;
  if (typeof method !== "string" || !VERIFICATION_METHODS.has(method)) {
    invalidProfile(
      "capabilities.verification.method must be models-endpoint, authenticated-endpoint or none",
    );
  }
  if (method === "authenticated-endpoint") {
    const path = record.path;
    if (
      typeof path !== "string" ||
      path.length === 0 ||
      path.length > 256 ||
      path.startsWith("//") ||
      !SAFE_CHECK_PATH.test(path) ||
      path.split("/").some((segment) => segment === "." || segment === "..")
    ) {
      invalidProfile(
        "capabilities.verification.path must be a safe origin-relative path (starting with /, no .. segments, query or fragment)",
      );
    }
    return { method, checkPath: path };
  }
  if (record.path !== undefined) {
    invalidProfile("capabilities.verification.path is only allowed with authenticated-endpoint");
  }
  return { method: method as "models-endpoint" | "none", checkPath: null };
}

/**
 * Validate the reserved `capabilities.verification` key when provider capabilities are written.
 * Other capability keys are opaque and preserved; the stored override is what makes the profile
 * auditable configuration rather than a runtime guess.
 */
export function validateProviderCapabilities(
  capabilities: Record<string, unknown>,
): Record<string, unknown> {
  if (!("verification" in capabilities)) return capabilities;
  validateVerificationOverride(capabilities.verification);
  return capabilities;
}

function overrideOf(capabilities: Record<string, unknown>): ProviderVerificationProfile | null {
  if (!("verification" in capabilities) || capabilities.verification === undefined) return null;
  return validateVerificationOverride(capabilities.verification);
}

/**
 * Resolve the effective profile: explicit validated override first, then the built-in host preset
 * (so existing OpenRouter rows are covered), then the honest `none` profile.
 */
export function resolveProviderVerificationProfile(provider: {
  kind: LlmProviderKind;
  baseUrl: string | null;
  capabilities?: Record<string, unknown>;
}): ProviderVerificationProfile {
  const override = overrideOf(provider.capabilities ?? {});
  if (override) return override;
  let host = provider.kind === "anthropic" ? ANTHROPIC_DEFAULT_HOST : "";
  if (provider.baseUrl !== null) {
    try {
      host = new URL(provider.baseUrl).hostname.toLowerCase();
    } catch (cause) {
      noteSwallowed("llm.provider-verification-host", cause);
      // A legacy/malformed base URL is rejected with the typed SSRF/URL error by the endpoint
      // client before any verification request; it must not become an untyped URL crash here.
      host = "";
    }
  }
  const preset = HOST_PROFILES.find((entry) => entry.host === host);
  return preset ? { ...preset.profile } : { method: "none", checkPath: null };
}

/** The origin-relative authenticated check URL, guaranteed to stay on the validated provider origin. */
export function verificationUrl(
  baseUrl: string | null,
  kind: LlmProviderKind,
  profile: ProviderVerificationProfile,
): string {
  if (profile.method !== "authenticated-endpoint" || profile.checkPath === null) {
    throw llmError(
      "LLM_CREDENTIAL_INVALID",
      "An authenticated-endpoint verification profile needs a check path",
      { field: "capabilities.verification" },
    );
  }
  const origin =
    baseUrl !== null
      ? new URL(baseUrl).origin
      : kind === "anthropic"
        ? `https://${ANTHROPIC_DEFAULT_HOST}`
        : "";
  if (!origin) {
    throw llmError("LLM_CREDENTIAL_INVALID", "A provider baseUrl is required to verify a key", {
      field: "baseUrl",
    });
  }
  const resolved = new URL(profile.checkPath, origin);
  if (resolved.origin !== origin) {
    throw llmError(
      "LLM_CREDENTIAL_INVALID",
      "The verification path must stay on the provider origin",
      { field: "capabilities.verification" },
    );
  }
  return resolved.toString();
}
