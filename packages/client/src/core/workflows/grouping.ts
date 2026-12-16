import type { WorkflowDocumentDto, WorkflowDto } from "@noname/contracts/workflows";

/**
 * Workflow identity, as the admin panel reads it (identity Option A + S1 one working draft).
 *
 * A **workflow** is one item with an immutable id, a display label that may repeat, and its versions newest first. A
 * version row is either the single editable `draft` or a frozen `published` version (or an `archived` one that was
 * retired). The list shows one row per workflow, never one row per version; the generated (state-machine) workflows
 * are grouped by their state machine, with one workflow per event (the same workflow id across machine versions).
 */

export type WorkflowLifecycle = "live" | "live-with-draft" | "draft" | "retired";

export interface WorkflowStatusSummary {
  lifecycle: WorkflowLifecycle;
  /** Newest published (live) version, if any. */
  liveVersion: number | null;
  /** The single working draft version, if any. */
  draftVersion: number | null;
  /** Newest version row's status, for sorting. */
  latestVersion: number;
}

export function newestVersion(workflow: Pick<WorkflowDto, "versions">): WorkflowDocumentDto | null {
  return [...workflow.versions].sort((left, right) => right.version - left.version)[0] ?? null;
}

export function draftOf(workflow: Pick<WorkflowDto, "versions">): WorkflowDocumentDto | null {
  return workflow.versions.find((version) => version.status === "draft") ?? null;
}

export function liveOf(workflow: Pick<WorkflowDto, "versions">): WorkflowDocumentDto | null {
  return (
    workflow.versions
      .filter((version) => version.status === "published")
      .sort((left, right) => right.version - left.version)[0] ?? null
  );
}

export function workflowStatus(workflow: Pick<WorkflowDto, "versions">): WorkflowStatusSummary {
  const live = liveOf(workflow);
  const draft = draftOf(workflow);
  const latest = newestVersion(workflow);
  const lifecycle: WorkflowLifecycle =
    live && draft ? "live-with-draft" : live ? "live" : draft ? "draft" : "retired";
  return {
    lifecycle,
    liveVersion: live?.version ?? null,
    draftVersion: draft?.version ?? null,
    latestVersion: latest?.version ?? 0,
  };
}

/** Manual (hand-authored) workflows: everything the operator owns and may edit. */
export function manualWorkflows(workflows: readonly WorkflowDto[]): WorkflowDto[] {
  return workflows.filter((workflow) => workflow.source === null);
}

export interface GeneratedEvent {
  workflow: WorkflowDto;
  event: string;
  /** The newest state-machine version this event's workflow was generated from, if any. */
  stateMachineVersion: number | null;
}

export interface GeneratedGroup {
  stateMachine: string;
  /** The highest state-machine version across its events (the header's "cart · v1 · 13 events"). */
  stateMachineVersion: number;
  events: GeneratedEvent[];
}

/**
 * Group the generated workflows by state machine. One workflow per event, the same workflow id across machine
 * versions: the state-machine version is provenance on the newest version row, never a second workflow.
 */
export function groupGeneratedWorkflows(workflows: readonly WorkflowDto[]): GeneratedGroup[] {
  const groups = new Map<string, GeneratedGroup>();
  for (const workflow of workflows) {
    if (workflow.source === null) continue;
    const { stateMachine, event } = workflow.source;
    let group = groups.get(stateMachine);
    if (!group) {
      group = { stateMachine, stateMachineVersion: 0, events: [] };
      groups.set(stateMachine, group);
    }
    const newest = newestVersion(workflow);
    const version = newest?.source?.stateMachineVersion ?? null;
    group.events.push({ workflow, event, stateMachineVersion: version });
    if (version !== null && version > group.stateMachineVersion)
      group.stateMachineVersion = version;
  }
  for (const group of groups.values()) {
    group.events.sort((left, right) => left.event.localeCompare(right.event));
  }
  return [...groups.values()].sort((left, right) =>
    left.stateMachine.localeCompare(right.stateMachine),
  );
}

/** A name for a copy of a workflow. Duplicates are legal — the suffix is only a readable default for the operator. */
export function forkName(name: string): string {
  return `${name} copy`;
}

/** A workflow's timestamp for display; an unparseable value falls back to the raw text rather than "Invalid Date". */
export function workflowTime(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString();
}

/**
 * Copy a document body into a new workflow under a new display label. Copying **creates a new workflow id**; it
 * never adds a version to the original (identity Option A).
 */
export function forkDocument(
  document: Record<string, unknown>,
  name: string,
): Record<string, unknown> {
  return { ...document, name };
}

/** Versions newest first, with which one is the live one and which is the working draft. */
export function versionsNewestFirst(
  versions: readonly WorkflowDocumentDto[],
): WorkflowDocumentDto[] {
  return [...versions].sort((left, right) => right.version - left.version);
}
