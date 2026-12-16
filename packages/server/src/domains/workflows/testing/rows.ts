import type { PermissionName } from "@noname/auth";
import type {
  WorkflowDocumentRow,
  WorkflowRunEventRow,
  WorkflowRunRow,
  WorkflowRunSummary,
  WorkflowView,
} from "../ports";

/**
 * Row fixtures for the workflow HTTP tests (A3).
 *
 * The route layer now parses every response against the contract, so a stub like `{ id: "run-1" }` is no longer a
 * run: it is a contract violation, which is exactly what the parse is for. These builders give a **complete** row —
 * including the fields the API must *not* publish (`leaseToken`, `leaseExpiresAt`, `actorPermissions`) and the
 * reserved facts the projection must strip (`__foreachCursor`, `__subWorkflow`) — so the tests that assert those
 * never reach the wire are asserting against a row that really has them.
 *
 * Same shape as `domains/auth/testing/test-tokens.ts`: a test-only module under the domain, not a second product
 * path.
 */

export function definitionRow(overrides: Partial<WorkflowDocumentRow> = {}): WorkflowDocumentRow {
  return {
    id: "def-1",
    orgId: "org-1",
    workflowId: "wf-1",
    name: "order-thanks",
    version: 1,
    status: "published",
    document: {
      name: "order-thanks",
      trigger: { event: "order.paid" },
      steps: [
        { id: "wait", kind: "wait", params: { days: 2 } },
        { id: "ask", kind: "send", params: { trigger: "review.request", channel: "email" } },
      ],
    },
    createdBy: "user-1",
    createdAt: new Date("2026-12-05T10:00:00.000Z"),
    publishedAt: new Date("2026-12-05T10:01:00.000Z"),
    source: null,
    ...overrides,
  };
}

/** A workflow item view: its versions (newest first) and the identity a request addresses. */
export function workflowView(
  overrides: {
    workflow?: Partial<Omit<WorkflowView, "versions">>;
    versions?: WorkflowDocumentRow[];
  } = {},
): WorkflowView {
  const versions = overrides.versions ?? [definitionRow()];
  return {
    id: "wf-1",
    orgId: "org-1",
    name: "order-thanks",
    createdBy: "user-1",
    createdAt: new Date("2026-12-05T10:00:00.000Z"),
    updatedAt: new Date("2026-12-05T10:01:00.000Z"),
    source: null,
    seedKey: null,
    ...overrides.workflow,
    versions,
  };
}

/** A workflow view as the service returns it: the identity, its display label and every version newest first. */
export function runRow(overrides: Partial<WorkflowRunRow> = {}): WorkflowRunRow {
  return {
    id: "run-1",
    orgId: "org-1",
    workflowId: "wf-1",
    definitionId: "def-1",
    name: "order-thanks",
    version: 1,
    driver: "durable",
    status: "waiting",
    currentStep: "wait",
    facts: { wait: { parked: true } },
    input: { to: "sam@example.com" },
    nextStepAt: new Date("2026-12-07T10:00:00.000Z"),
    awaitedEvent: null,
    attempt: 1,
    stepCount: 1,
    actorPermissions: ["runtime:define"] as readonly PermissionName[],
    parentRunId: null,
    parentStepId: null,
    // Server-only bookkeeping: present on the row so a test can prove it never reaches the wire.
    leaseToken: "lease-secret",
    leaseExpiresAt: new Date("2026-12-05T10:02:00.000Z"),
    startedAt: new Date("2026-12-05T10:00:00.000Z"),
    finishedAt: null,
    error: null,
    ...overrides,
  };
}

export function summaryRow(overrides: Partial<WorkflowRunSummary> = {}): WorkflowRunSummary {
  const run = runRow();
  return {
    id: run.id,
    orgId: run.orgId,
    workflowId: run.workflowId,
    definitionId: run.definitionId,
    name: run.name,
    version: run.version,
    driver: run.driver,
    status: run.status,
    currentStep: run.currentStep,
    nextStepAt: run.nextStepAt,
    attempt: run.attempt,
    stepCount: run.stepCount,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
    error: run.error,
    ...overrides,
  };
}

/** A raw version row for a workflow that already exists (store-level tests only). */
export function documentRowInput(
  workflowId: string,
  document: WorkflowDocumentRow["document"],
  overrides: Partial<import("../ports").CreateDocumentInput> = {},
): import("../ports").CreateDocumentInput {
  return {
    orgId: "org-1",
    workflowId,
    name: document.name,
    version: 1,
    document,
    createdBy: "user-1",
    ...overrides,
  };
}

export function eventRow(overrides: Partial<WorkflowRunEventRow> = {}): WorkflowRunEventRow {
  return {
    id: "evt-1",
    runId: "run-1",
    seq: 1,
    stepId: "wait",
    type: "parked",
    payload: { until: "2026-12-07T10:00:00.000Z" },
    createdAt: new Date("2026-12-05T10:00:01.000Z"),
    ...overrides,
  };
}

/** A run view as the service returns it, with the runner's reserved facts still in place. */
export function runView(
  overrides: {
    run?: Partial<WorkflowRunRow>;
    events?: WorkflowRunEventRow[];
    /** Whether the timeline continues past `events` (the run read pages its timeline now). */
    hasMoreEvents?: boolean;
  } = {},
) {
  return {
    run: runRow(overrides.run),
    events: overrides.events ?? [eventRow()],
    hasMoreEvents: overrides.hasMoreEvents ?? false,
  };
}

/** The reserved keys the runner keeps in `facts`, in the row fixture and in the contract's refusal list. */
export const RESERVED_FACTS = {
  cursor: "__foreachCursor",
  subWorkflow: "__subWorkflow",
} as const;
