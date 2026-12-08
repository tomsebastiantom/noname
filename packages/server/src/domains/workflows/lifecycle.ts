import { PERMISSIONS, type PermissionName } from "@noname/auth";
import type { WorkflowDefinitionRow, WorkflowDefinitionStatus } from "./ports";

/**
 * RFC-WORKFLOW-005 — the definition lifecycle: **draft → published → retired (archived)**.
 *
 * This module is the one place the governance rules are *stated as data*, so a route, a service method, a test and the
 * RFC cannot each hold a slightly different copy:
 *
 * 1. **The states and the transitions between them.** `draft → published`, `published → archived`, `draft →
 *    archived` (a draft withdrawn before it ever ran), and nothing out of `archived`.
 * 2. **Who may perform each transition**, and the kernel capability that gate needs. Authoring is a *draft* action and
 *    an agent may do it; publishing and retiring are human actions; pinning and settling are the engine's, and no actor
 *    may request them.
 * 3. **Which states a run may pin**: only `published`. A retired version keeps serving the runs that already pinned it
 *    and refuses new ones.
 * 4. **Which versions are editable**: none. A persisted version is immutable in every state; an edit is a new row with
 *    the next version number, which is why "edit after publish creates a new draft" needs no special case.
 *
 * The storage column is the one that already existed (`workflow_definitions.status`, `draft | published | archived`):
 * retirement is the `archived` state, not a second table and not a second lifecycle. That is deliberate — see
 * RFC-WORKFLOW-005 §D1 — because a second version table (or a second status vocabulary) is the failure this wave is
 * paying down, not a fix for it.
 */

export type WorkflowTransition = "author" | "publish" | "retire" | "start" | "call" | "settle";

/**
 * Who may ask for a transition.
 *
 * - `human` — a human session. An **agent** session holding the same capability is refused: an agent proposes, a person
 *   is accountable (RFC-WORKFLOW-001 §11, EPIC-WORKFLOW-ENGINE 005 "agent drafts").
 * - `drafter` — a human **or** an agent session. Authoring a draft cannot run anything, so the accountability rule that
 *   gates publishing does not gate it.
 * - `workflow-token` — the scoped credential A3 introduced, where its scope allows the verb. A token is not an actor: it
 *   is a tenant-issued delegation with its own verbs, and it is *narrower* than a session (one workflow, explicit
 *   scopes), which is why "start" lists it beside `human` rather than instead of it.
 * - `engine` — nobody requests it; the runner does it while advancing a run.
 */
export type WorkflowTransitionActor = "human" | "drafter" | "workflow-token" | "engine";

export interface WorkflowTransitionRule {
  /** States the transition may begin in. Empty means it creates the first version. */
  from: readonly WorkflowDefinitionStatus[];
  /** The state it produces. `null` for a transition that changes no definition state (pin/settle). */
  to: WorkflowDefinitionStatus | null;
  /** The kernel capability an *actor* must hold. `null` when only the engine performs it. */
  capability: PermissionName | null;
  actors: readonly WorkflowTransitionActor[];
  summary: string;
}

/**
 * The capability a **writer** session must hold, and the one a **reader** session must hold.
 *
 * One constant each rather than `PERMISSIONS.…` sprinkled through `http/caller.ts`: the lifecycle table references them,
 * the route guard imports them, and `lifecycle.test.ts` asserts every mutation transition uses the writer key and the
 * read capability is the reader key — so a future transition that needs a *different* permission fails a test instead of
 * quietly riding on `machines:define`.
 *
 * The names are the kernel's existing `machines:*` keys on purpose. Renaming them to `workflows:*` is a permission
 * migration (role grants, live sessions, the client's capability map) and belongs with the deletion of
 * `domains/machines` — RFC-WORKFLOW-005 §D5.
 */
export const WORKFLOW_DEFINE_CAPABILITY: PermissionName = PERMISSIONS.MACHINES_DEFINE;
export const WORKFLOW_READ_CAPABILITY: PermissionName = PERMISSIONS.MACHINES_READ;

export const WORKFLOW_TRANSITIONS: Record<WorkflowTransition, WorkflowTransitionRule> = {
  author: {
    from: [],
    to: "draft",
    capability: WORKFLOW_DEFINE_CAPABILITY,
    actors: ["drafter"],
    summary:
      "Create a new version as a draft. Authoring cannot run anything; an agent may do it, a person publishes it.",
  },
  publish: {
    from: ["draft"],
    to: "published",
    capability: WORKFLOW_DEFINE_CAPABILITY,
    actors: ["human"],
    summary:
      "Freeze the draft's document as a published version. The version is immutable from this point on; the draft is not editable afterwards either.",
  },
  retire: {
    from: ["published", "draft"],
    to: "archived",
    capability: WORKFLOW_DEFINE_CAPABILITY,
    actors: ["human"],
    summary:
      "Retire a version: it stops being startable, keeps serving the runs that pinned it, and can never be published again. A draft is retired by withdrawal.",
  },
  start: {
    from: ["published"],
    to: null,
    capability: WORKFLOW_DEFINE_CAPABILITY,
    actors: ["human", "workflow-token"],
    summary:
      "Start a run that pins the newest published, non-retired version. The pin is copied onto the run, so a later publish or retirement cannot change it.",
  },
  call: {
    from: ["published"],
    to: null,
    capability: null,
    actors: ["engine"],
    summary:
      "A `workflow` step pins the callee's newest published, non-retired version onto a child run. Refused for a retired callee.",
  },
  settle: {
    from: ["published", "archived"],
    to: null,
    capability: null,
    actors: ["engine"],
    summary:
      "A run that already pinned a version keeps reading that version whatever its lifecycle state — retirement never strands a parked run.",
  },
};

/**
 * The persisted states a version may be edited in.
 *
 * Empty, and that is the rule rather than an unfinished list: **a persisted version is immutable in every state**. An
 * "edit" is `POST /definitions` again, which creates version `N+1` as a draft; nothing in the store updates a document.
 * Publishing is therefore not the moment immutability begins — it is the moment the version becomes *reachable by a
 * run*, which is what makes the guarantee observable.
 */
export const EDITABLE_DEFINITION_STATUSES: readonly WorkflowDefinitionStatus[] = [];

/** The states a run may pin — derived from the `start` transition so there is one answer. */
export const STARTABLE_DEFINITION_STATUSES: readonly WorkflowDefinitionStatus[] =
  WORKFLOW_TRANSITIONS.start.from;

export function isDefinitionEditable(status: WorkflowDefinitionStatus): boolean {
  return EDITABLE_DEFINITION_STATUSES.includes(status);
}

export function isStartableStatus(status: WorkflowDefinitionStatus): boolean {
  return STARTABLE_DEFINITION_STATUSES.includes(status);
}

/** The states this one may move to directly. Empty means terminal. */
export function nextDefinitionStatuses(
  status: WorkflowDefinitionStatus,
): WorkflowDefinitionStatus[] {
  const next: WorkflowDefinitionStatus[] = [];
  for (const rule of Object.values(WORKFLOW_TRANSITIONS)) {
    if (rule.from.includes(status) && rule.to !== null) next.push(rule.to);
  }
  return next;
}

export function isTerminalDefinitionStatus(status: WorkflowDefinitionStatus): boolean {
  return nextDefinitionStatuses(status).length === 0;
}

export function canTransitionDefinition(
  from: WorkflowDefinitionStatus,
  to: WorkflowDefinitionStatus,
): boolean {
  return nextDefinitionStatuses(from).includes(to);
}

/* -------------------------------------------------------------------------------------------------
 * Codes a lifecycle refusal carries
 * ---------------------------------------------------------------------------------------------- */

/**
 * The refusals a governance surface may answer, as discriminators (CON-04: a caller branches on a code, never on a
 * message). They ride the existing error envelope's free-form `code` field, so nothing in the wire contract changes.
 *
 * The distinction that matters: **`WORKFLOW_RETIRED` is not a 404.** "No workflow of that name" and "that workflow was
 * retired" send an operator to two different places, and answering the second as the first is how a governance feature
 * loses its evidence.
 */
export const WORKFLOW_LIFECYCLE_CODES = {
  /** A version was retired (or withdrawn, which is the same archived state): it refuses new starts and pins. */
  retired: "WORKFLOW_RETIRED",
  /** Publishing is one-way: the transition needs a draft and the version is already published. */
  alreadyPublished: "WORKFLOW_ALREADY_PUBLISHED",
} as const;

/** Why a start (or a `workflow` step) was refused because every published version of the name is retired. */
export function retiredRefusalMessage(name: string, version: number): string {
  return (
    `Workflow "${name}" was retired at version ${version}: new runs are refused. ` +
    "A run that already pinned a version keeps it and still settles."
  );
}

/** Why a `workflow` step cannot pin a retired callee — the caller's version of the same rule. */
export function retiredCalleeMessage(name: string, version: number): string {
  return `"${name}" was retired at version ${version}; a workflow step cannot pin a retired version`;
}

/* -------------------------------------------------------------------------------------------------
 * Which version a start pins
 * ---------------------------------------------------------------------------------------------- */

/**
 * What a `start`/`call` resolves to, from **every** version of one name.
 *
 * The union is the point: a 404 cannot express "it existed and was retired", and collapsing the two is exactly the bug
 * (an operator reads "no such workflow" about a workflow they retired an hour ago). The decision is a pure function of
 * the rows so it is testable without a store, and both entry points — `startRun` and the `workflow` step — call it, so
 * they cannot disagree about what counts as startable.
 */
export type StartTarget =
  | { kind: "startable"; definition: WorkflowDefinitionRow }
  | { kind: "retired"; version: number }
  | { kind: "unpublished" }
  | { kind: "missing" };

/**
 * Resolve `start` from a name's versions.
 *
 * - **startable**: the highest published, non-retired version. Retiring the head therefore falls back to the previous
 *   published version — a deliberate rollback (`published` is still published; retirement removes a version from the
 *   *new-start* set, it does not un-publish history). Kubernetes CRD versions behave this way when one served version is
 *   switched off while an older one is still served.
 * - **retired**: nothing published is startable, but something was retired → a 409 that says so.
 * - **unpublished**: rows exist, none was ever published → the pre-existing 404.
 * - **missing**: no rows → the pre-existing 404.
 */
export function decideStartTarget(versions: readonly WorkflowDefinitionRow[]): StartTarget {
  if (versions.length === 0) return { kind: "missing" };
  let startable: WorkflowDefinitionRow | null = null;
  let retired: WorkflowDefinitionRow | null = null;
  for (const version of versions) {
    if (isStartableStatus(version.status)) {
      // The caller may hand the rows in any order; "newest" is derived, not assumed.
      if (!startable || version.version > startable.version) startable = version;
    } else if (version.status === "archived") {
      if (!retired || version.version > retired.version) retired = version;
    }
  }
  if (startable) return { kind: "startable", definition: startable };
  if (retired) return { kind: "retired", version: retired.version };
  return { kind: "unpublished" };
}
