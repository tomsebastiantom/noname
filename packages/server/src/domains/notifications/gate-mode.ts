/**
 * Gate rollout modes (RFC-COMMS-001 §6.5).
 *
 * `observe` computes the decision and records what *would* have been blocked, then sends anyway.
 * It exists so the gate can be deployed against real traffic before it is allowed to block any, and
 * so the operator can see the diff — "N messages would have been skipped, for these reasons" —
 * before flipping the tenant to `enforce`.
 *
 * Two reasons are deliberately **not** observable:
 * - `test_mode_blocked`: refusing to send in test mode is a safety control, not a policy opinion.
 * - `no_address`: there is nothing to send to, so observing it would mean inventing a destination.
 * The rest (`suppressed`, `no_consent`) are exactly what the rollout is for.
 */

import type { CommsGateMode, TenantIntegrations } from "../../kernel/documents/ports/tenant";

export function resolveGateMode(
  configured: unknown,
  envDefault: string | undefined = process.env.COMMS_GATE_MODE,
): CommsGateMode {
  if (configured === "observe" || configured === "enforce") return configured;
  return envDefault === "observe" ? "observe" : "enforce";
}

/** Reasons an observe-mode gate records and then sends past. */
export function overridesInObserve(mode: CommsGateMode, reason: string): boolean {
  if (mode !== "observe") return false;
  return reason === "suppressed" || reason === "no_consent" || reason === "fatigued";
}

/** Tenant setting wins; `COMMS_GATE_MODE` is the platform default; enforce is the fallback. */
export function readGateMode(
  settings: { integrations?: TenantIntegrations } | null,
): CommsGateMode {
  return resolveGateMode(settings?.integrations?.comms?.gateMode);
}
