import { ValidationError } from "../../kernel/errors/domain-error";
import type { GuardDefinition, StateMachineDefinition, StateMachineStateDefinition } from "./ports";

/**
 * **The shape a state machine definition must have to be usable by the transition path** — the small port module that replaces
 * `aggregate-config.ts`'s XState normaliser (RFC-WORKFLOW-006 §7 step 6.1, L31).
 *
 * `aggregate-config.ts` did two jobs: it validated the stored JSON, and it *translated* that JSON into an XState runtime
 * configuration (`{ id, initial, states: { on, final } }`) for the ephemeral actor the old computer built. The cutover
 * deletes the second job with the computer; the first is still needed, because three things read the stored definition
 * directly and would otherwise trust unvalidated JSON:
 *
 * 1. `engine.ts` — `Object.hasOwn(definition.states, computed.toState)` is the contract check that stops a computer from
 *    committing a state nothing can leave (CON-03), and `start` reads the initial state of the version the start pin chose;
 * 2. `document-computer.ts` — the initial state (when a computer answers `start`), the `(name, version)` pin and the effect
 *    fact's `effect_<fromState>` name all read the definition;
 * 3. the translation pipeline — `translate.ts` refuses constructs this model cannot express, and a malformed definition
 *    (`initial` not in `states`, a target that does not exist) is not one the version map can plan around.
 *
 * What is deliberately **not** here: the XState subset. There is no `id`, no states map rebuilt, no `final` flag carried
 * forward, and no return value — nothing consumes a normalised shape any more. Validation is a check, so it returns
 * nothing and throws the same `ValidationError`s the normaliser threw (same codes, same fields), which is what keeps the
 * route-level error answers unchanged.
 *
 * `entry`/`exit`/`actions` are still refused rather than ignored: no engine executes them (this one has no action runner,
 * and the translator refuses an action with `unsupported_state_actions`), so accepting the declaration would promise a side
 * effect that never happens.
 */
export function assertUsableStateMachine(definition: StateMachineDefinition): void {
  if (!definition || typeof definition !== "object") {
    throw new ValidationError("definition", "State machine definition must be an object");
  }
  if (!definition.name || !definition.initial || !definition.states) {
    throw new ValidationError(
      "definition",
      "State machine definition must include name, initial, and states",
    );
  }
  if (!Object.hasOwn(definition.states, definition.initial)) {
    throw new ValidationError("initial", `Initial state ${definition.initial} not found in states`);
  }

  for (const [stateName, state] of Object.entries(definition.states)) {
    assertUsableState(definition, stateName, state);
  }
}

function assertUsableState(
  definition: StateMachineDefinition,
  stateName: string,
  state: StateMachineStateDefinition,
): void {
  if (!state || typeof state !== "object") {
    throw new ValidationError("state", `State ${stateName} must be an object`);
  }
  rejectActions(state.entry, "entry", stateName);
  rejectActions(state.exit, "exit", stateName);

  for (const [event, transition] of Object.entries(state.on ?? {})) {
    if (!transition || typeof transition !== "object" || !transition.target) {
      throw new ValidationError("transition", `Malformed transition ${stateName}.${event}`);
    }
    // `Object.hasOwn`, not a truthiness read: a target named `toString` is not a declared state, and the prototype chain
    // would answer for it.
    if (!Object.hasOwn(definition.states, transition.target)) {
      throw new ValidationError(
        "transition",
        `Transition target ${transition.target} from state ${stateName} does not exist`,
      );
    }
    if (transition.guard) validateGuard(transition.guard, stateName, event);
    rejectActions(transition.actions, "actions", `${stateName}.${event}`);
  }
}

/**
 * The engine has no action runner: a state's `entry`/`exit` and a transition's `actions` were normalized and then never
 * executed. Rejecting them is the honest contract — an author who declares one learns immediately instead of shipping a
 * state machine whose side effect silently never happens.
 */
function rejectActions(value: unknown, kind: string, location: string): void {
  if (value === undefined || value === null) return;
  if (!Array.isArray(value)) {
    throw new ValidationError(kind, `${kind} actions for ${location} must be an array of names`);
  }
  if (value.length > 0) {
    throw new ValidationError(
      kind,
      `${kind} actions are not executed by this engine; remove them from ${location}`,
    );
  }
}

/**
 * A guard is a **reference** to a named predicate with optional parameters. The predicate itself is not executed here any
 * more (the published document carries the declaration, RFC-006 §4 D2), but the reference must still be well formed: a
 * guard without a `type` names nothing, and a non-object `params` would be dropped by every reader.
 */
function validateGuard(guard: GuardDefinition, stateName: string, event: string): void {
  if (!guard || typeof guard !== "object" || !guard.type) {
    throw new ValidationError("guard", `Malformed guard ${stateName}.${event}`);
  }
  if (
    guard.params !== undefined &&
    (typeof guard.params !== "object" || guard.params === null || Array.isArray(guard.params))
  ) {
    throw new ValidationError("guard", `Guard params for ${stateName}.${event} must be an object`);
  }
}
