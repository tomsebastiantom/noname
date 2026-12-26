import { NotFoundError } from "../../../kernel/errors/domain-error";
import { noteSwallowed } from "../../../platform/swallowed";
import type { NotificationTemplatesEnsurerPort } from "./notification-templates";
import {
  isNotificationTemplateRepairCandidate,
  type NotificationTemplateDefaultsReport,
  type NotificationTemplateRepairResult,
  repairNotificationTemplateTenant,
} from "./notification-templates";
import type { ProvisioningStore } from "./ports";
import type { NotificationTemplateRepairRunState } from "./schema";
import type { DirectoryPort } from "./service";

/**
 * Durable asynchronous notification-template repair (D-034 residual b).
 *
 * The estate walk is split into keyset batches: a BullMQ job owns the walk, the run row owns the
 * cursor + committed counts, and each batch is committed in one DB transaction together with its
 * result rows. A crash before the commit re-runs the same batch (the ensurer is idempotent); a crash
 * after it resumes from the next cursor. Per-tenant failures are recorded and the batch continues.
 *
 * Precedent: BullMQ job progress (the worker reports committed counts), Kubernetes Job status
 * (durable terminal state on the run object), and Stripe 202 + operation polling (POST returns a
 * run id; GET reads its progress).
 */

export const NOTIFICATION_TEMPLATE_REPAIR_BATCH_SIZE = 25;

export type NotificationTemplateRepairRunCounts = {
  processed: number;
  examined: number;
  ensured: number;
  failed: number;
  noRecord: number;
  skipped: number;
};

export type NotificationTemplateRepairRun = NotificationTemplateRepairRunCounts & {
  id: string;
  state: NotificationTemplateRepairRunState;
  actorId: string;
  cursor: string | null;
  lastError: string | null;
  createdAt: Date;
  startedAt: Date | null;
  updatedAt: Date;
  finishedAt: Date | null;
};

/** Wire shape of the GET progress route; dates cross the wire as ISO strings. */
export type NotificationTemplateRepairRunStatus = NotificationTemplateRepairRunCounts & {
  runId: string;
  state: NotificationTemplateRepairRunState;
  actorId: string;
  cursor: string | null;
  lastError: string | null;
  createdAt: string;
  startedAt: string | null;
  updatedAt: string;
  finishedAt: string | null;
};

export type NotificationTemplateRepairProgress = NotificationTemplateRepairRunCounts & {
  state: NotificationTemplateRepairRunState;
  cursor: string | null;
};

export type NotificationTemplateRepairBatchResult = {
  orgId: string;
  slug: string;
  ok: boolean;
  stepRecorded: boolean;
  report: NotificationTemplateDefaultsReport | null;
  error: string | null;
};

export type NotificationTemplateRepairCommitBatch = {
  runId: string;
  /** Optimistic guard: the cursor the batch was read at; a competing worker advances it once. */
  expectedCursor: string | null;
  nextCursor: string;
  counts: NotificationTemplateRepairRunCounts;
  results: readonly NotificationTemplateRepairBatchResult[];
  at: Date;
};

export type NotificationTemplateRepairRunStore = {
  /** Atomic create-or-return-active: the partial unique index decides a concurrent start race. */
  startOrGetActive(input: {
    actorId: string;
    now: Date;
  }): Promise<{ run: NotificationTemplateRepairRun; created: boolean }>;
  get(runId: string): Promise<NotificationTemplateRepairRun | null>;
  markRunning(runId: string, at: Date): Promise<NotificationTemplateRepairRun | null>;
  commitBatch(
    input: NotificationTemplateRepairCommitBatch,
  ): Promise<{ applied: boolean; run: NotificationTemplateRepairRun | null }>;
  /** Returns the terminal row only when this call consumed the active → terminal transition; null otherwise. */
  finish(input: {
    runId: string;
    state: "completed" | "completed_with_failures";
    at: Date;
  }): Promise<NotificationTemplateRepairRun | null>;
  fail(input: {
    runId: string;
    error: string;
    at: Date;
  }): Promise<NotificationTemplateRepairRun | null>;
};

export function notificationTemplateRepairRunStatus(
  run: NotificationTemplateRepairRun,
): NotificationTemplateRepairRunStatus {
  return {
    runId: run.id,
    state: run.state,
    actorId: run.actorId,
    cursor: run.cursor,
    processed: run.processed,
    examined: run.examined,
    ensured: run.ensured,
    failed: run.failed,
    noRecord: run.noRecord,
    skipped: run.skipped,
    lastError: run.lastError,
    createdAt: run.createdAt.toISOString(),
    startedAt: run.startedAt ? run.startedAt.toISOString() : null,
    updatedAt: run.updatedAt.toISOString(),
    finishedAt: run.finishedAt ? run.finishedAt.toISOString() : null,
  };
}

export function notificationTemplateRepairProgress(
  run: NotificationTemplateRepairRun,
): NotificationTemplateRepairProgress {
  return {
    state: run.state,
    cursor: run.cursor,
    processed: run.processed,
    examined: run.examined,
    ensured: run.ensured,
    failed: run.failed,
    noRecord: run.noRecord,
    skipped: run.skipped,
  };
}

export function isTerminalNotificationTemplateRepairState(
  state: NotificationTemplateRepairRunState,
): boolean {
  return state === "completed" || state === "completed_with_failures" || state === "failed";
}

/**
 * Start a repair or return the currently active one. The run row is durable before the queue handoff:
 * if enqueueing fails, a newly created run is marked failed (so the active-run invariant is not held
 * by a run that can never run) and the caller sees the error. An existing active run re-enqueues the
 * same job id, which recovers a lost/terminal queue job without creating a second estate walk.
 */
export async function startNotificationTemplateRepairRun(
  deps: {
    store: Pick<NotificationTemplateRepairRunStore, "startOrGetActive" | "fail">;
    enqueue: (runId: string) => Promise<unknown>;
    now?: () => Date;
  },
  input: { actorId: string },
): Promise<{ runId: string; created: boolean }> {
  const { run, created } = await deps.store.startOrGetActive({
    actorId: input.actorId,
    now: (deps.now ?? (() => new Date()))(),
  });
  try {
    await deps.enqueue(run.id);
  } catch (cause) {
    if (created) {
      try {
        await deps.store.fail({
          runId: run.id,
          error: cause instanceof Error ? cause.message : String(cause),
          at: (deps.now ?? (() => new Date()))(),
        });
      } catch (failCause) {
        noteSwallowed("provisioning.repair-enqueue-fail-mark", failCause);
      }
    }
    throw cause;
  }
  return { runId: run.id, created };
}

export type NotificationTemplateRepairProcessDeps = {
  store: NotificationTemplateRepairRunStore;
  directory: Pick<DirectoryPort, "list">;
  ensure: NotificationTemplatesEnsurerPort;
  provisioningStore: Pick<ProvisioningStore, "get" | "mergeStep">;
  batchSize?: number;
  now?: () => Date;
  /** Completion audit sink; metadata is the bounded summary (counts + run id), never per-tenant rows. */
  audit?: (input: {
    action: string;
    actorId: string;
    metadata?: Record<string, unknown>;
  }) => Promise<void>;
};

export type NotificationTemplateRepairProcessInput = {
  runId: string;
  /** Reports committed progress to BullMQ (and any test observer); never used as the source of truth. */
  onProgress?: (progress: NotificationTemplateRepairProgress) => Promise<void> | void;
};

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/**
 * Walk the directory from the run's persisted cursor in keyset batches.
 *
 * A batch's result rows, cursor and counts commit atomically. If the process dies before the commit
 * the batch is reprocessed (and the ensurer is idempotent, so no second template is written); if it
 * dies after, the next page starts `afterSlug` the last committed slug. Completed batches are never
 * counted twice because a retry only re-reads the cursor.
 */
export async function processNotificationTemplateRepairRun(
  deps: NotificationTemplateRepairProcessDeps,
  input: NotificationTemplateRepairProcessInput,
): Promise<NotificationTemplateRepairRun> {
  const now = deps.now ?? (() => new Date());
  const batchSize = deps.batchSize ?? NOTIFICATION_TEMPLATE_REPAIR_BATCH_SIZE;
  const initial = await deps.store.get(input.runId);
  if (!initial) throw new NotFoundError("Notification template repair run", input.runId);
  let run: NotificationTemplateRepairRun = initial;
  if (isTerminalNotificationTemplateRepairState(run.state)) return run;

  run = (await deps.store.markRunning(run.id, now())) ?? run;
  if (isTerminalNotificationTemplateRepairState(run.state)) return run;

  for (;;) {
    const page = await deps.directory.list({
      limit: batchSize,
      ...(run.cursor ? { afterSlug: run.cursor } : {}),
    });
    if (page.length === 0) break;

    const counts: NotificationTemplateRepairRunCounts = {
      processed: 0,
      examined: 0,
      ensured: 0,
      failed: 0,
      noRecord: 0,
      skipped: 0,
    };
    const results: NotificationTemplateRepairBatchResult[] = [];
    for (const tenant of page) {
      counts.processed += 1;
      if (!isNotificationTemplateRepairCandidate(tenant)) {
        counts.skipped += 1;
        continue;
      }
      counts.examined += 1;
      const outcome = await repairNotificationTemplateTenant(tenant, {
        ensure: deps.ensure,
        store: deps.provisioningStore,
        now: () => now().toISOString(),
      });
      const result: NotificationTemplateRepairResult = outcome.result;
      if (outcome.noRecord) counts.noRecord += 1;
      if (result.ok) counts.ensured += 1;
      else counts.failed += 1;
      results.push({
        orgId: result.orgId,
        slug: result.slug,
        ok: result.ok,
        stepRecorded: result.stepRecorded,
        report: result.report ?? null,
        error: result.error ?? null,
      });
    }

    const nextCursor = page[page.length - 1]?.slug as string;
    const commit = await deps.store.commitBatch({
      runId: run.id,
      expectedCursor: run.cursor,
      nextCursor,
      counts,
      results,
      at: now(),
    });
    if (commit.applied && commit.run) {
      run = commit.run;
      await input.onProgress?.(notificationTemplateRepairProgress(run));
    } else {
      // A competing worker advanced the cursor or finished the run: adopt its state and never
      // double-count this page. Continue only when the run is still active.
      const current: NotificationTemplateRepairRun | null =
        commit.run ?? (await deps.store.get(run.id));
      if (!current) throw new NotFoundError("Notification template repair run", run.id);
      run = current;
      if (isTerminalNotificationTemplateRepairState(run.state)) return run;
    }
    // A short page is the end of the ordered directory; a full page may have a successor.
    if (page.length < batchSize) break;
  }

  if (!isTerminalNotificationTemplateRepairState(run.state)) {
    const finalState = run.failed > 0 ? "completed_with_failures" : "completed";
    // Finish first: the completion audit is tied to the one successful terminal transition. The
    // store's finish returns null when another finisher already consumed the transition, so only
    // that winner audits; a retried job sees the terminal row and returns without auditing again.
    const finished = await deps.store.finish({
      runId: run.id,
      state: finalState,
      at: now(),
    });
    if (!finished) {
      run = (await deps.store.get(run.id)) ?? run;
      return run;
    }
    run = finished;
    if (deps.audit && (run.state === "completed" || run.state === "completed_with_failures")) {
      try {
        await deps.audit({
          action: "platform.tenants.notification_templates_repair_completed",
          actorId: run.actorId,
          metadata: {
            runId: run.id,
            state: run.state,
            processed: run.processed,
            examined: run.examined,
            ensured: run.ensured,
            failed: run.failed,
            noRecord: run.noRecord,
            skipped: run.skipped,
          },
        });
      } catch (cause) {
        // The durable terminal state is already committed; the evidence sink is best effort after
        // that transition and its failure is counted, never turned into a failed run.
        noteSwallowed("provisioning.notification-template-repair-audit", cause);
      }
    }
    // Audit is written before the final progress update: a throwing progress sink after the
    // terminal transition must not make a retry skip the already-due completion audit.
    await input.onProgress?.(notificationTemplateRepairProgress(run));
  }
  return run;
}

/**
 * The job body wrapper: a transient failure is rethrown so BullMQ retries from the committed cursor;
 * only the final attempt marks the durable run `failed` (never earlier, or retries would see a
 * terminal run and return without doing the work).
 */
export async function runNotificationTemplateRepairJob(
  deps: NotificationTemplateRepairProcessDeps,
  input: NotificationTemplateRepairProcessInput & { isFinalAttempt: boolean },
): Promise<NotificationTemplateRepairRun> {
  try {
    return await processNotificationTemplateRepairRun(deps, input);
  } catch (cause) {
    if (input.isFinalAttempt) {
      try {
        await deps.store.fail({
          runId: input.runId,
          error: errorMessage(cause),
          at: (deps.now ?? (() => new Date()))(),
        });
      } catch (failCause) {
        noteSwallowed("provisioning.notification-template-repair-fail", failCause);
      }
    }
    throw cause;
  }
}
