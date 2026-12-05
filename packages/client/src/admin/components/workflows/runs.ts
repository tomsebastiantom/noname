import type {
  WorkflowDefinitionDto,
  WorkflowRunDto,
  WorkflowRunEventDto,
  WorkflowRunViewDto,
} from "@noname/contracts/workflows";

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
  /** `recorded` — the run holds a fact under the step id. */
  state: "recorded" | "completed-no-fact" | "parked-here" | "running-here" | "not-reached";
  fact: unknown;
}

/** The definition a run was started from, by the id the run pins (version is the fallback). */
export function definitionForRun(
  definitions: WorkflowDefinitionDto[],
  run: WorkflowRunDto,
): WorkflowDefinitionDto | null {
  return (
    definitions.find((definition) => definition.id === run.definitionId) ??
    definitions.find(
      (definition) => definition.name === run.name && definition.version === run.version,
    ) ??
    null
  );
}

function stepsOfDefinition(definition: WorkflowDefinitionDto | null): Array<{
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
 * One row per step of the pinned definition.
 *
 * A run whose definition is no longer in the list still shows every fact it recorded — the facts are the record, and
 * hiding them because a definition row is missing would hide the answer.
 */
export function stepFactRows(
  definition: WorkflowDefinitionDto | null,
  run: WorkflowRunDto,
  events: WorkflowRunEventDto[] = [],
): StepFactRow[] {
  const completed = new Set(
    events
      .filter((event) => event.type === "step_completed" && event.stepId)
      .map((event) => event.stepId as string),
  );
  const declared = stepsOfDefinition(definition);
  const rows: StepFactRow[] = [];
  const seen = new Set<string>();

  for (const step of declared) {
    seen.add(step.id);
    rows.push(rowFor(step.id, step.kind, run, completed));
  }

  for (const [stepId, fact] of Object.entries(run.facts)) {
    if (seen.has(stepId)) continue;
    rows.push({
      stepId,
      kind:
        typeof fact === "object" &&
        fact !== null &&
        typeof (fact as { kind?: unknown }).kind === "string"
          ? String((fact as { kind: string }).kind)
          : "unknown",
      state: "recorded",
      fact,
    });
  }
  return rows;
}

function rowFor(
  stepId: string,
  kind: string,
  run: WorkflowRunDto,
  completed: Set<string>,
): StepFactRow {
  if (Object.hasOwn(run.facts, stepId)) {
    return { stepId, kind, state: "recorded", fact: run.facts[stepId] };
  }
  if (completed.has(stepId)) return { stepId, kind, state: "completed-no-fact", fact: null };
  if (run.currentStep === stepId) {
    return {
      stepId,
      kind,
      state: run.status === "waiting" ? "parked-here" : "running-here",
      fact: null,
    };
  }
  return { stepId, kind, state: "not-reached", fact: null };
}

/** What a step row's state means, in the operator's words. */
export function stepStateLabel(row: StepFactRow): string {
  switch (row.state) {
    case "recorded":
      return "fact recorded";
    case "completed-no-fact":
      return "completed — this step records no fact";
    case "parked-here":
      return "parked here";
    case "running-here":
      return "running here";
    case "not-reached":
      return "not reached";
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
export function skippedSends(view: WorkflowRunViewDto): SkippedSend[] {
  const byStep = new Map<string, SkippedSend>();
  for (const event of view.events) {
    if (event.type !== "send_skipped" || !event.stepId) continue;
    const payload = event.payload;
    const reason = text(payload.reason) ?? "reason not recorded";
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
      reason: text(fact.reason) ?? "reason not recorded",
      kind: text(fact.kind),
      channel: text(fact.channel),
      exportExpiry: fact.exportExpiry,
      at: null,
    });
  }
  return [...byStep.values()];
}

/** A one-line answer to "why skipped", for the row that shows a run in the list. */
export function whySkippedSummary(view: WorkflowRunViewDto): string {
  const skipped = skippedSends(view);
  if (skipped.length === 0) return "nothing skipped";
  return skipped
    .map(
      (entry) =>
        `${entry.stepId}: ${entry.reason}${entry.kind ? ` (${entry.kind})` : ""}${
          entry.channel ? ` on ${entry.channel}` : ""
        }`,
    )
    .join("; ");
}

/**
 * What happened to the export a skipped send was carrying (RFC-REPORTS-001 §8 rule 3).
 *
 * The four outcomes are deliberately distinguishable: withdrew one, withdrew nothing because the run could not name
 * one, the seam is not wired, or the withdrawal failed. Flattening them to "handled" would hide a downloadable file.
 */
export function describeExportExpiry(value: unknown): string | null {
  const outcome = asObject(value);
  if (!outcome) return null;
  if (typeof outcome.expired === "number") return `export withdrawn (${outcome.expired})`;
  if (Array.isArray(outcome.undetermined)) {
    return `nothing withdrawn — the run could not name a single export (${outcome.undetermined.join(", ")})`;
  }
  if (outcome.skipped === "not-configured") {
    return "nothing withdrawn — the reports withdrawal seam is not configured on this deployment";
  }
  if (typeof outcome.error === "string") return `withdrawal failed: ${outcome.error}`;
  return JSON.stringify(outcome);
}

/* -------------------------------------------------------------------------------------------------
 * Parking
 * ---------------------------------------------------------------------------------------------- */

export function formatRelative(target: Date, now: Date): string {
  const deltaMs = target.getTime() - now.getTime();
  const overdue = deltaMs < 0;
  const totalSeconds = Math.round(Math.abs(deltaMs) / 1000);
  const days = Math.floor(totalSeconds / 86_400);
  const hours = Math.floor((totalSeconds % 86_400) / 3_600);
  const minutes = Math.floor((totalSeconds % 3_600) / 60);
  const seconds = totalSeconds % 60;
  const amount =
    days > 0
      ? `${days}d ${hours}h`
      : hours > 0
        ? `${hours}h ${minutes}m`
        : minutes > 0
          ? `${minutes}m ${seconds}s`
          : `${seconds}s`;
  return overdue ? `overdue by ${amount}` : `in ${amount}`;
}

/** Why the run is parked, or null when it is not (`next_step_at` is the operator's "when will this move"). */
export function parkDescription(run: WorkflowRunDto, now: Date): string | null {
  if (run.status !== "waiting") return null;
  const awaited = run.awaitedEvent;
  if (awaited) {
    const until = new Date(awaited.timeoutAt);
    const relative = Number.isNaN(until.getTime())
      ? ""
      : ` — timeout ${formatRelative(until, now)}`;
    return `Waiting for event "${awaited.event}"${relative}`;
  }
  if (!run.nextStepAt) return "Waiting, with no deadline recorded";
  const next = new Date(run.nextStepAt);
  if (Number.isNaN(next.getTime())) return "Waiting, with an unreadable deadline";
  return `Parked until ${run.nextStepAt} (${formatRelative(next, now)})`;
}

/* -------------------------------------------------------------------------------------------------
 * Presentation
 * ---------------------------------------------------------------------------------------------- */

export type StatusTone = "ok" | "warn" | "bad" | "muted";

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

export function definitionStatusTone(status: WorkflowDefinitionDto["status"]): StatusTone {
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
export function describeRunEvent(event: WorkflowRunEventDto): string {
  const step = event.stepId ? ` (step ${event.stepId})` : "";
  switch (event.type) {
    case "send_skipped": {
      const reason = text(event.payload.reason) ?? "reason not recorded";
      const kind = text(event.payload.kind);
      return `send skipped${step}: ${reason}${kind ? ` [${kind}]` : ""}`;
    }
    case "parked": {
      const next = text(event.payload.nextStepAt);
      const awaitName = asObject(event.payload.await)?.event;
      return `parked${step}${next ? ` until ${next}` : ""}${
        typeof awaitName === "string" ? `, awaiting "${awaitName}"` : ""
      }`;
    }
    case "timed_out":
      return `timed out${step}${text(event.payload.event) ? ` waiting for "${text(event.payload.event)}"` : ""}`;
    case "step_failed":
      return `step failed${step}: ${text(event.payload.error) ?? "error not recorded"}`;
    case "failed":
      return `run failed: ${text(event.payload.error) ?? "error not recorded"}`;
    case "finished":
      return `finished${text(event.payload.reason) ? ` (${text(event.payload.reason)})` : ""}`;
    case "event_received":
      return `event received${step}${text(event.payload.event) ? `: "${text(event.payload.event)}"` : ""}`;
    case "budget_exhausted":
      return `tick budget exhausted${step}; continuing at ${text(event.payload.continuationAt) ?? "the next sweep"}`;
    default:
      return `${event.type.replaceAll("_", " ")}${step}`;
  }
}
