import type { CommsChannel } from "./contacts";

/**
 * **One spelling** for "why nothing was sent" (RFC-COMMS-005 §3, §5.3).
 *
 * The gate's own reasons, the policy refusals that are not gate decisions (`preference`, `quiet_hours`, the
 * frequency cap) and the transport facts that mean "we could not" (`no_address`, `no_device`, …) all used to be
 * ad-hoc strings: the contact log spelled them `email:no_consent`, `notify()` returned `{ skipped: true }` with
 * nothing, and a run copied whatever arrived (or `not_reported`). One union, one composer
 * (`contactEventReason`) and one classifier (`skipKind`) so a consumer can tell "the person said no" from
 * "the address is unusable" without parsing prose.
 */
export type CommsSkipReason =
  // The gate's decisions (RFC-COMMS-001 §4.4).
  | "no_contact"
  | "no_address"
  | "suppressed"
  | "no_consent"
  | "test_mode_blocked"
  // Policy refusals that are not gate decisions.
  | "preference"
  | "quiet_hours"
  // Transport facts: the message was not offered to a provider at all.
  | "no_device"
  | "no_provider"
  /** The platform that has no push transport (`push:no_provider:ios`); the suffix is the operator's detail. */
  | `no_provider:${string}`
  | "no_recipient"
  | "no_channel"
  // The per-person cap (RFC-COMMS-004 §6.3); the numbers are part of the operator's answer.
  | `marketing:fatigued:${number}/${number}`;

export type CommsSkipKind = "policy" | "transport" | "configuration";

/**
 * What kind of answer a skip is.
 *
 * `policy` — a decision (consent, suppression, preference, the cap, quiet hours). `transport` — there was no
 * address or no device to deliver to. `configuration` — this deployment cannot honour the request (no channel
 * selected, test mode with an empty allowlist). The distinction is what tells an operator whether to talk to the
 * customer, fix the data, or fix the setup.
 */
export function skipKind(reason: CommsSkipReason): CommsSkipKind {
  if (reason.startsWith("marketing:fatigued:")) return "policy";
  // `no_provider:<platform>` is the same transport fact with the operator's detail attached.
  if (reason.startsWith("no_provider")) return "transport";
  switch (reason) {
    case "no_contact":
    case "no_address":
    case "no_device":
    case "no_provider":
    case "no_recipient":
      return "transport";
    case "no_channel":
    case "test_mode_blocked":
      return "configuration";
    default:
      return "policy";
  }
}

/**
 * The contact-event spelling: `<channel>:<reason>`.
 *
 * Every writer of a `comms_contact_events.reason` uses this, so the log and the run's recorded reason are the same
 * vocabulary with the channel prefixed — not two strings that happen to look alike.
 */
export function contactEventReason(channel: CommsChannel, reason: CommsSkipReason): string {
  return `${channel}:${reason}`;
}

/** The fatigue cap's reason, built in one place so its shape cannot drift from the union above. */
export function fatigueReason(count: number, limit: number): CommsSkipReason {
  return `marketing:fatigued:${count}/${limit}`;
}
