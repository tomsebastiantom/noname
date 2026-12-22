import { sha256Hex } from "../../platform/utils/canonical-json";
import { stringifyJsonSafe } from "./json";
import type {
  TraceContent,
  TracePayloadMode,
  TracePayloadOffload,
  TracePayloadRef,
  TracePolicy,
  TraceStoreError,
} from "./types";
import { traceError } from "./validation";

export const DEFAULT_TRACE_POLICY: TracePolicy = Object.freeze({
  mode: "redacted",
  redactKeys: Object.freeze([]),
  maxInlineBytes: 32 * 1024,
  retentionDays: 30,
  retentionPolicy: "default",
});

/**
 * Sensitive-key deny list. Keys are normalised to lowercase alphanumerics before matching, so
 * `access_token`, `accessToken` and `ACCESS-TOKEN` all match. A bare `token`/`*Token` key is
 * treated as a credential; token *counts* (`max_tokens`, `prompt_tokens`) do not end in `token`
 * after normalisation and stay visible.
 */
const SENSITIVE_KEY_PARTS = [
  "password",
  "passwd",
  "passphrase",
  "secret",
  "authorization",
  "cookie",
  "credential",
  "privatekey",
  "apikey",
  "accesstoken",
  "refreshtoken",
  "idtoken",
  "authtoken",
  "sessiontoken",
  "bearertoken",
] as const;

function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function isSensitiveTraceKey(key: string, policy: TracePolicy): boolean {
  const normalized = normalizeKey(key);
  if (!normalized) return false;
  if (normalized.endsWith("token")) return true;
  if (SENSITIVE_KEY_PARTS.some((part) => normalized.includes(part))) return true;
  return policy.redactKeys.some((candidate) => {
    const needle = normalizeKey(candidate);
    return needle.length > 0 && normalized.includes(needle);
  });
}

export function validateTracePolicy(policy: TracePolicy): TracePolicy {
  if (!["full", "redacted", "reference", "none"].includes(policy.mode as TracePayloadMode)) {
    throw traceError("TRACE_INVALID_POLICY", `Unknown trace payload mode: ${policy.mode}`);
  }
  if (!Number.isInteger(policy.maxInlineBytes) || policy.maxInlineBytes < 0) {
    throw traceError("TRACE_INVALID_POLICY", "maxInlineBytes must be a non-negative integer");
  }
  if (
    !Number.isInteger(policy.retentionDays) ||
    policy.retentionDays < 1 ||
    policy.retentionDays > 3650
  ) {
    throw traceError("TRACE_INVALID_POLICY", "retentionDays must be an integer in 1..3650");
  }
  if (
    typeof policy.retentionPolicy !== "string" ||
    !policy.retentionPolicy.trim() ||
    policy.retentionPolicy.length > 64
  ) {
    throw traceError("TRACE_INVALID_POLICY", "retentionPolicy must be 1..64 characters");
  }
  if (!Array.isArray(policy.redactKeys) || policy.redactKeys.length > 100) {
    throw traceError("TRACE_INVALID_POLICY", "redactKeys must be a list of at most 100 keys");
  }
  for (const key of policy.redactKeys) {
    if (typeof key !== "string" || !key.trim() || key.length > 128) {
      throw traceError("TRACE_INVALID_POLICY", "Each redactKeys entry must be 1..128 characters");
    }
  }
  return policy;
}

/** Resolve a partial policy against the safe default. */
export function resolveTracePolicy(overrides?: Partial<TracePolicy>): TracePolicy {
  const policy: TracePolicy = {
    mode: overrides?.mode ?? DEFAULT_TRACE_POLICY.mode,
    redactKeys: overrides?.redactKeys ?? DEFAULT_TRACE_POLICY.redactKeys,
    maxInlineBytes: overrides?.maxInlineBytes ?? DEFAULT_TRACE_POLICY.maxInlineBytes,
    retentionDays: overrides?.retentionDays ?? DEFAULT_TRACE_POLICY.retentionDays,
    retentionPolicy:
      overrides?.retentionPolicy === undefined
        ? DEFAULT_TRACE_POLICY.retentionPolicy
        : overrides.retentionPolicy,
  };
  validateTracePolicy(policy);
  return { ...policy, retentionPolicy: policy.retentionPolicy.trim() };
}

function payloadMarker(
  reason: "offloaded" | "inline_limit" | "offload_unavailable" | "offload_failed" | "policy",
  sha256: string | null,
  bytes: number | null,
): string {
  const marker: Record<string, unknown> = { _trace_omitted: reason };
  if (sha256) marker.sha256 = sha256;
  if (bytes !== null) marker.bytes = bytes;
  return JSON.stringify(marker);
}

function absentPayload(): TraceContent {
  return { inlineJson: "null", ref: null, sha256: null, bytes: null };
}

export interface TracePayloadContext {
  orgId: string;
  traceId: string;
  spanId: string;
  kind: import("./types").TraceSpanKind;
  field: "args" | "result";
}

/**
 * Prepare one payload column: redact per policy, bound inline content, and offload when over
 * the inline limit (or when the policy always references). Offload failures never throw into
 * the traced run: the row keeps the hash/size marker and the failure is reported.
 */
export async function prepareTracePayload(
  value: unknown,
  context: TracePayloadContext,
  policy: TracePolicy,
  offload: TracePayloadOffload | null,
  reportError: (error: TraceStoreError) => void,
): Promise<TraceContent> {
  if (value === null || value === undefined) return absentPayload();
  if (policy.mode === "none") {
    return {
      inlineJson: payloadMarker("policy", null, null),
      ref: null,
      sha256: null,
      bytes: null,
    };
  }

  const text = stringifyJsonSafe(value, {
    redactKey:
      policy.mode === "full" ? undefined : (key: string) => isSensitiveTraceKey(key, policy),
  });
  const bytes = Buffer.byteLength(text, "utf8");
  const sha256 = sha256Hex(text);
  const mustOffload = policy.mode === "reference" || bytes > policy.maxInlineBytes;
  if (!mustOffload) {
    return { inlineJson: text, ref: null, sha256, bytes };
  }

  if (!offload) {
    const reason = policy.mode === "reference" ? "offload_unavailable" : "inline_limit";
    return {
      inlineJson: payloadMarker(reason, sha256, bytes),
      ref: null,
      sha256,
      bytes,
    };
  }

  try {
    const ref = await offload({
      orgId: context.orgId,
      traceId: context.traceId,
      spanId: context.spanId,
      kind: context.kind,
      field: context.field,
      contentType: "application/json",
      body: text,
      sha256,
      bytes,
    });
    const storageKey = typeof ref?.storageKey === "string" ? ref.storageKey.trim() : "";
    if (!storageKey) {
      throw traceError(
        "TRACE_INVALID_OFFLOAD_REF",
        "Trace payload offload returned no storageKey",
        { orgId: context.orgId, traceId: context.traceId, spanId: context.spanId },
        502,
      );
    }
    const stored: TracePayloadRef = {
      storageKey,
      sha256,
      bytes,
    };
    return {
      inlineJson: payloadMarker("offloaded", sha256, bytes),
      ref: stored,
      sha256,
      bytes,
    };
  } catch (cause) {
    reportError({ operation: "offload", cause, orgId: context.orgId });
    return {
      inlineJson: payloadMarker("offload_failed", sha256, bytes),
      ref: null,
      sha256,
      bytes,
    };
  }
}

/**
 * Metadata is inline-only (no object-store column): redacted per policy and bounded to the
 * inline limit. `reference` mode still inlines the small redacted metadata; `none` omits it.
 */
export function prepareTraceMetadata(
  metadata: Record<string, unknown> | null | undefined,
  policy: TracePolicy,
): string {
  if (!metadata || Object.keys(metadata).length === 0) return "{}";
  if (policy.mode === "none") return payloadMarker("policy", null, null);
  const text = stringifyJsonSafe(metadata, {
    redactKey:
      policy.mode === "full" ? undefined : (key: string) => isSensitiveTraceKey(key, policy),
  });
  const bytes = Buffer.byteLength(text, "utf8");
  if (bytes > policy.maxInlineBytes) {
    return payloadMarker("inline_limit", sha256Hex(text), bytes);
  }
  return text;
}

/**
 * Usage `raw` is provider metadata, not an args/result blob, but it is still caller-supplied
 * JSON. Apply the same redaction and byte bound so it cannot bypass the payload policy. There is
 * no object-store reference column for usage raw, so oversized content becomes a hash/size
 * marker (`inline_limit`) instead of an inline blob.
 */
export function prepareTraceUsageRaw(raw: unknown, policy: TracePolicy): string | null {
  if (raw === null || raw === undefined) return null;
  if (policy.mode === "none") return payloadMarker("policy", null, null);
  const text = stringifyJsonSafe(raw, {
    redactKey:
      policy.mode === "full" ? undefined : (key: string) => isSensitiveTraceKey(key, policy),
  });
  const bytes = Buffer.byteLength(text, "utf8");
  if (bytes > policy.maxInlineBytes) {
    return payloadMarker("inline_limit", sha256Hex(text), bytes);
  }
  return text;
}
