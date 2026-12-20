import { createHash } from "node:crypto";
import { agentEvalError } from "./errors";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Org ids are opaque text; trim and bound for the wide columns (same rule as the trace store). */
export function normalizeEvalOrgId(value: unknown): string {
  if (typeof value !== "string") {
    throw agentEvalError("AGENT_EVAL_INVALID_ORG", "orgId must be a non-empty string");
  }
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 128) {
    throw agentEvalError(
      "AGENT_EVAL_INVALID_ORG",
      "orgId must be 1..128 non-whitespace characters",
    );
  }
  return trimmed;
}

export function normalizeEvalUuid(value: unknown, field: string): string {
  if (typeof value !== "string") {
    throw agentEvalError("AGENT_EVAL_INVALID_ID", `${field} must be a UUID`, { field });
  }
  const normalized = value.trim().toLowerCase();
  if (!UUID_RE.test(normalized)) {
    throw agentEvalError("AGENT_EVAL_INVALID_ID", `${field} must be a UUID`, { field });
  }
  return normalized;
}

/** Prompt text is stored only as this hash; the result row never carries the prompt. */
export function hashPrompt(prompt: string): string {
  return createHash("sha256").update(prompt).digest("hex");
}
