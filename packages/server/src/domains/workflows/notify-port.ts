import type { NotifyInput, SendEmailResult } from "../notifications/ports";
import type { WorkflowNotifyResult, WorkflowRunnerPorts } from "./ports";

/**
 * The workflow `send` step's half of the notify seam, extracted from `bootstrap.ts` so it can be tested.
 *
 * The root used to rebuild the notify input inline, field by field, and **omitted `channel`** — so `notify()` fell back
 * to the trigger's routing while the runner recorded the channel the step asked for: a `channel: "sms"` step sent email
 * and the run's facts said SMS. A closure in the composition root is untestable by construction, which is how that
 * defect survived; this function is the seam and `notify-port.test.ts` pins every field it forwards.
 *
 * The direction is `workflows → notifications` (RFC-REPORTS-001 §4's arrow, applied to comms): the port takes the
 * comms function, it does not import the domain.
 */
export type CommsNotifyFn = (orgId: string, input: NotifyInput) => Promise<SendEmailResult>;

export function createWorkflowNotifyPort(
  notify: CommsNotifyFn,
): NonNullable<WorkflowRunnerPorts["notify"]> {
  return async (orgId, input): Promise<WorkflowNotifyResult> => {
    const result = await notify(orgId, {
      trigger: input.trigger,
      to: input.to,
      idempotencyKey: input.idempotencyKey,
      ...(input.userId ? { userId: input.userId } : {}),
      ...(input.variables ? { variables: input.variables } : {}),
      ...(input.locale ? { locale: input.locale } : {}),
      // The line that was missing: without it the grammar's `channel` never reaches the gate.
      ...(input.channel ? { channel: input.channel } : {}),
    });
    return result;
  };
}
