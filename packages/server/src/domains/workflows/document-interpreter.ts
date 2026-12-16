import type {
  ComputedStart,
  ComputedTransition,
  StartInput,
  TransitionComputer,
  TransitionInput,
} from "../runtime/transition-port";
import { COMPILED_REASON_PREFIX, COMPILED_REJECTED_STEP } from "./compile";
import type { WorkflowRunEventRow, WorkflowRunStore } from "./ports";
import { advance } from "./runner";
import { ENGINE_ACTOR } from "./service";
import type { StateMachineDocumentResolver } from "./state-machine-version-map";

/**
 * The **document computer** — the production `TransitionComputer` since the cutover (RFC-WORKFLOW-006 §7 step 5, L31).
 *
 * It answers the port's one question by **executing the translated workflow document** for `(aggregate version, event)`:
 * the state, the context and the event's params are the run's input, the document's `dispatch` selects the state, and the
 * merged context and the target state come back out of the run's facts and `end` reason. Nothing about the answer is
 * re-implemented here; the document is the program (RFC-006 §D1/D8) and the runner executes it.
 *
 * ### What it deliberately does not do
 *
 * - **No effects.** The run is advanced with an **empty port set** (`ports: {}`), so a `send`/`export` step inside a
 *   compiled document cannot fire: it fails the step, which this module reports as a computation failure. Translated
 *   documents contain `switch`/`transform`/`end` only (the translator refuses `actions`), so this is a boundary that holds
 *   by construction — and the empty port set is what keeps a replayed or re-driven run from an effect too.
 * - **No lifecycle decision.** The run records the platform as its actor (`engine`, RFC-005 §D9), which may start, call and
 *   settle — never author, publish or retire.
 * - **No name resolution.** The document arrives from {@link StateMachineDocumentResolver}, which is pinned by `definitionId`
 *   (the `(name, version)` row). `startRun`'s newest-by-name resolution is exactly what a pinned instance must not get
 *   (RFC-006 §7 step 5's first prerequisite).
 *
 * ### How the outcome is read back, without parsing prose
 *
 * | Run fact | Meaning here |
 * |---|---|
 * | `status: done` and the `finished` event's `reason` | the target state: `machine-final:<state>` / `machine-state:<state>` (`COMPILED_REASON_PREFIX`) |
 * | `facts["effect_<fromState>"]` | the merged context the aggregate type's `assign` would have written (`$merge([input.context, input.params])`) |
 * | `status: failed` and the `failed` event's `stepId === "rejected"` | **a rejection** — the aggregate type's own rule refused the event (`COMPILED_REJECTED_STEP`) |
 * | `status: failed` at any other step | **a failure** — the computer could not decide; the orchestrator must not report it as a rejection |
 *
 * The rejection is recognised from the **step's identity**, never from the English sentence the rejection step throws
 * (RFC-006 §6's forward risk): the sentence is only carried as the reason text the engine's `ValidationError` reports, with
 * the runner's own `<kind>: ` label removed so it is the aggregate type's sentence word for word (§D3).
 */

/** The document for this transition is not **published** for this pin — a named wiring/publishing problem. */
export class NoCompiledDocumentError extends Error {
  readonly code = "translated_document_missing";
  constructor(message: string) {
    super(message);
    this.name = "NoCompiledDocumentError";
  }
}

/**
 * The map and the store disagree about which row a `(name, version)` is — a stale mapping, **not** a transition.
 *
 * Named rather than a bare `Error` so an operator can search for it (round 2, P2: the computer's wiring failures were
 * `throw new Error`).
 */
export class StaleStateMachineDocumentMappingError extends Error {
  readonly code = "translated_document_mapping_stale";
  constructor(message: string) {
    super(message);
    this.name = "StaleStateMachineDocumentMappingError";
  }
}

/** A pinned document the runner cannot execute (no steps, or not a compiled document at all). Same reasoning as above. */
export class MalformedCompiledWorkflowDocumentError extends Error {
  readonly code = "translated_document_malformed";
  constructor(message: string) {
    super(message);
    this.name = "MalformedCompiledWorkflowDocumentError";
  }
}

export interface DocumentInterpreterDeps {
  store: WorkflowRunStore;
  /** The pinned `(stateMachine, version, event)` → document lookup (`createStateMachineDocumentResolver`). */
  resolver: StateMachineDocumentResolver;
  now?: () => Date;
}

/** How long the run's first-tick lease is held. Same budget as the service's own first tick. */
const RUN_LEASE_MS = 120_000;

export function createDocumentInterpreter(deps: DocumentInterpreterDeps): TransitionComputer {
  const now = () => deps.now?.() ?? new Date();

  return {
    /**
     * Starting an instance is **not** a transition: the initial state is a value of the definition (RFC-006 §2.3 maps
     * `initial` to "an input `state` value, not a step"), so there is no document to execute and running one would invent
     * a transition the aggregate does not have. This is the XState computer's answer too, computed the same way.
     */
    start({ definition, context }: StartInput): ComputedStart {
      return { state: definition.initial, context: { ...context } };
    },

    async compute(input: TransitionInput): Promise<ComputedTransition> {
      const fromState = input.currentState;
      const typeVersion = input.definition.version ?? 1;
      const resolved = await deps.resolver.resolve({
        orgId: input.orgId,
        stateMachine: input.definition.name,
        typeVersion,
        event: input.event,
      });
      if (!resolved) {
        // A throw, not a `failed`: the computer could not even find the program, which is a wiring/publishing problem an
        // operator must see as such.
        throw new NoCompiledDocumentError(
          `no published compiled document serves ${input.definition.name} v${typeVersion} event "${input.event}"`,
        );
      }

      const definition = await deps.store.getDocument(input.orgId, resolved.documentId);
      if (!definition) {
        throw new NoCompiledDocumentError(
          `compiled document ${resolved.documentName} v${resolved.workflowVersion} (${resolved.documentId}) is mapped for ${input.definition.name} v${typeVersion} event "${input.event}" but is not stored`,
        );
      }
      // **A pin resolves to a published version or to nothing** (round 2, P1-4). The resolver already filters by status, and
      // this check is the second door: a draft executed by a transition would bypass the service's published-only rule
      // (RFC-005 §D3) while looking exactly like a production run.
      if (definition.status !== "published") {
        throw new NoCompiledDocumentError(
          `compiled document ${definition.name} v${definition.version} is ${definition.status}, not published; a transition may only execute a published version`,
        );
      }
      if (
        definition.name !== resolved.documentName ||
        definition.version !== resolved.workflowVersion
      ) {
        throw new StaleStateMachineDocumentMappingError(
          `stale state machine→workflow mapping: ${resolved.identity} resolves to ${resolved.documentName} v${resolved.workflowVersion}, but ${resolved.documentId} is ${definition.name} v${definition.version}`,
        );
      }
      const firstStep = definition.document.steps[0];
      if (!firstStep) {
        throw new MalformedCompiledWorkflowDocumentError(
          `compiled document ${definition.name} v${definition.version} has no steps`,
        );
      }

      const created = await deps.store.createRun({
        orgId: input.orgId,
        workflowId: definition.workflowId,
        definitionId: definition.id,
        name: definition.name,
        version: definition.version,
        driver: "inline",
        currentStep: firstStep.id,
        input: {
          // The document's contract (RFC-006 §3.2): the state machine's snapshot in, its merged effect and target out.
          state: fromState,
          context: input.context,
          params: input.params,
          // The occurrence identity (RFC-006 §6): "which occurrence is this run" must be answerable from the run itself —
          // the receipt an operator reads when a transition is questioned, and the key a future effect step would need for
          // idempotency.
          occurrenceKey: input.occurrenceKey,
          aggregate: input.definition.name,
          typeVersion,
        },
      });
      const claimed =
        (await deps.store.claimRun(input.orgId, created.id, now(), RUN_LEASE_MS)) ?? created;
      const run = await advance(claimed, definition, {
        store: deps.store,
        // **Empty on purpose**: nothing in a compiled document may reach a port, so a transition can never fire an effect
        // even if a document someday contains one.
        ports: {},
        now,
        start: { actor: ENGINE_ACTOR },
      });
      const events = await deps.store.listEvents(input.orgId, run.id);

      if (run.status === "done") {
        const reason = finishedReason(events);
        const toState = compiledTarget(reason);
        if (!toState) {
          return {
            status: "failed",
            fromState,
            error: `compiled document ${definition.name} v${definition.version} finished without a state machine reason (${reason ?? "none"})`,
          };
        }
        // The effect fact is the merged context. A document that finishes without one is not the compiler's output, so
        // this is a failure rather than "an empty context": reporting `{}` would silently drop the state machine's state.
        const effect = run.facts[`effect_${fromState}`];
        if (typeof effect !== "object" || effect === null || Array.isArray(effect)) {
          return {
            status: "failed",
            fromState,
            error: `compiled document ${definition.name} v${definition.version} finished without the effect_${fromState} fact`,
          };
        }
        return {
          status: "transitioned",
          fromState,
          toState,
          // A plain copy: the runner's fact object is an internal value (it can come back from an expression evaluator
          // with a non-Object prototype), while the aggregate context is JSON. Handing the fact straight to a storage
          // adapter made Drizzle's column-detection throw on a null-prototype object (found in the L31 merge smoke).
          context: { ...(effect as Record<string, unknown>) },
        };
      }

      if (run.status === "failed") {
        const failedStep = failedStepId(events);
        const error = run.error ?? "the run failed without a recorded error";
        if (failedStep === COMPILED_REJECTED_STEP) {
          // A rejection, recognised structurally: the document's rejection step is the one that refused. The sentence is
          // the engine's own (`Event <event> was rejected in state <state>`), minus the runner's `<step kind>: ` label.
          const rejectedStep = definition.document.steps.find(
            (step) => step.id === COMPILED_REJECTED_STEP,
          );
          return {
            status: "rejected",
            fromState,
            reason: stripStepLabel(error, rejectedStep?.kind),
          };
        }
        return {
          status: "failed",
          fromState,
          error: failedStep
            ? `compiled document ${definition.name} v${definition.version} failed at step "${failedStep}": ${error}`
            : `compiled document ${definition.name} v${definition.version} failed: ${error}`,
        };
      }

      // A compiled document is `switch`/`transform`/`end` only, so it cannot park. Reaching `waiting`/`pending` means the
      // pin does not hold a compiled document; saying so beats reading it as a transition.
      return {
        status: "failed",
        fromState,
        error: `compiled document ${definition.name} v${definition.version} did not finish in one advance (status "${run.status}")`,
      };
    },
  };
}

/**
 * One transition, interpreted from the compiled document the pin resolves to — the interpreter's main entry.
 *
 * The factory below wires the port; this is the shape a caller that already holds deps can drive directly.
 */
export async function interpretDocumentTransition(
  deps: DocumentInterpreterDeps,
  input: TransitionInput,
): Promise<ComputedTransition> {
  return createDocumentInterpreter(deps).compute(input);
}

function finishedReason(events: readonly WorkflowRunEventRow[]): string | null {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event?.type === "finished") {
      const reason = event.payload.reason;
      return typeof reason === "string" ? reason : null;
    }
  }
  return null;
}

function failedStepId(events: readonly WorkflowRunEventRow[]): string | null {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event?.type === "failed") return event.stepId ?? null;
  }
  return null;
}

/**
 * The end reason → the target state.
 *
 * `COMPILED_REASON_PREFIX` is the compiler's own vocabulary (RFC-006 §D5), so this is a structural read of a value the
 * compiler wrote — not a `startsWith` on prose an operator or another producer could change.
 */
export function compiledTarget(reason: string | null): string | null {
  if (reason === null) return null;
  for (const prefix of [COMPILED_REASON_PREFIX.final, COMPILED_REASON_PREFIX.state]) {
    if (reason.startsWith(prefix)) {
      const state = reason.slice(prefix.length);
      return state.length > 0 ? state : null;
    }
  }
  return null;
}

/** `transform: Event … was rejected …` → `Event … was rejected …` (the runner labels a failure with its step kind). */
function stripStepLabel(error: string, kind: string | undefined): string {
  const label = kind ? `${kind}: ` : "";
  return label && error.startsWith(label) ? error.slice(label.length) : error;
}
