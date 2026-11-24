/**
 * Consent ledger semantics (RFC-COMMS-001 §4.2).
 *
 * The ledger is append-only; these are the rules that read it. `transactional` is contractual and
 * always allowed. `service` is opt-out. `marketing` is opt-in: "unknown" means we never asked, and
 * never asked is not permission.
 */

import type { ConsentPurpose, ConsentState } from "./contacts";

export const CONSENT_PURPOSES: readonly ConsentPurpose[] = [
  "transactional",
  "service",
  "marketing",
] as const;

export const CONSENT_STATES: readonly ConsentState[] = ["granted", "withdrawn", "unknown"] as const;

export function isConsentPurpose(value: string): value is ConsentPurpose {
  return (CONSENT_PURPOSES as readonly string[]).includes(value);
}

export function isConsentState(value: string): value is ConsentState {
  return (CONSENT_STATES as readonly string[]).includes(value);
}

/**
 * May this purpose be delivered in this state?
 *
 * - transactional: yes, regardless of state (a receipt is part of the contract).
 * - service: unless explicitly withdrawn.
 * - marketing: only when explicitly granted.
 */
export function consentAllows(purpose: ConsentPurpose, state: ConsentState): boolean {
  if (purpose === "transactional") return true;
  if (purpose === "service") return state !== "withdrawn";
  return state === "granted";
}

/** The event a state change records, so the contact history reads like a story. */
export function consentEventType(state: ConsentState): "consent_granted" | "consent_withdrawn" {
  return state === "granted" ? "consent_granted" : "consent_withdrawn";
}

export interface ConsentRow {
  purpose: ConsentPurpose;
  state: ConsentState;
  recordedAt: Date;
}

/** Latest row per purpose — the in-memory twin of the `comms_consent_state` projection. */
export function latestConsentStates(rows: ConsentRow[]): Map<ConsentPurpose, ConsentState> {
  const sorted = [...rows].sort((a, b) => a.recordedAt.getTime() - b.recordedAt.getTime());
  const latest = new Map<ConsentPurpose, ConsentState>();
  for (const row of sorted) latest.set(row.purpose, row.state);
  return latest;
}
