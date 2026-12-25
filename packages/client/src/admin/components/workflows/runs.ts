import type {
  WorkflowDocumentDto,
  WorkflowRunDto,
  WorkflowRunEventDto,
  WorkflowRunViewDto,
} from "@noname/contracts/workflows";
import { fillWorkflowLabel as fill, type RunHistoryLabels } from "./workflows-admin-labels";

/**
 * Run history, as the operator reads it (RFC-WORKFLOW-001 §8's four questions).
 *
 * Four things must be answerable from the record and are computed here, not in JSX:
 *
 * 1. **What happened** — the event timeline, one line per event.
 * 2. **What each step produced** — one row per step in the *pinned* definition, with the fact that step recorded or
 *    the honest reason there is none (`wait` records no fact; a step the run never reached is not "empty").
 * 3. **Why nothing was sent** — the `send_skipped` reason and its kind, from the event (authoritative) with the run's
 *    facts as a fallback for runs recorded before the event existed.
 * 4. **Why it is parked** — `next_step_at`, the awaited event, and how long from now.
 *
 * Everything is a pure function of the wire DTOs, so the answers are testable without a DOM or a server.
 */

export interface StepFactRow {
  stepId: string;
  kind: string;
  /**
   * What the timeline says happened to this step.
   *
   * `recorded` — a fact exists; `completed-no-fact` — it ran and recorded none (a wait, an await resolved, a switch,
   * an end); `parked-here` — the run is waiting on it right now; `failed` — the step failed (caught or not);
   * `stopped-here` — a cancel landed on it; `running-here` / `not-reached` — the run is in it or never got there.
   */
  state:
    | "recorded"
    | "completed-no-fact"
    | "parked-here"
    | "running-here"
    | "failed"
    | "stopped-here"
    | "not-reached";
  fact: unknown;
  /** What the step completed/parked/failed *with* from the timeline (branch, item count, awaited event, error). */
  detail: string | null;
}

/**
 * The definition a run was started from, by the id the run pins (version is the fallback). The fallback goes through
 * the immutable workflow id and the version number, never the display label: two workflows may share a label.
 */
export function definitionForRun(
  definitions: WorkflowDocumentDto[],
  run: Pick<WorkflowRunDto, "documentId" | "workflowId" | "version">,
): WorkflowDocumentDto | null {
  return (
    definitions.find((definition) => definition.id === run.documentId) ??
    definitions.find(
      (definition) =>
        definition.workflowId === run.workflowId && definition.version === run.version,
    ) ??
    null
  );
}

/**
 * What a step completed with, from its `step_completed` payload.
 *
 * A `switch` records no fact — the branch it took is the answer (`executeSwitch` puts the matched condition, or the
 * string `default`, in `payload.branch`), and a `foreach` puts its item count in `payload.items`. Without this the
 * history says "completed — this step records no fact", which is true and useless: the operator asked *why it took a
 * branch* (RFC-WORKFLOW-001 §8 question 3).
 */
export function describeCompletion(
  payload: Record<string, unknown> | null,
  labels: RunHistoryLabels,
): string | null {
  if (!payload) return null;
  const branch = payload.branch;
  if (branch === "default") return labels.completionDefaultBranchLabel;
  if (branch !== undefined)
    return fill(labels.completionMatchedTemplate, { branch: JSON.stringify(branch) });
  if (typeof payload.items === "number")
    return fill(labels.completionItemsTemplate, { count: payload.items });
  return null;
}

/**
 * What a `parked` event says the run is waiting for.
 *
 * The four park shapes are deliberately distinct: an `await` names its event, a `foreach` names the item cursor, a
 * retry names the attempt, and a plain `wait` has only a deadline. A single "parked" would hide which question the
 * operator can answer.
 */
export interface ParkedSubWorkflow {
  runId: string;
  name: string;
  workflowId: string | null;
}

function subWorkflowLink(payload: Record<string, unknown>): ParkedSubWorkflow | null {
  const sub = asObject(payload.subWorkflow);
  if (!sub || typeof sub.runId !== "string" || sub.runId.length === 0) return null;
  return {
    runId: sub.runId,
    name: typeof sub.name === "string" && sub.name.length > 0 ? sub.name : sub.runId,
    workflowId: typeof sub.workflowId === "string" ? sub.workflowId : null,
  };
}

/** The child run of the latest parked event that names one, or null when the timeline has no such link. */
export function parkedSubWorkflow(events: WorkflowRunEventDto[]): ParkedSubWorkflow | null {
  const ordered = [...events].sort((left, right) => left.seq - right.seq);
  for (let index = ordered.length - 1; index >= 0; index -= 1) {
    const event = ordered[index];
    if (event?.type !== "parked") continue;
    const link = subWorkflowLink(event.payload);
    if (link) return link;
  }
  return null;
}

function parkedDetail(payload: Record<string, unknown>, labels: RunHistoryLabels): string {
  const awaited = asObject(payload.await);
  if (awaited && typeof awaited.event === "string") {
    const timeout =
      typeof awaited.timeoutAt === "string"
        ? fill(labels.parkedTimeoutSuffixTemplate, { timeout: awaited.timeoutAt })
        : "";
    return fill(labels.parkedWaitingEventTemplate, { event: awaited.event, timeout });
  }
  const loop = asObject(payload.foreach);
  if (loop && typeof loop.item === "number" && typeof loop.itemCount === "number") {
    const next =
      typeof loop.nextNestedStep === "number"
        ? fill(labels.parkedLoopNextTemplate, { step: loop.nextNestedStep + 1 })
        : "";
    return fill(labels.parkedLoopTemplate, {
      item: loop.item + 1,
      count: loop.itemCount,
      next,
    });
  }
  const subWorkflow = subWorkflowLink(payload);
  if (subWorkflow) {
    return fill(labels.parkedSubWorkflowTemplate, {
      runId: subWorkflow.runId,
      name: subWorkflow.name,
    });
  }
  if (typeof payload.retryAttempt === "number") {
    const delay =
      typeof payload.delayMs === "number"
        ? fill(labels.parkedRetryDelayTemplate, { delay: payload.delayMs })
        : "";
    return fill(labels.retryAttemptTemplate, {
      attempt: payload.retryAttempt,
      delay,
    });
  }
  const next = text(payload.nextStepAt);
  return next ? fill(labels.parkedUntilTemplate, { when: next }) : labels.parkedWaitingLabel;
}

interface StepActivity {
  outcome: "completed" | "failed" | "parked";
  detail: string | null;
}

/**
 * Per-step outcomes from the run timeline.
 *
 * This is where the runner's vocabulary is translated, and it only knows the timeline (not a guessed completion
 * order): a `wait` never emits `step_completed` — it parks and the run's `currentStep` moves to its successor;
 * an `await` stays on its step and later emits `timed_out` or `event_received`; an `end` finishes through
 * `finished`; a failure is `failed` (run) or `step_failed` (caught). Deriving from events is what keeps a
 * successful run from rendering its wait and end as "not reached", and a failed step from rendering "running here".
 */
function activityFromEvents(
  events: WorkflowRunEventDto[],
  labels: RunHistoryLabels,
): Map<string, StepActivity> {
  const activities = new Map<string, StepActivity>();
  const lastCompletedSeq = new Map<string, number>();
  const ordered = [...events].sort((left, right) => left.seq - right.seq);
  for (const event of ordered) {
    const stepId = event.stepId;
    if (!stepId) continue;
    switch (event.type) {
      case "step_completed":
        activities.set(stepId, {
          outcome: "completed",
          detail: describeCompletion(event.payload, labels),
        });
        lastCompletedSeq.set(stepId, event.seq);
        break;
      case "step_failed": {
        const error = text(event.payload.error) ?? labels.errorNotRecordedLabel;
        const caught = text(event.payload.catch);
        activities.set(stepId, {
          outcome: "failed",
          detail: caught ? fill(labels.caughtFailureTemplate, { catch: caught, error }) : error,
        });
        break;
      }
      case "parked":
        activities.set(stepId, {
          outcome: "parked",
          detail: parkedDetail(event.payload, labels),
        });
        break;
      case "timed_out":
        activities.set(stepId, {
          outcome: "completed",
          detail: fill(labels.timedOutWaitingTemplate, {
            event: text(event.payload.event) ?? labels.theEventLabel,
          }),
        });
        break;
      case "event_received":
        activities.set(stepId, {
          outcome: "completed",
          detail: fill(labels.eventArrivedTemplate, {
            event: text(event.payload.event) ?? labels.receivedEventNameLabel,
          }),
        });
        break;
      case "finished": {
        // `catch: "end"` emits `step_failed` and then `finished` for the same step. The failure is the answer.
        const existing = activities.get(stepId);
        if (existing?.outcome === "failed") break;
        activities.set(stepId, {
          outcome: "completed",
          detail: text(event.payload.reason) ?? labels.runFinishedFallbackLabel,
        });
        break;
      }
      case "failed": {
        // A run-level failure names the step the run stopped on. When it is the step that *just* completed (the
        // step-budget path in `advance()`), the step succeeded; only the run failed.
        if (lastCompletedSeq.get(stepId) === event.seq - 1) break;
        activities.set(stepId, {
          outcome: "failed",
          detail: text(event.payload.error) ?? labels.runFailedFallbackLabel,
        });
        break;
      }
      default:
        break;
    }
  }
  return activities;
}

function stepsOfDocument(definition: WorkflowDocumentDto | null): Array<{
  id: string;
  kind: string;
}> {
  const raw = definition?.document.steps;
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((step) =>
    typeof step === "object" &&
    step !== null &&
    typeof (step as { id?: unknown }).id === "string" &&
    typeof (step as { kind?: unknown }).kind === "string"
      ? [{ id: (step as { id: string }).id, kind: (step as { kind: string }).kind }]
      : [],
  );
}

/**
 * The step table's caption, honest about which half of the record is on screen.
 *
 * With the pinned definition in hand the table is one row per declared step (wait/end record no fact). When the
 * definition row is not in the list the table can only show the facts the run recorded — saying "one row per step of
 * the pinned definition" there would describe rows that do not exist.
 */
export function stepTableCaption(
  definition: WorkflowDocumentDto | null,
  run: WorkflowRunDto,
  labels: RunHistoryLabels,
): string {
  return definition
    ? fill(labels.stepTableCaptionPinnedTemplate, { version: run.version })
    : fill(labels.stepTableCaptionMissingTemplate, { version: run.version });
}

/**
 * One row per step of the pinned definition.
 *
 * A run whose definition is no longer in the list still shows every fact it recorded — the facts are the record, and
 * hiding them because a definition row is missing would hide the answer.
 */
export function stepFactRows(
  definition: WorkflowDocumentDto | null,
  run: WorkflowRunDto,
  labels: RunHistoryLabels,
  events: WorkflowRunEventDto[] = [],
): StepFactRow[] {
  const activities = activityFromEvents(events, labels);
  const declared = stepsOfDocument(definition);
  const rows: StepFactRow[] = [];
  const seen = new Set<string>();

  for (const step of declared) {
    seen.add(step.id);
    rows.push(rowFor(step.id, step.kind, run, activities.get(step.id) ?? null, labels));
  }

  for (const [stepId, fact] of Object.entries(run.facts)) {
    if (seen.has(stepId) || isAttemptBookkeeping(fact)) continue;
    rows.push({
      stepId,
      kind:
        typeof fact === "object" &&
        fact !== null &&
        typeof (fact as { kind?: unknown }).kind === "string"
          ? String((fact as { kind: string }).kind)
          : labels.unknownKindLabel,
      state: "recorded",
      fact,
      detail: activities.get(stepId)?.detail ?? null,
    });
  }
  return rows;
}

/**
 * Facts the runner writes about an *attempt*, not about what the step produced.
 *
 * `{ retries: n }` is the counter a failed step parks with (`clearRetryCount` removes it on success); `{ error: "…" }`
 * is what a caught failure leaves (`runner.ts` catch path). Printing either as the step's result is the round-3/4 P1:
 * a retry park must read "parked here", and a caught failure must read "failed".
 */
function isAttemptBookkeeping(fact: unknown): boolean {
  if (typeof fact !== "object" || fact === null || Array.isArray(fact)) return false;
  const keys = Object.keys(fact);
  if (keys.length !== 1) return false;
  if (keys[0] === "retries") return typeof (fact as { retries?: unknown }).retries === "number";
  if (keys[0] === "error") return typeof (fact as { error?: unknown }).error === "string";
  return false;
}

function retryCount(fact: unknown): number | null {
  if (typeof fact !== "object" || fact === null || Array.isArray(fact)) return null;
  const value = (fact as { retries?: unknown }).retries;
  return typeof value === "number" ? value : null;
}

function rowFor(
  stepId: string,
  kind: string,
  run: WorkflowRunDto,
  activity: StepActivity | null,
  labels: RunHistoryLabels,
): StepFactRow {
  const detail = activity?.detail ?? null;
  const bookkeeping = Object.hasOwn(run.facts, stepId) && isAttemptBookkeeping(run.facts[stepId]);
  const hasResultFact = Object.hasOwn(run.facts, stepId) && !bookkeeping;
  const stillParked = run.status === "waiting" && run.currentStep === stepId;
  // A failure event is authoritative: a caught failure leaves `{error}` in facts, which is not a result.
  if (activity?.outcome === "failed") {
    return { stepId, kind, state: "failed", fact: null, detail };
  }
  // A park wins over the retry counter it left in facts: the step is waiting, it has no result yet.
  if (activity?.outcome === "parked" && stillParked) {
    return { stepId, kind, state: "parked-here", fact: null, detail };
  }
  if (hasResultFact) {
    return { stepId, kind, state: "recorded", fact: run.facts[stepId], detail };
  }
  if (activity?.outcome === "completed") {
    return { stepId, kind, state: "completed-no-fact", fact: null, detail };
  }
  if (activity?.outcome === "parked") {
    // A parked event whose step is no longer the current one has since elapsed/resumed: the step is done, not parked.
    return { stepId, kind, state: "completed-no-fact", fact: null, detail };
  }
  if (run.currentStep === stepId) {
    const state =
      run.status === "waiting"
        ? "parked-here"
        : run.status === "cancelled"
          ? "stopped-here"
          : run.status === "failed"
            ? "failed"
            : "running-here";
    const count = bookkeeping ? retryCount(run.facts[stepId]) : null;
    const retryDetail =
      count !== null && detail === null
        ? fill(labels.retryAttemptTemplate, { attempt: count, delay: "" })
        : detail;
    return { stepId, kind, state, fact: null, detail: retryDetail };
  }
  return { stepId, kind, state: "not-reached", fact: null, detail: null };
}

/** What a step row's state means, in the operator's words. */
export function stepStateLabel(row: StepFactRow, labels: RunHistoryLabels): string {
  switch (row.state) {
    case "recorded":
      return row.detail
        ? fill(labels.stepStateRecordedDetailTemplate, { detail: row.detail })
        : labels.stepStateRecordedLabel;
    case "completed-no-fact":
      return row.detail
        ? fill(labels.stepStateCompletedDetailTemplate, { detail: row.detail })
        : labels.stepStateCompletedLabel;
    case "parked-here":
      return row.detail
        ? fill(labels.stepStateParkedDetailTemplate, { detail: row.detail })
        : labels.stepStateParkedLabel;
    case "running-here":
      return labels.stepStateRunningLabel;
    case "failed":
      return row.detail
        ? fill(labels.stepStateFailedDetailTemplate, { detail: row.detail })
        : labels.stepStateFailedLabel;
    case "stopped-here":
      return labels.stepStateStoppedLabel;
    case "not-reached":
      return labels.stepStateNotReachedLabel;
  }
}
/* -------------------------------------------------------------------------------------------------
 * Why nothing was sent
 * ---------------------------------------------------------------------------------------------- */

export interface SkippedSend {
  stepId: string;
  trigger: string;
  reason: string;
  /** `policy` | `transport` | `configuration` — the shared classifier, when the record carries it. */
  kind: string | null;
  channel: string | null;
  /** The reports withdrawal outcome the skip carried, when the send carried an export. */
  exportExpiry: unknown;
  /** ISO timestamp of the timeline event; null when the answer came from the run facts only. */
  at: string | null;
}

function asObject(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

/**
 * Every skipped send in the run, newest last.
 *
 * The `send_skipped` **event** is authoritative (it carries the trigger and the export withdrawal). Runs recorded
 * before the event existed still kept `{ skipped, reason, kind }` in their facts, so those are included when the event
 * is absent — an operator must never see an empty "why skipped" for a run whose facts say one was skipped.
 */
export function skippedSends(view: WorkflowRunViewDto, labels: RunHistoryLabels): SkippedSend[] {
  const byStep = new Map<string, SkippedSend>();
  for (const event of view.events) {
    if (event.type !== "send_skipped" || !event.stepId) continue;
    const payload = event.payload;
    const reason = text(payload.reason) ?? labels.reasonNotRecordedLabel;
    byStep.set(event.stepId, {
      stepId: event.stepId,
      trigger: text(payload.trigger) ?? event.stepId,
      reason,
      kind: text(payload.kind),
      channel: text(payload.channel),
      exportExpiry: payload.exportExpiry,
      at: event.createdAt,
    });
  }
  for (const [stepId, raw] of Object.entries(view.run.facts)) {
    if (byStep.has(stepId)) continue;
    const fact = asObject(raw);
    if (fact?.skipped !== true) continue;
    byStep.set(stepId, {
      stepId,
      trigger: text(fact.trigger) ?? stepId,
      reason: text(fact.reason) ?? labels.reasonNotRecordedLabel,
      kind: text(fact.kind),
      channel: text(fact.channel),
      exportExpiry: fact.exportExpiry,
      at: null,
    });
  }
  return [...byStep.values()];
}

/**
 * What happened to the export a skipped send was carrying (RFC-REPORTS-001 §8 rule 3).
 *
 * The four outcomes are deliberately distinguishable: withdrew one, withdrew nothing because the run could not name
 * one, the seam is not wired, or the withdrawal failed. Flattening them to "handled" would hide a downloadable file.
 */
export function describeExportExpiry(value: unknown, labels: RunHistoryLabels): string | null {
  const outcome = asObject(value);
  if (!outcome) return null;
  if (typeof outcome.expired === "number")
    return fill(labels.exportWithdrawnTemplate, { count: outcome.expired });
  if (Array.isArray(outcome.undetermined)) {
    return fill(labels.exportUndeterminedTemplate, {
      list: outcome.undetermined.join(", "),
    });
  }
  if (outcome.skipped === "not-configured") {
    return labels.exportNotConfiguredLabel;
  }
  if (typeof outcome.error === "string")
    return fill(labels.exportFailedTemplate, { error: outcome.error });
  return JSON.stringify(outcome);
}

/* -------------------------------------------------------------------------------------------------
 * Parking
 * ---------------------------------------------------------------------------------------------- */

export function formatRelative(target: Date, now: Date, labels: RunHistoryLabels): string {
  const deltaMs = target.getTime() - now.getTime();
  const overdue = deltaMs < 0;
  const totalSeconds = Math.round(Math.abs(deltaMs) / 1000);
  const days = Math.floor(totalSeconds / 86_400);
  const hours = Math.floor((totalSeconds % 86_400) / 3_600);
  const minutes = Math.floor((totalSeconds % 3_600) / 60);
  const seconds = totalSeconds % 60;
  const amount =
    days > 0
      ? fill(labels.relativeDaysHoursTemplate, { days, hours })
      : hours > 0
        ? fill(labels.relativeHoursMinutesTemplate, { hours, minutes })
        : minutes > 0
          ? fill(labels.relativeMinutesSecondsTemplate, { minutes, seconds })
          : fill(labels.relativeSecondsTemplate, { seconds });
  return overdue
    ? fill(labels.relativeOverdueTemplate, { amount })
    : fill(labels.relativeInTemplate, { amount });
}

/** Why the run is parked, or null when it is not (`next_step_at` is the operator's "when will this move"). */
export function parkDescription(
  run: WorkflowRunDto,
  now: Date,
  labels: RunHistoryLabels,
  events: WorkflowRunEventDto[] = [],
): string | null {
  if (run.status !== "waiting") return null;
  const awaited = run.awaitedEvent;
  if (awaited) {
    const until = new Date(awaited.timeoutAt);
    const relative = Number.isNaN(until.getTime())
      ? ""
      : fill(labels.parkedEventTimeoutTemplate, {
          relative: formatRelative(until, now, labels),
        });
    return fill(labels.parkedEventTitleTemplate, { event: awaited.event, timeout: relative });
  }
  const child = parkedSubWorkflow(events);
  if (child) {
    return fill(labels.parkedSubWorkflowTemplate, { runId: child.runId, name: child.name });
  }
  if (!run.nextStepAt) return labels.parkedNoDeadlineLabel;
  const next = new Date(run.nextStepAt);
  if (Number.isNaN(next.getTime())) return labels.parkedUnreadableDeadlineLabel;
  return fill(labels.parkedUntilRelativeTemplate, {
    deadline: run.nextStepAt,
    relative: formatRelative(next, now, labels),
  });
}

/* -------------------------------------------------------------------------------------------------
 * Presentation
 * ---------------------------------------------------------------------------------------------- */

export type StatusTone = "ok" | "warn" | "bad" | "muted";

/** The one tone→class map for workflow status text, shared by the definitions list, editor header and run history. */
export const STATUS_TONE_CLASS: Record<StatusTone, string> = {
  ok: "text-emerald-600",
  warn: "text-amber-600",
  bad: "text-destructive",
  muted: "text-muted-foreground",
};

export function runStatusTone(status: WorkflowRunDto["status"]): StatusTone {
  switch (status) {
    case "done":
      return "ok";
    case "waiting":
      return "warn";
    case "failed":
      return "bad";
    case "cancelled":
      return "muted";
    default:
      return "muted";
  }
}

export function documentStatusTone(status: WorkflowDocumentDto["status"]): StatusTone {
  switch (status) {
    case "published":
      return "ok";
    case "draft":
      return "warn";
    case "archived":
      return "muted";
  }
}

/** The run's timeline, one line per event; the payload is shown for the events whose payload is the answer. */
export function describeRunEvent(event: WorkflowRunEventDto, labels: RunHistoryLabels): string {
  const step = event.stepId ? fill(labels.eventStepSuffixTemplate, { step: event.stepId }) : "";
  switch (event.type) {
    case "send_skipped": {
      const reason = text(event.payload.reason) ?? labels.reasonNotRecordedLabel;
      const kind = text(event.payload.kind);
      return fill(labels.eventSendSkippedTemplate, {
        step,
        reason,
        kind: kind ? fill(labels.kindSuffixTemplate, { kind }) : "",
      });
    }
    case "parked": {
      const next = text(event.payload.nextStepAt);
      const awaitName = asObject(event.payload.await)?.event;
      const child = subWorkflowLink(event.payload);
      return fill(labels.eventParkedTemplate, {
        step,
        until: next ? fill(labels.eventUntilTemplate, { when: next }) : "",
        awaiting:
          typeof awaitName === "string"
            ? fill(labels.eventAwaitingTemplate, { event: awaitName })
            : child
              ? `, ${fill(labels.parkedSubWorkflowTemplate, {
                  runId: child.runId,
                  name: child.name,
                })}`
              : "",
      });
    }
    case "timed_out": {
      const awaitedEvent = text(event.payload.event);
      return fill(labels.eventTimedOutTemplate, {
        step,
        waiting: awaitedEvent
          ? fill(labels.eventTimedOutWaitingTemplate, { event: awaitedEvent })
          : "",
      });
    }
    case "step_failed":
      return fill(labels.eventStepFailedTemplate, {
        step,
        error: text(event.payload.error) ?? labels.errorNotRecordedLabel,
      });
    case "failed":
      return fill(labels.eventFailedTemplate, {
        error: text(event.payload.error) ?? labels.errorNotRecordedLabel,
      });
    case "finished": {
      const reason = text(event.payload.reason);
      return fill(labels.eventFinishedTemplate, {
        reason: reason ? fill(labels.eventFinishedReasonTemplate, { reason }) : "",
      });
    }
    case "event_received": {
      const receivedEvent = text(event.payload.event);
      return fill(labels.eventReceivedTemplate, {
        step,
        event: receivedEvent
          ? fill(labels.eventReceivedNameTemplate, { event: receivedEvent })
          : "",
      });
    }
    case "step_completed": {
      const detail = describeCompletion(event.payload, labels);
      return fill(labels.eventStepCompletedTemplate, {
        step,
        detail: detail ? fill(labels.eventStepCompletedDetailTemplate, { detail }) : "",
      });
    }
    case "budget_exhausted":
      return fill(labels.eventBudgetExhaustedTemplate, {
        step,
        continuation: text(event.payload.continuationAt) ?? labels.eventContinuationFallbackLabel,
      });
    default:
      return `${event.type.replaceAll("_", " ")}${step}`;
  }
}
