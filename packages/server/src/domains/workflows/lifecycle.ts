import { PERMISSIONS, type PermissionName } from "@noname/auth";
import { WORKFLOW_DOCUMENT_ERROR_CODES } from "@noname/contracts/workflows";
import type { WorkflowDocument } from "./document";
import type { WorkflowDocumentRow, WorkflowDocumentStatus, WorkflowDocumentVersion } from "./ports";

/**
 * RFC-WORKFLOW-005 — the definition lifecycle: **draft → published → retired (archived)**.
 *
 * This module is the one place the governance rules are *stated as data*, and the functions that apply them are the
 * ones a caller uses, so a route, a service method, a test and the RFC cannot each hold a slightly different copy:
 *
 * 1. **The states and the transitions between them.** `draft → published`, `published → archived`, `draft →
 *    archived` (a draft withdrawn before it ever ran), and nothing out of `archived`.
 * 2. **Who may perform each transition**, and the kernel capability that gate needs — enforced **in the service**, with
 *    `mayPerform` (not only at the HTTP edge, which an in-process caller such as a migration or a seed never crosses).
 * 3. **Which states a run may pin**: only `published`. A retired version keeps serving the runs that already pinned it
 *    and refuses new ones.
 * 4. **Which versions are editable**: none. A persisted version is immutable in every state; an edit is a new row with
 *    the next version number, which is why "edit after publish creates a new draft" needs no special case.
 *
 * The storage column is the one that already existed (`workflow_documents.status`, `draft | published | archived`):
 * retirement is the `archived` state, not a second table and not a second lifecycle. See RFC-WORKFLOW-005 §D1.
 */

export type WorkflowTransition = "author" | "publish" | "retire" | "start" | "call" | "settle";

/**
 * Who may ask for a transition.
 *
 * - `human` — a human session. "Human" here means *not an agent identity*: a **service account** resolves through the
 *   human arm of `guards.ts` and is admitted, which is the kernel's existing grain (the capability is what is checked,
 *   not the principal's kind beyond agentness). Publishing, retiring and starting list `human` only because they are
 *   the accountable acts: an agent may propose, a person decides what every new run executes (RFC-WORKFLOW-001 §11,
 *   EPIC-WORKFLOW-ENGINE 005 "agent drafts").
 * - `agent` — an agent identity holding the separate `workflows:draft` capability. It satisfies only `author` (create /
 *   save a draft); the publish, retire and start rules do not list it. This is RFC-WORKFLOW-005 §D7 as delivered by
 *   L99: the draft-only capability is agent-holdable, and the person publishing remains the review gate.
 * - `workflow-token` — the scoped credential A3 introduced, where its scope allows the verb. A token is not an actor: it
 *   is a tenant-issued delegation with its own verbs, and it is *narrower* than a session (one workflow, explicit
 *   scopes), which is why "start" lists it beside `human` rather than instead of it.
 * - `engine` — **the runner itself, and only the runner.** No credential resolves to this kind: the HTTP edge derives
 *   `human`/`agent` from the authenticated principal (`http/caller.ts`) and a token resolves to `workflow-token`, so the
 *   only way to present it is an in-process caller that constructs it deliberately. RFC-WORKFLOW-005 §D5 originally said
 *   "nobody requests it"; RFC-WORKFLOW-006 §7 step 5's cutover needs the commerce transition path to start a run, so the
 *   engine is now a **declared start actor** (see `WORKFLOW_TRANSITIONS.start`) with a deliberately narrow grant: it may
 *   *start* (and settle/call, as it always did), it may never author, publish or retire.
 */
export type WorkflowTransitionActor = "human" | "agent" | "workflow-token" | "engine";

export interface WorkflowTransitionRule {
  /** States the transition may begin in. Empty means it creates the first version. */
  from: readonly WorkflowDocumentStatus[];
  /** The state it produces. `null` for a transition that changes no definition state (pin/settle). */
  to: WorkflowDocumentStatus | null;
  /** The kernel capability an *actor* must hold. `null` when only the engine performs it. */
  capability: PermissionName | null;
  actors: readonly WorkflowTransitionActor[];
  summary: string;
}

/**
 * The capabilities the session modes must hold.
 *
 * `WORKFLOW_DRAFT_CAPABILITY` is the **draft-only** key an agent (and a human drafter) may hold; `WORKFLOW_DEFINE_CAPABILITY`
 * is the human accountable key for publish/retire/start and the legacy runtime-definition routes. One constant each
 * rather than `PERMISSIONS.…` sprinkled through `http/caller.ts`: the lifecycle table references them, the route guard
 * imports them, and `lifecycle.test.ts` asserts which transitions use which key — so a future transition cannot quietly
 * ride on `runtime:define` (or widen it into the draft key).
 *
 * Only the draft key is new (`workflows:draft`, D-019). Publishing, retiring and starting keep `runtime:define`, and the
 * legacy runtime definition routes keep it too; moving those to `workflows:*` is still the RFC-006 migration.
 */
export const WORKFLOW_DRAFT_CAPABILITY: PermissionName = PERMISSIONS.WORKFLOWS_DRAFT;
export const WORKFLOW_DEFINE_CAPABILITY: PermissionName = PERMISSIONS.RUNTIME_DEFINE;
export const WORKFLOW_READ_CAPABILITY: PermissionName = PERMISSIONS.RUNTIME_READ;

export const WORKFLOW_TRANSITIONS: Record<WorkflowTransition, WorkflowTransitionRule> = {
  author: {
    from: [],
    to: "draft",
    capability: WORKFLOW_DRAFT_CAPABILITY,
    // The draft-only arm of §D7 (L99): a human or an agent holding `workflows:draft` may create/save a draft. The
    // capability is separate from `runtime:define` so granting it to an agent cannot reach publish/retire/start.
    actors: ["human", "agent"],
    summary:
      "Create or save a workflow draft. Runs nothing; a person holding `runtime:define` publishes it.",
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
    actors: ["human", "workflow-token", "engine"],
    summary:
      "Start a run that pins the newest published, non-retired version. The pin is copied onto the run, so a later publish or retirement cannot change it. The `engine` actor is the in-process cutover seam and may only start a *named* definition id, never resolve one by name.",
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
    // Every state: settling is not a lifecycle decision at all. A run can only *have* pinned a published version, so
    // the draft arm is unreachable today — it is listed so the rule reads unconditionally ("a run keeps its version"),
    // which is what the RFC states. Retirement must never be able to strand a run.
    from: ["draft", "published", "archived"],
    to: null,
    capability: null,
    actors: ["engine"],
    summary:
      "A run that already pinned a version keeps reading that version whatever its lifecycle state — retirement never strands a parked run.",
  },
};

/**
 * An actor, as the service sees one.
 *
 * A descriptor rather than a bare id because the transition rules are about **who** is acting, and a string cannot say.
 * The service checks `mayPerform` itself, so an in-process caller (a seed, the RFC-006 translator, an agent tool) is
 * held to the same rule as the HTTP edge — the edge is the first gate, not the only one.
 */
export type WorkflowActorKind = "human" | "agent" | "workflow-token" | "engine";

export interface WorkflowActor {
  kind: WorkflowActorKind;
  id: string;
  /**
   * The person an **agent** identity is acting for (the verified `onBehalfOf` claim). It is attribution only — the
   * service still checks `mayPerform` on the agent kind, and publish/retire/start refuse that kind outright — so an
   * agent-authored draft can name both the agent (`id`) and the person it acted for.
   */
  onBehalfOf?: string;
}

/**
 * Which concrete actor kinds satisfy each declared actor rule.
 *
 * `engine` admits exactly one kind: `engine`. `human` admits a person (and a service account through the kernel's human
 * arm), and `agent` admits only an agent identity. `author` lists both human and agent; publish/retire/start list
 * `human` only. `workflow-token` is the scoped credential's own kind.
 *
 * **What the engine kind buys, and what it does not.** It satisfies `start` (RFC-WORKFLOW-006 §7 step 5's cutover seam),
 * and it also satisfies the two rules nobody else could ever satisfy — `call` and `settle`, both of which only the
 * runner performs while advancing a run. It does **not** satisfy `author`, `publish` or `retire`: publish and retire
 * list `human` only, and author lists `human`/`agent`, so the engine's grant cannot reach a lifecycle decision. That
 * asymmetry is the whole governance argument: the engine may *begin* work on a version an operator already published,
 * and may never create, publish or retire one.
 */
const ACTOR_KINDS_BY_RULE: Record<WorkflowTransitionActor, readonly WorkflowActorKind[]> = {
  human: ["human"],
  agent: ["agent"],
  "workflow-token": ["workflow-token"],
  engine: ["engine"],
};

/** May this actor request this transition? The service calls this for author/publish/retire/start/… */
export function mayPerform(transition: WorkflowTransition, actor: WorkflowActor): boolean {
  const rule = WORKFLOW_TRANSITIONS[transition];
  return rule.actors.some((required) => ACTOR_KINDS_BY_RULE[required].includes(actor.kind));
}

/**
 * The persisted states a version may be edited in.
 *
 * Empty, and that is the rule rather than an unfinished list: **a persisted version is immutable in every state**. An
 * "edit" is `POST /definitions` again, which creates version `N+1` as a draft; nothing in the store updates a document.
 * Publishing is therefore not the moment immutability begins — it is the moment the version becomes *reachable by a
 * run*, which is what makes the guarantee observable.
 */
export const EDITABLE_DOCUMENT_STATUSES: readonly WorkflowDocumentStatus[] = [];

/** The states a run may pin — derived from the `start` transition so there is one answer. */
export const STARTABLE_DOCUMENT_STATUSES: readonly WorkflowDocumentStatus[] =
  WORKFLOW_TRANSITIONS.start.from;

/**
 * The states a CAS may move to `published` / to `archived`, **derived from the transition table**.
 *
 * The store adapters build their `update … where status in (…)` from these, so the write predicate is not a second
 * statement of the rule (the duplicate that let a "retirable" status drift from the table). `lifecycle.test.ts` pins the
 * derivation and the memory adapter's behaviour; `store-lifecycle.integration.test.ts` pins the SQL one.
 */
export const PUBLISHABLE_DOCUMENT_STATUSES: readonly WorkflowDocumentStatus[] =
  WORKFLOW_TRANSITIONS.publish.from;
export const RETIRABLE_DOCUMENT_STATUSES: readonly WorkflowDocumentStatus[] =
  WORKFLOW_TRANSITIONS.retire.from;

export function isDocumentEditable(status: WorkflowDocumentStatus): boolean {
  return EDITABLE_DOCUMENT_STATUSES.includes(status);
}

export function isStartableStatus(status: WorkflowDocumentStatus): boolean {
  return STARTABLE_DOCUMENT_STATUSES.includes(status);
}

export function isPublishableStatus(status: WorkflowDocumentStatus): boolean {
  return PUBLISHABLE_DOCUMENT_STATUSES.includes(status);
}

export function isRetirableStatus(status: WorkflowDocumentStatus): boolean {
  return RETIRABLE_DOCUMENT_STATUSES.includes(status);
}

/** The states this one may move to directly. Empty means terminal. */
export function nextDocumentStatuses(status: WorkflowDocumentStatus): WorkflowDocumentStatus[] {
  const next: WorkflowDocumentStatus[] = [];
  for (const rule of Object.values(WORKFLOW_TRANSITIONS)) {
    if (rule.from.includes(status) && rule.to !== null) next.push(rule.to);
  }
  return next;
}

export function isTerminalDocumentStatus(status: WorkflowDocumentStatus): boolean {
  return nextDocumentStatuses(status).length === 0;
}

export function canTransitionDefinition(
  from: WorkflowDocumentStatus,
  to: WorkflowDocumentStatus,
): boolean {
  return nextDocumentStatuses(from).includes(to);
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
  // The wire codes are the **contract's** (`@noname/contracts/workflows`), so a browser or the SDK cannot hold a literal
  // this domain later renames. The domain applies them; it does not own their spelling.
  ...WORKFLOW_DOCUMENT_ERROR_CODES,
  /** The actor may not perform this transition (the service's own gate, RFC-WORKFLOW-005 §D5). Generic envelope code. */
  forbidden: "FORBIDDEN",
} as const;

/** Why a start (or a `workflow` step) was refused because every published version of the name is gone. */
export function retiredRefusalMessage(name: string, version: number, withdrawn = false): string {
  const why = withdrawn
    ? `Workflow "${name}" version ${version} was withdrawn before it was ever published`
    : `Workflow "${name}" was retired at version ${version}`;
  return (
    `${why}: no version can be started, so new runs are refused. ` +
    "A run that already pinned a version keeps it and still settles."
  );
}

/** Why a `workflow` step cannot pin a retired callee — the caller's version of the same rule. */
export function retiredCalleeMessage(name: string, version: number, withdrawn = false): string {
  const state = withdrawn ? "withdrawn" : "retired";
  return `"${name}" was ${state} at version ${version}; a workflow step cannot pin a ${state} version`;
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
  | {
      kind: "startable";
      /** The resolved version **without its document** — the caller fetches the document by id when it needs it. */
      definition: WorkflowDocumentVersion;
      /**
       * Set when a **higher** version is retired: this start resolves an older version than the newest published one, so
       * the run starts on a version its operator did not necessarily expect. The runner records it on the first-tick
       * event (`fallbackFrom`), because an invisible rollback is a governance lie (RFC-WORKFLOW-005 §D3).
       */
      fallbackFrom?: number;
    }
  | { kind: "retired"; version: number; withdrawn: boolean }
  | { kind: "unpublished" }
  | { kind: "missing" };

/**
 * Resolve `start` from a name's versions.
 *
 * - **startable**: the highest published, non-retired version. Retiring the head therefore falls back to the previous
 *   published version — a deliberate rollback (`published` is still published; retirement removes a version from the
 *   *new-start* set, it does not un-publish history). Kubernetes CRD versions behave this way when one served version is
 *   switched off while an older one is still served.
 * - **retired**: nothing published is startable, but something was retired → a 409 that says so; `withdrawn` when the
 *   archived version was never published (a withdrawn draft is not "retired at v3", it never ran).
 * - **unpublished**: rows exist, none was ever published → the pre-existing 404.
 * - **missing**: no rows → the pre-existing 404.
 */
export function decideStartTarget(versions: readonly WorkflowDocumentVersion[]): StartTarget {
  if (versions.length === 0) return { kind: "missing" };
  let startable: WorkflowDocumentVersion | null = null;
  /** The newest archived version that was **published and then retired** — a version a run could have executed. */
  let retiredPublished: WorkflowDocumentVersion | null = null;
  /** The newest archived version of any kind: where the archive ends, and the reason a name has nothing startable. */
  let archived: WorkflowDocumentVersion | null = null;
  for (const version of versions) {
    if (isStartableStatus(version.status)) {
      // The caller may hand the rows in any order; "newest" is derived, not assumed.
      if (!startable || version.version > startable.version) startable = version;
    } else if (version.status === "archived") {
      if (!archived || version.version > archived.version) archived = version;
      // A **withdrawn draft** is archived too, but no run ever executed it, so it cannot be a fallback source.
      if (version.publishedAt !== null) {
        if (!retiredPublished || version.version > retiredPublished.version) {
          retiredPublished = version;
        }
      }
    }
  }
  if (startable) {
    // Only a version that was published can be the version a start "fell back from": reporting a fallback from a
    // withdrawn draft would invent a rollback that never happened.
    return retiredPublished && retiredPublished.version > startable.version
      ? { kind: "startable", definition: startable, fallbackFrom: retiredPublished.version }
      : { kind: "startable", definition: startable };
  }
  if (archived) {
    // The reason the name is unstartable: a version that actually ran (published, then retired) beats a withdrawn draft,
    // which is only where the archive *ends* — e.g. v1 published then retired, v2 a discarded draft.
    const reason = retiredPublished ?? archived;
    return { kind: "retired", version: reason.version, withdrawn: reason.publishedAt === null };
  }
  return { kind: "unpublished" };
}

/* -------------------------------------------------------------------------------------------------
 * Retirement's blast radius: who calls this workflow?
 * ---------------------------------------------------------------------------------------------- */

/** The published workflows that call `callee` by name — the set a retirement silently re-resolves. */
export interface PublishedCallers {
  /** Distinct workflow *names* with a published version whose document calls `callee`. */
  published: number;
  names: string[];
}

/**
 * Count the published callers of a workflow, from the tenant's definitions.
 *
 * Why it is a return value and not a refusal: retirement is legitimate even with callers — it is how a bad callee is
 * stopped — but the operator must see the blast radius **before** the run that discovers it. One name counts once, and
 * only if the version a run would *execute* (its newest startable one, per `decideStartTarget`) calls the callee — a
 * dropped call in a newer published version is not a blast radius. The count is computed over
 * `store.listDocuments(orgId)`; it is O(definitions) on a rare operator action and needs no new index or column.
 *
 * A retired callee does not fail its callers at retire time: their next `workflow` step either pins an **older** callee
 * version (the D3 fallback, recorded as `fallbackFrom` on that child run) or fails the step if none is startable. That is
 * why this is a number in the response and an entry on the caller's own timeline, not a veto.
 */
export function publishedCallersOf(
  definitions: readonly WorkflowDocumentRow[],
  calleeWorkflowId: string,
): PublishedCallers {
  // Grouped by name because a caller runs its **newest startable** version, not "any published version": counting a
  // name because an older published version called the callee would over-report (v1 called it, v2 dropped the call —
  // the runs execute v2). The winner is resolved by the same function a start uses, so the answer cannot disagree.
  const byWorkflow = new Map<string, WorkflowDocumentRow[]>();
  for (const definition of definitions) {
    // A workflow that calls itself is refused by the grammar, so self-edges are not a blast radius.
    if (definition.workflowId === calleeWorkflowId) continue;
    const rows = byWorkflow.get(definition.workflowId);
    if (rows) rows.push(definition);
    else byWorkflow.set(definition.workflowId, [definition]);
  }
  const callerIds = new Set<string>();
  for (const [workflowId, rows] of byWorkflow) {
    const target = decideStartTarget(rows);
    if (target.kind !== "startable") continue;
    const winner = rows.find((row) => row.id === target.definition.id);
    if (winner && documentCalls(winner.document, calleeWorkflowId)) callerIds.add(workflowId);
  }
  const winnerNames = [...callerIds]
    .map((workflowId) => {
      const rows = byWorkflow.get(workflowId) ?? [];
      const target = decideStartTarget(rows);
      return target.kind === "startable" ? target.definition.name : workflowId;
    })
    .sort();
  return { published: callerIds.size, names: winnerNames };
}

/**
 * Does this document contain a `workflow` step naming `callee`?
 *
 * Top-level steps only, and that is the grammar rather than a shortcut: a `foreach` body runs the **nestable tier**
 * (`send`, `resolve`, `transform`, `wait` — `FOREACH_STEP_VARIANTS` in `document.ts`), which has no `workflow` kind, so a
 * call cannot be nested today. The day the tier gains one, this scan must grow with it — which is why the tier is the
 * thing to change, not this function's reach.
 */
function documentCalls(document: WorkflowDocument, calleeWorkflowId: string): boolean {
  return document.steps.some(
    (step) => step.kind === "workflow" && step.params.workflowId === calleeWorkflowId,
  );
}
