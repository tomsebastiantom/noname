/**
 * The gate — the single choke point every message passes (RFC-COMMS-001 §4.4).
 *
 * Policy outcomes are values, not exceptions: a suppressed address is a normal, recorded reason.
 * Exceptions stay reserved for misconfiguration (no credentials, unknown provider).
 */

import { consentAllows } from "./consent";
import type { CommsChannel, CommsContact, CommsContactStorage, ConsentPurpose } from "./contacts";
import { contactAddress, normalizeAddress } from "./contacts";

export type GateReason =
  | "no_contact"
  | "no_address"
  | "suppressed"
  | "no_consent"
  | "test_mode_blocked";

export type Deliverability =
  | { ok: true; to: string; contactId: string | null; sandbox: boolean }
  | { ok: false; reason: GateReason; contactId: string | null };

export interface GateInput {
  channel: CommsChannel;
  purpose: ConsentPurpose;
  userId?: string | null;
  contactId?: string | null;
  /** Explicit override. Still gated — existing callers keep passing `to`. */
  address?: string | null;
}

export type CommsGate = (orgId: string, input: GateInput) => Promise<Deliverability>;

export function createCommsGate(deps: {
  storage: CommsContactStorage;
  /** Test mode redirects to the allowlist and marks the delivery `sandbox`. */
  testMode?: () => boolean;
}): CommsGate {
  const { storage, testMode } = deps;

  return async function gate(orgId, input) {
    const contact = await resolveContact(storage, orgId, input);

    let address: string | null;
    if (input.address !== undefined && input.address !== null && input.address !== "") {
      // An explicit address wins, but an explicit *invalid* address is an error the caller must
      // see — silently falling back to the contact's address would hide it.
      address = normalizeAddress(input.channel, input.address);
      if (!address) return { ok: false, reason: "no_address", contactId: contact?.id ?? null };
    } else {
      address = contact ? contactAddress(contact, input.channel) : null;
    }

    if (!address) {
      return {
        ok: false,
        reason: contact ? "no_address" : "no_contact",
        contactId: contact?.id ?? null,
      };
    }

    if (await storage.isSuppressed(orgId, input.channel, address)) {
      return { ok: false, reason: "suppressed", contactId: contact?.id ?? null };
    }

    if (contact) {
      const state = await storage.getConsentState(orgId, contact.id, input.purpose);
      if (!consentAllows(input.purpose, state)) {
        return { ok: false, reason: "no_consent", contactId: contact.id };
      }
    }

    if (testMode?.()) {
      const allowlist = await storage.listTestAllowlist(orgId, input.channel);
      const target = allowlist[0];
      if (!target) {
        return { ok: false, reason: "test_mode_blocked", contactId: contact?.id ?? null };
      }
      return { ok: true, to: target.address, contactId: contact?.id ?? null, sandbox: true };
    }

    return { ok: true, to: address, contactId: contact?.id ?? null, sandbox: false };
  };
}

async function resolveContact(
  storage: CommsContactStorage,
  orgId: string,
  input: GateInput,
): Promise<CommsContact | null> {
  if (input.contactId) {
    return storage.findContactById(orgId, input.contactId);
  }
  if (input.userId) {
    return storage.findContactByUserId(orgId, input.userId);
  }
  if (input.address) {
    return storage.findContactByAddress(
      orgId,
      input.channel,
      normalizeAddress(input.channel, input.address) ?? input.address,
    );
  }
  return null;
}
