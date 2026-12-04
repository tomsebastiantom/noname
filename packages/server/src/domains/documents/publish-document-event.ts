import { eventBus } from "../../kernel/runtime/event-bus";

/**
 * The documents domain's only way to announce that something happened (SRV-C-03).
 *
 * **It is not durable yet, and this says so rather than implying otherwise:** the call is still `void eventBus.publish(...)`, so an event published while the process
 * dies is lost. What it buys today is one place to attach the transactional outbox the owner decided on — a row written in the caller's transaction and relayed by
 * `createRelayLoop` — instead of fifteen call sites that would each have to be found and edited later.
 *
 * It is a separate leaf from `events.ts` deliberately: that module is pure constants, and importing the bus there would make `events → event-bus → domain-events → events`
 * a cycle.
 *
 * `events-seam.test.ts` fails if any module in this domain calls `eventBus.publish` outside this file, so the seam cannot be bypassed silently.
 */
export function publishDocumentEvent(name: string, payload: Record<string, unknown>): void {
  void eventBus.publish(name, payload);
}
