import type { SendEmailResult } from "../ports";
import { createChannelGate } from "./channel-gate";
import { deliverEmail } from "./email";
import { deliverInApp } from "./in-app";
import { deliverPush } from "./push";
import { deliverSms } from "./sms";
import type { DeliveryDeps, DeliveryPlan } from "./types";

/**
 * Channel fan-out (SRV-CM-05 step 1): `notify()` resolves *what* to send, this module decides *where*
 * it goes and records what happened on each channel.
 *
 * The order is part of the behaviour and is deliberately the same one the old inline code used:
 * email, in-app, SMS, push. Every channel asks the gate for a decision even when the trigger did not
 * select it, because "the gate would have blocked this" is exactly the observe-mode evidence.
 */
export function createDeliveryModule(deps: DeliveryDeps) {
  return {
    /** Delivers one request; answers with the last channel that actually handed off a message. */
    async deliver(request: DeliveryPlan): Promise<SendEmailResult> {
      const gate = createChannelGate({
        gate: deps.gate,
        contacts: deps.contacts,
        contact: request.contact,
        orgId: request.orgId,
        userId: request.input.userId ?? null,
        purpose: request.purpose,
        gateMode: request.gateMode,
      });

      const results = [
        await deliverEmail(deps, gate, request),
        await deliverInApp(deps, gate, request),
        await deliverSms(deps, gate, request),
        await deliverPush(deps, gate, request),
      ];
      return lastDelivered(results);
    },
  };
}

/**
 * `notify()` has always answered with the last channel that sent, and with `skipped` when none did — a message whose
 * every selected channel was blocked or unset is a normal outcome, not an error.
 *
 * When nothing was sent the answer carries the **first** refusal in channel order (email, in-app, SMS, push): that is
 * the decision an operator reads, and the reason a workflow run records in its facts (COMMS-005 §5.3, §5.6).
 */
function lastDelivered(results: ReadonlyArray<SendEmailResult | null>): SendEmailResult {
  const delivered = results.filter(
    (result): result is SendEmailResult => result !== null && result.skipped !== true,
  );
  const last = delivered[delivered.length - 1];
  if (last) return last;

  const refused = results.filter(
    (result): result is SendEmailResult => result !== null && result.skipped === true,
  );
  // Nothing selected at all is a configuration answer, not a silence: the caller asked `notify()` for a message whose
  // trigger routes no channel and named none itself.
  return refused[0] ?? { deliveryId: "", jobId: "", skipped: true, reason: "no_channel" };
}
