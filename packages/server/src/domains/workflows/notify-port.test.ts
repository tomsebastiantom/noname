import { describe, expect, it, vi } from "vitest";
import type { NotifyInput, SendEmailResult } from "../notifications/ports";
import { createWorkflowNotifyPort } from "./notify-port";

/**
 * P1-1: the composition line that was missing.
 *
 * `bootstrap.ts` used to rebuild the notify input inline and omit `channel`, so `notify()` fell back to the trigger's
 * routing while the run recorded the channel the step asked for. The closure is now this function, which makes the seam
 * testable — and this test fails if any field stops being forwarded.
 */
function fakeNotify(result: SendEmailResult = { deliveryId: "delivery-1", jobId: "job-1" }) {
  return vi.fn(async (_orgId: string, _input: NotifyInput): Promise<SendEmailResult> => result);
}

describe("the workflow → comms notify port", () => {
  it("forwards the explicit channel, which the old inline closure dropped", async () => {
    const notify = fakeNotify();
    const port = createWorkflowNotifyPort(notify);

    await port("org-1", {
      trigger: "welcome",
      to: "buyer@example.com",
      idempotencyKey: "run-1:hello:0",
      channel: "in_app",
    });

    expect(notify).toHaveBeenCalledWith("org-1", {
      trigger: "welcome",
      to: "buyer@example.com",
      idempotencyKey: "run-1:hello:0",
      channel: "in_app",
    });
  });

  it("forwards every other field the step carries, and only the ones it has", async () => {
    const notify = fakeNotify();
    const port = createWorkflowNotifyPort(notify);

    await port("org-1", {
      trigger: "welcome",
      to: "buyer@example.com",
      idempotencyKey: "run-1:hello:0",
      userId: "user-1",
      variables: { name: "Jane" },
      locale: "fr-FR",
    });

    const [, input] = notify.mock.calls[0] ?? [];
    expect(input).toEqual({
      trigger: "welcome",
      to: "buyer@example.com",
      idempotencyKey: "run-1:hello:0",
      userId: "user-1",
      variables: { name: "Jane" },
      locale: "fr-FR",
    });
    // No `channel` key at all when the step named none: the trigger's routing decides, which is the documented rule.
    expect(Object.hasOwn(input ?? {}, "channel")).toBe(false);
  });

  it("passes the gate's refusal through unchanged, reason included", async () => {
    const notify = fakeNotify({
      deliveryId: "",
      jobId: "",
      skipped: true,
      reason: "no_consent",
      channel: "email",
    });
    const port = createWorkflowNotifyPort(notify);

    const result = await port("org-1", {
      trigger: "welcome",
      to: "buyer@example.com",
      idempotencyKey: "run-1:hello:0",
    });

    expect(result).toEqual({
      deliveryId: "",
      jobId: "",
      skipped: true,
      reason: "no_consent",
      channel: "email",
    });
  });
});
