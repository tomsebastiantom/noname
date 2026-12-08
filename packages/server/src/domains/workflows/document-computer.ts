import {
  type ComputedStart,
  type ComputedTransition,
  rejectionCauseFor,
  type StartInput,
  type TransitionComputer,
  type TransitionInput,
} from "../machines/transition-port";
import type { MachineDocumentResolver } from "./machine-version-map";
import type { WorkflowRunEventRow, WorkflowRunStore } from "./ports";
import { advance } from "./runner";
import { ENGINE_ACTOR } from "./service";
import { TRANSLATED_REASON_PREFIX, TRANSLATED_REJECTED_STEP } from "./translate";

/**
 * The **document computer** — the `TransitionComputer` the cutover installs, and the one the shadow runs beside it
 * (RFC-WORKFLOW-006 §7 step 4 now, step 5 later).
 *
 * It answers the port's one question by **executing the translated workflow document** for `(machine version, event)`:
 * the state, the context and the event's params are the run's input, the document's `dispatch` selects the state, and the
 * merged context and the target state come back out of the run's facts and `end` reason. Nothing about the answer is
 * re-implemented here; the document is the program (RFC-006 §D1/D8) and the runner executes it.
 *
 * ### What it deliberately does not do
 *
 * - **No effects.** The run is advanced with an **empty port set** (`ports: {}`), so a `send`/`export` step inside a
 *   translated document cannot fire: it fails the step, which this module reports as a computation failure. Translated
 *   documents contain `switch`/`transform`/`end` only (the translator refuses `actions`), so this is a boundary that holds
 *   by construction — and the empty port set is what makes it hold *for the shadow too*, where the price of a leak would be
 *   a real notification sent from a read-only comparison.
 * - **No lifecycle decision.** The run records the platform as its actor (`engine`, RFC-005 §D9), which may start, call and
 *   settle — never author, publish or retire.
 * - **No name resolution.** The document arrives from {@link MachineDocumentResolver}, which is pinned by `definitionId`
 *   (the `(name, version)` row). `startRun`'s newest-by-name resolution is exactly what a pinned instance must not get
 *   (RFC-006 §7 step 5's first prerequisite).
 *
 * ### How the outcome is read back, without parsing prose
 *
 * | Run fact | Meaning here |
 * |---|---|
 * | `status: done` and the `finished` event's `reason` | the target state: `machine-final:<state>` / `machine-state:<state>` (`TRANSLATED_REASON_PREFIX`) |
 * | `facts["effect_<fromState>"]` | the merged context the machine's `assign` would have written (`$merge([input.context, input.params])`) |
 * | `status: failed` and the `failed` event's `stepId === "rejected"` | **a rejection** — the machine's own rule refused the event (`TRANSLATED_REJECTED_STEP`) |
 * | `status: failed` at any other step | **a failure** — the computer could not decide; the orchestrator must not report it as a rejection |
 *
 * The rejection is recognised from the **step's identity**, never from the English sentence the rejection step throws
 * (RFC-006 §6's forward risk): the sentence is only carried as the reason text the engine's `ValidationError` reports, with
 * the runner's own `<kind>: ` label removed so it is the machine's sentence word for word (§D3).
 */

/** The document for this transition is not **published** for this pin — the shadow's named `no_document` case. */
export class NoTranslatedDocumentError extends Error {
  readonly code = "translated_document_missing";
  constructor(message: string) {
    super(message);
    this.name = "NoTranslatedDocumentError";
  }
}

/**
 * The map and the store disagree about which row a `(name, version)` is — a stale mapping, **not** a transition.
 *
 * Named rather than a bare `Error` so the shadow classifies it and an operator can search for it (round 2, P2: the computer's
 * wiring failures were `throw new Error`).
 */
export class StaleMachineDocumentMappingError extends Error {
  readonly code = "translated_document_mapping_stale";
  constructor(message: string) {
    super(message);
    this.name = "StaleMachineDocumentMappingError";
  }
}

/** A pinned document the runner cannot execute (no steps, or not a translated document at all). Same reasoning as above. */
export class MalformedTranslatedDocumentError extends Error {
  readonly code = "translated_document_malformed";
  constructor(message: string) {
    super(message);
    this.name = "MalformedTranslatedDocumentError";
  }
}

export interface DocumentComputerDeps {
  store: WorkflowRunStore;
  /** The pinned `(machine, version, event)` → document lookup (`createMachineDocumentResolver`). */
  resolver: MachineDocumentResolver;
  /**
   * Extra run-input fields every run this computer creates carries — the **shadow stamp** in the shadow wiring
   * (`{[SHADOW_RUN_MARKER]: "machine-shadow"}`), nothing at the cutover.
   *
   * The marker is what makes the shadow's ~14.8 rows+events per transition a *measurable, purgeable, sweep-excluded* cost
   * instead of an unbounded ledger mixed into production history (round 2, P1-12). It must not be added here by default:
   * the cutover's runs **are** production history.
   */
  stamp?: Record<string, unknown>;
  now?: () => Date;
}

/** How long the run's first-tick lease is held. Same budget as the service's own first tick. */
const RUN_LEASE_MS = 120_000;

export function createDocumentTransitionComputer(deps: DocumentComputerDeps): TransitionComputer {
  const now = () => deps.now?.() ?? new Date();

  return {
    /**
     * Starting an instance is **not** a transition: the initial state is a value of the definition (RFC-006 §2.3 maps
     * `initial` to "an input `state` value, not a step"), so there is no document to execute and running one would invent
     * a transition the machine does not have. This is the XState computer's answer too, computed the same way.
     */
    start({ definition, context }: StartInput): ComputedStart {
      return { state: definition.initial, context: { ...context } };
    },

    async compute(input: TransitionInput): Promise<ComputedTransition> {
      const fromState = input.currentState;
      const machineVersion = input.definition.version ?? 1;
      const resolved = await deps.resolver.resolve({
        orgId: input.orgId,
        machine: input.definition.name,
        machineVersion,
        event: input.event,
      });
      if (!resolved) {
        // A throw, not a `failed`: the computer could not even find the program, which is a wiring/publishing problem an
        // operator must see as such (the shadow counts it as `no_document`).
        throw new NoTranslatedDocumentError(
          `no published translated document serves ${input.definition.name} v${machineVersion} event "${input.event}"`,
        );
      }

      const definition = await deps.store.getDefinition(input.orgId, resolved.definitionId);
      if (!definition) {
        throw new NoTranslatedDocumentError(
          `translated document ${resolved.documentName} v${resolved.workflowVersion} (${resolved.definitionId}) is mapped for ${input.definition.name} v${machineVersion} event "${input.event}" but is not stored`,
        );
      }
      // **A pin resolves to a published version or to nothing** (round 2, P1-4). The resolver already filters by status, and
      // this check is the second door: a draft executed by a transition would bypass the service's published-only rule
      // (RFC-005 §D3) while looking exactly like a cut-over run, and the shadow would "prove" documents that production can
      // never start.
      if (definition.status !== "published") {
        throw new NoTranslatedDocumentError(
          `translated document ${definition.name} v${definition.version} is ${definition.status}, not published; a transition may only execute a published version`,
        );
      }
      if (
        definition.name !== resolved.documentName ||
        definition.version !== resolved.workflowVersion
      ) {
        throw new StaleMachineDocumentMappingError(
          `stale machine→workflow mapping: ${resolved.identity} resolves to ${resolved.documentName} v${resolved.workflowVersion}, but ${resolved.definitionId} is ${definition.name} v${definition.version}`,
        );
      }
      const firstStep = definition.document.steps[0];
      if (!firstStep) {
        throw new MalformedTranslatedDocumentError(
          `translated document ${definition.name} v${definition.version} has no steps`,
        );
      }

      const created = await deps.store.createRun({
        orgId: input.orgId,
        definitionId: definition.id,
        name: definition.name,
        version: definition.version,
        driver: "inline",
        currentStep: firstStep.id,
        input: {
          // The document's contract (RFC-006 §3.2): the machine's snapshot in, its merged effect and target out.
          state: fromState,
          context: input.context,
          params: input.params,
          // The occurrence identity (RFC-006 §6): "which occurrence is this run" must be answerable from the run itself,
          // both for the shadow's counting and for the effect idempotency a future effect step would need.
          occurrenceKey: input.occurrenceKey,
          machine: input.definition.name,
          machineVersion,
          ...(deps.stamp ?? {}),
        },
      });
      const claimed =
        (await deps.store.claimRun(input.orgId, created.id, now(), RUN_LEASE_MS)) ?? created;
      const run = await advance(claimed, definition, {
        store: deps.store,
        // **Empty on purpose**: nothing in a translated document may reach a port, and the shadow must be unable to fire an
        // effect even if a document someday contains one.
        ports: {},
        now,
        start: { actor: ENGINE_ACTOR },
      });
      const events = await deps.store.listEvents(input.orgId, run.id);

      if (run.status === "done") {
        const reason = finishedReason(events);
        const toState = translatedTarget(reason);
        if (!toState) {
          return {
            status: "failed",
            fromState,
            error: `translated document ${definition.name} v${definition.version} finished without a machine reason (${reason ?? "none"})`,
          };
        }
        // The effect fact is the merged context. A document that finishes without one is not the translator's output, so
        // this is a failure rather than "an empty context": reporting `{}` would silently drop the machine's state.
        const effect = run.facts[`effect_${fromState}`];
        if (typeof effect !== "object" || effect === null || Array.isArray(effect)) {
          return {
            status: "failed",
            fromState,
            error: `translated document ${definition.name} v${definition.version} finished without the effect_${fromState} fact`,
          };
        }
        return {
          status: "transitioned",
          fromState,
          toState,
          context: effect as Record<string, unknown>,
        };
      }

      if (run.status === "failed") {
        const failedStep = failedStepId(events);
        const error = run.error ?? "the run failed without a recorded error";
        if (failedStep === TRANSLATED_REJECTED_STEP) {
          // A rejection, recognised structurally: the document's rejection step is the one that refused. The sentence is
          // the engine's own (`Event <event> was rejected in state <state>`), minus the runner's `<step kind>: ` label.
          const rejectedStep = definition.document.steps.find(
            (step) => step.id === TRANSLATED_REJECTED_STEP,
          );
          return {
            status: "rejected",
            fromState,
            reason: stripStepLabel(error, rejectedStep?.kind),
            // Same three causes as the XState computer, read from the **definition** (`rejectionCauseFor`): a comparison of
            // two refusals must compare like with like, and the shadow's known-difference gate keys on this field.
            cause: rejectionCauseFor(input.definition, fromState, input.event),
          };
        }
        return {
          status: "failed",
          fromState,
          error: failedStep
            ? `translated document ${definition.name} v${definition.version} failed at step "${failedStep}": ${error}`
            : `translated document ${definition.name} v${definition.version} failed: ${error}`,
        };
      }

      // A translated document is `switch`/`transform`/`end` only, so it cannot park. Reaching `waiting`/`pending` means the
      // pin does not hold a translated document; saying so beats reading it as a transition.
      return {
        status: "failed",
        fromState,
        error: `translated document ${definition.name} v${definition.version} did not finish in one advance (status "${run.status}")`,
      };
    },
  };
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
 * `TRANSLATED_REASON_PREFIX` is the translator's own vocabulary (RFC-006 §D5), so this is a structural read of a value the
 * translator wrote — not a `startsWith` on prose an operator or another producer could change.
 */
export function translatedTarget(reason: string | null): string | null {
  if (reason === null) return null;
  for (const prefix of [TRANSLATED_REASON_PREFIX.final, TRANSLATED_REASON_PREFIX.state]) {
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
