import type { NotificationTemplateRepairRunStatus } from "@noname/contracts";

/**
 * Client side of the durable repair (D-034 residual b): the POST only returns a run id, so the
 * console polls the run's durable progress until a terminal state. The poll is bounded (no infinite
 * spinner); a transient read failure is retried inside the bound, while a typed 4xx is a real
 * refusal and propagates immediately.
 */

export type NotificationTemplateRepairRunner = {
  start: () => Promise<{ runId: string }>;
  read: (runId: string) => Promise<NotificationTemplateRepairRunStatus>;
  onProgress?: (status: NotificationTemplateRepairRunStatus) => void;
  pollIntervalMs?: number;
  maxPolls?: number;
};

export type NotificationTemplateRepairOutcome = {
  runId: string;
  status: NotificationTemplateRepairRunStatus | null;
  /** True when the poll bound expired before the run reached a terminal state. */
  timedOut: boolean;
};

export const NOTIFICATION_TEMPLATE_REPAIR_POLL_INTERVAL_MS = 1_000;
export const NOTIFICATION_TEMPLATE_REPAIR_MAX_POLLS = 90;

export function isTerminalNotificationTemplateRepairState(state: string): boolean {
  return state === "completed" || state === "completed_with_failures" || state === "failed";
}

function statusOf(error: unknown): number | undefined {
  if (!error || typeof error !== "object") return undefined;
  const status = (error as { status?: unknown }).status;
  return typeof status === "number" ? status : undefined;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function runNotificationTemplateRepair(
  runner: NotificationTemplateRepairRunner,
): Promise<NotificationTemplateRepairOutcome> {
  const pollIntervalMs = runner.pollIntervalMs ?? NOTIFICATION_TEMPLATE_REPAIR_POLL_INTERVAL_MS;
  const maxPolls = runner.maxPolls ?? NOTIFICATION_TEMPLATE_REPAIR_MAX_POLLS;
  const { runId } = await runner.start();

  let last: NotificationTemplateRepairRunStatus | null = null;
  for (let poll = 0; poll < maxPolls; poll += 1) {
    try {
      last = await runner.read(runId);
    } catch (error) {
      const status = statusOf(error);
      // A typed refusal (404/403/400) is final; a network/5xx blip is retried within the bound.
      if (status !== undefined && status < 500 && status !== 408) throw error;
      if (poll === maxPolls - 1) break;
      await sleep(pollIntervalMs);
      continue;
    }
    runner.onProgress?.(last);
    if (isTerminalNotificationTemplateRepairState(last.state)) {
      return { runId, status: last, timedOut: false };
    }
    if (poll === maxPolls - 1) break;
    await sleep(pollIntervalMs);
  }
  return { runId, status: last, timedOut: true };
}
