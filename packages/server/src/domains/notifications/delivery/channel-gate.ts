import type { CommsGateMode } from "../../../kernel/documents/ports";
import type { CommsChannel, CommsContact, CommsContactStorage, ConsentPurpose } from "../contacts";
import type { CommsGate, Deliverability as GateDecision } from "../gate";
import { overridesInObserve } from "../gate-mode";
import { contactEventReason } from "../skip-reasons";

/**
 * The gate, as one `notify()` call uses it (RFC-COMMS-001 §4.4/§6.5).
 *
 * Every channel gets a decision, whether or not the trigger asked for that channel: a skip is a fact
 * the operator can look up, not an optimisation. In observe mode a blocked decision is recorded as
 * `would_skip` and the send continues — except for the two reasons that are safety controls rather
 * than policy (`test_mode_blocked`, `no_address`), which still block.
 */
export interface ChannelGate {
  decide(channel: CommsChannel, address: string | null | undefined): Promise<GateDecision>;
  applyMode(
    channel: CommsChannel,
    decision: GateDecision,
    fallbackAddress: string | null,
  ): Promise<GateDecision>;
}

export function createChannelGate(input: {
  gate?: CommsGate;
  contacts?: Pick<CommsContactStorage, "recordContactEvent">;
  contact: CommsContact | null;
  orgId: string;
  userId: string | null;
  purpose: ConsentPurpose;
  gateMode: CommsGateMode;
}): ChannelGate {
  const { gate, contacts, contact, orgId, userId, purpose, gateMode } = input;

  return {
    decide(channel, address) {
      if (!gate) {
        return Promise.resolve({
          ok: true,
          to: address ?? "",
          contactId: contact?.id ?? null,
          sandbox: false,
        });
      }
      return gate(orgId, {
        channel,
        purpose,
        contactId: contact?.id ?? null,
        userId,
        address: address ?? null,
      });
    },

    async applyMode(channel, decision, fallbackAddress) {
      if (decision.ok || !contact || !contacts) return decision;

      // One spelling for the log and the run: the gate's reason is already a `CommsSkipReason` (a `GateReason` is a
      // subset of it), and `contactEventReason` is the only place the channel prefix is written.
      const reason = contactEventReason(channel, decision.reason);
      if (overridesInObserve(gateMode, decision.reason) && fallbackAddress) {
        await contacts.recordContactEvent({
          orgId,
          contactId: contact.id,
          type: "would_skip",
          reason,
        });
        return { ok: true, to: fallbackAddress, contactId: contact.id, sandbox: false };
      }

      await contacts.recordContactEvent({
        orgId,
        contactId: contact.id,
        type: "skipped",
        reason,
      });
      return decision;
    },
  };
}
