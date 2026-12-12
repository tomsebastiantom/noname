import {
  ConflictError,
  ContractError,
  DomainError,
  NotFoundError,
  ValidationError,
} from "../../kernel/errors/domain-error";
import { eventBus } from "../../kernel/runtime/event-bus";
import { postCommitHookFailures } from "../../kernel/runtime/metrics";
import { RuntimeEvents } from "./events";
import type {
  StateMachineDefinition,
  StateMachineInstanceDTO,
  StateMachineInstancePage,
  StateMachineRuntime,
  StateMachineStorage,
  TransitionResult,
} from "./ports";
import { type StateMachineStartPin, StateMachineStartRefusedError } from "./start-pin";
import { assertUsableStateMachine } from "./state-machine-definition";
import {
  type TransitionComputer,
  type TransitionInput,
  transitionOccurrenceKey,
} from "./transition-port";

/**
 * The **transition orchestrator** — the other half of the engine split (RFC-WORKFLOW-006 §7 step 5, L29).
 *
 * It owns everything a cutover must not lose — and every piece of it used to be entangled with the XState
 * computation in this one file, which is why "delete `engine.ts`" was never a one-line change:
 *
 * 1. the **rejection log** (`storage.logTransition` + the `runtime.transition.rejected` event);
 * 2. the **CAS commit + transition row** (`storage.commitTransition`, one transaction, `revision + 1`);
 * 3. the **publish and relay marker** (`runtime.transition` + `markTransitionPublished`, the outbox relay's
 *    contract: a publish that rejects leaves the row unmarked for the relay to retry);
 * 4. the **post-commit projection pipeline** (orders, audience attribution, analytics, notifications — the
 *    hook composed in `routes/transition-hook.ts`) and its fail-soft rule (S11): the state is already committed, so
 *    a hook failure is logged, counted and repairable, never reported as a failed transition;
 * 5. **`replayPersistedTransition`** — the repair path that rebuilds a projection from the persisted row.
 *
 * What it does *not* do is compute a transition. That is the **document computer**
 * (`domains/workflows/document-computer.ts` since the cutover, RFC-WORKFLOW-006 §7 step 5), injected here as a port; the
 * XState implementation this file was split from is gone (§7 step 6.1).
 *
 * **What it does around the port.** It awaits the computer (the document computer runs a workflow run), passes it the
 * instance identity and the derived `occurrenceKey`, distinguishes the computer's three outcomes — a **rejection** is
 * logged and published as `runtime.transition.rejected`, a **failure** is logged and surfaced as a computation error but
 * never published as a rejection, a transition is committed — and **contract-checks the shape** of the answer (`fromState`
 * is the persisted state, `toState` is a state the definition declares) so a computer cannot commit a state nothing can
 * leave. Parsing meaning out of a document (`machine-state:` and the rejection sentence) is the computer's job, never this
 * file's.
 */
export interface StateMachineRuntimeHooks {
  onTransitionComplete?: (ctx: {
    orgId: string;
    instance: StateMachineInstanceDTO;
    event: string;
    fromState: string;
    toState: string;
    params: Record<string, unknown>;
  }) => Promise<void>;
}

/** Which computer computes transitions, and (optionally) which version a new instance may start on. */
export interface StateMachineRuntimeOptions {
  computer: TransitionComputer;
  /**
   * The **start pin** (L31 round 2, P1-4): the version a new instance may be pinned to, answered by composition from the
   * published estate. Absent means "start on the head definition row" — the pre-cutover behaviour, kept only for test
   * doubles; production always passes it (`composition/runtime.ts`).
   */
  startPin?: StateMachineStartPin;
}

type TransitionHookContext = Parameters<
  NonNullable<StateMachineRuntimeHooks["onTransitionComplete"]>
>[0];

/**
 * Run a post-commit hook without letting its failure masquerade as a failed transition (S11).
 *
 * `storage.commitTransition` has already persisted the new state by the time this runs, so the
 * transition *happened* whether or not the hook succeeds. Letting the error propagate made a
 * committed transition report as an error — a failure inside the commerce hook (order projection,
 * audience attribution, analytics, notifications — see `bootstrap.ts`) turned a genuinely cancelled
 * order into a 500, and the client's natural retry then fails on a revision conflict instead. The
 * caller was told the opposite of what happened.
 *
 * Failures are logged with enough context to act on, and the projection can be rebuilt from the
 * persisted transition through `replayPersistedTransition` — the repair path that already exists for
 * exactly this case. So this is fail-soft by design, not by omission.
 *
 * Deliberately still awaited rather than detached. Callers depend on the projection being written
 * before the response returns (an immediate read must not observe the pre-transition state), and
 * detaching in-process work would trade this bug for silent loss on crash. Moving hooks onto a
 * durable queue is the architectural follow-up, which would also take their latency off the request.
 *
 * Returns whether the hook succeeded.
 */
async function runPostCommitHook(
  hook: NonNullable<StateMachineRuntimeHooks["onTransitionComplete"]>,
  context: TransitionHookContext,
): Promise<boolean> {
  try {
    await hook(context);
    return true;
  } catch (error) {
    postCommitHookFailures.inc({ event: context.event });
    console.error(
      `[runtime] post-commit hook failed for "${context.event}" on instance ${context.instance.id} ` +
        `(${context.fromState} -> ${context.toState}, org ${context.orgId}); the transition is ` +
        "committed and the projection can be rebuilt via replayPersistedTransition",
      error,
    );
    return false;
  }
}

export function createStateMachineRuntime(
  storage: StateMachineStorage,
  hooks: StateMachineRuntimeHooks,
  options: StateMachineRuntimeOptions,
): StateMachineRuntime {
  const computer = options.computer;
  const startPin = options.startPin;

  const ensureDefinition = async (
    orgId: string,
    name: string,
    version?: number,
  ): Promise<StateMachineDefinition> => {
    const definition = await storage.findDefinition(orgId, name, version);
    if (!definition) throw new NotFoundError("StateMachineDefinition", `${orgId}/${name}`);
    assertUsableStateMachine(definition);
    return definition;
  };

  const ensureInstance = async (orgId: string, id: string): Promise<StateMachineInstanceDTO> => {
    const instance = await storage.findInstance(orgId, id);
    if (!instance) throw new NotFoundError("StateMachineInstance", id);
    return instance;
  };

  return {
    async load(orgId, name) {
      return ensureDefinition(orgId, name);
    },

    async define(orgId, definition) {
      assertUsableStateMachine(definition);
      const saved = await storage.saveDefinition(orgId, definition);
      eventBus.publish(RuntimeEvents.DEFINED, { orgId, stateMachine: saved.name });
      return saved;
    },

    listDefinitions(orgId) {
      return storage.listDefinitions(orgId);
    },

    async start(orgId, stateMachine, context) {
      // **The pin, before the instance exists** (L31 round 2, P1-4). `define` writes a definition row and nothing else — no
      // document, no publish — so "newest row" is not "startable". Starting on the newest row pinned instances whose next
      // event threw `NoTranslatedDocumentError`; the refusal belongs here, where the caller learns a cart was never created.
      // Composition answers from the same map the transition path uses; absent (a test double), the engine keeps the
      // historical behaviour of starting on the head row.
      const version = startPin ? await startPin.versionFor(orgId, stateMachine) : null;
      if (startPin && version === null)
        throw new StateMachineStartRefusedError(orgId, stateMachine);
      const definition = await ensureDefinition(
        orgId,
        stateMachine,
        startPin && version !== null ? version : undefined,
      );
      const snapshot = await computer.start({ orgId, stateMachine, definition, context });
      const instance = await storage.createInstance(
        orgId,
        stateMachine,
        snapshot.state,
        snapshot.context,
        definition.version ?? version ?? 1,
      );
      eventBus.publish(RuntimeEvents.STARTED, { orgId, instanceId: instance.id, stateMachine });
      return instance;
    },

    async transition(orgId, instanceId, event, params = {}, expectedRevision) {
      const instance = await ensureInstance(orgId, instanceId);
      const currentRevision = instance.revision ?? 1;
      if (expectedRevision !== undefined && expectedRevision !== currentRevision) {
        throw new ConflictError("StateMachine instance revision is stale", {
          expectedRevision,
          currentRevision,
        });
      }
      // The pinned version, not the head: an instance keeps the rules it started with (RFC-005 §D3).
      const definition = await ensureDefinition(orgId, instance.stateMachine, instance.typeVersion);
      const expectedVersion = instance.revision ?? 1;
      const input: TransitionInput = {
        orgId,
        instanceId: instance.id,
        expectedRevision: expectedVersion,
        definition,
        currentState: instance.currentState,
        context: instance.context,
        event,
        params,
        // P1-5: the occurrence the computer must claim before it runs any effect step.
        occurrenceKey: transitionOccurrenceKey(instance.id, expectedVersion),
      };
      const computed = await computer.compute(input);
      const fromState = computed.fromState;

      // The orchestrator checks the **shape** of what the computer hands it — never the meaning. A computer that claims a
      // different starting state, or a target the definition does not declare, is a contract violation (CON-03): committing
      // it would write an instance state nothing can leave.
      if (fromState !== instance.currentState) {
        throw new ContractError("aggregate transition (fromState)", [
          `computer reported fromState "${fromState}" but instance ${instance.id} is in "${instance.currentState}"`,
        ]);
      }

      if (computed.status === "rejected") {
        const result: TransitionResult = {
          success: false,
          fromState,
          toState: fromState,
          error: computed.reason,
        };
        await storage.logTransition(instanceId, event, result, params);
        eventBus.publish(RuntimeEvents.TRANSITION_REJECTED, {
          orgId,
          instanceId,
          event,
          fromState,
          reason: result.error,
        });
        throw new ValidationError("transition", result.error ?? "rejected");
      }

      if (computed.status === "failed") {
        // A failure is **not** a rejection: the event may well be legal, the computer just could not decide (a run failed,
        // a step errored). So the attempt is recorded, nothing is published as `runtime.transition.rejected` — a consumer
        // must never read a computation failure as "this transition is not allowed" — and the caller gets a 500 they can
        // retry, with the computer's own sentence.
        await storage.logTransition(
          instanceId,
          event,
          { success: false, fromState, toState: fromState, error: computed.error },
          params,
        );
        throw new DomainError(
          `StateMachine transition could not be computed for "${event}" on instance ${instanceId}: ${computed.error}`,
          "TRANSITION_COMPUTATION_FAILED",
          500,
          {
            instanceId,
            event,
            fromState,
            occurrenceKey: transitionOccurrenceKey(instance.id, expectedVersion),
          },
        );
      }

      // `Object.hasOwn`, not `in`: a state name that happens to match a prototype key (`toString`, `constructor`) is not
      // a declared state, and `in` would accept it.
      if (!Object.hasOwn(definition.states, computed.toState)) {
        throw new ContractError("aggregate transition target", [
          `computer moved "${event}" in "${fromState}" to "${computed.toState}", which "${definition.name}" does not declare`,
        ]);
      }

      const result: TransitionResult = { success: true, fromState, toState: computed.toState };
      const updated: StateMachineInstanceDTO = {
        ...instance,
        currentState: computed.toState,
        context: computed.context,
        revision: expectedVersion + 1,
        updatedAt: new Date(),
      };
      const committedRevision = expectedVersion + 1;
      const saved = await storage.commitTransition(updated, expectedVersion, event, result, params);
      // Not awaited: the request must not pay for a Redis round-trip (the fan-out is bounded and
      // already non-fatal). The marker is chained onto the publish instead of run unconditionally, so
      // a publish that *does* reject leaves the row unpublished for the relay to retry — marking on a
      // failed publish would silently lose the event.
      const publish = eventBus.publish(RuntimeEvents.TRANSITION, {
        orgId,
        instanceId,
        event,
        fromState,
        toState: computed.toState,
        params,
        // Carried so consumers can build an occurrence-unique dedupe key. Without it the only
        // available identity was `instance:event:toState`, which is identical for two separate
        // occurrences of the same transition (e.g. two addToCart calls) — so it cannot dedupe
        // without also suppressing legitimate repeats.
        revision: committedRevision,
      });
      // The guard keeps minimal `StateMachineStorage` doubles (tests, custom adapters) working: a missing
      // marker must degrade to "never marked", which the relay then handles — not throw a TypeError
      // that would fail a committed transition.
      if (typeof storage.markTransitionPublished === "function") {
        void publish
          .then(() => storage.markTransitionPublished(instanceId, committedRevision))
          .catch((error: unknown) => {
            console.warn(
              "[runtime] publish or marker failed; the transition stays unpublished for the relay",
              error,
            );
          });
      }

      if (hooks.onTransitionComplete) {
        // A failure here must not fail the request: the state change is already committed, so
        // reporting an error would tell the caller the opposite of what happened (S11).
        await runPostCommitHook(hooks.onTransitionComplete, {
          orgId,
          instance: saved,
          event,
          fromState,
          toState: computed.toState,
          params,
        });
      }
      return saved;
    },

    async replayPersistedTransition(
      orgId,
      instanceId,
      event,
      expectedParams,
      expectedFinalState,
      expectedFromState,
    ) {
      if (!hooks.onTransitionComplete) return false;
      const instance = await ensureInstance(orgId, instanceId);
      if (instance.currentState !== expectedFinalState) return false;

      const records = await storage.listTransitions(instanceId);
      const persisted = [...records]
        .reverse()
        .find(
          (record) =>
            record.success &&
            record.event === event &&
            record.toState === expectedFinalState &&
            (!expectedFromState || record.fromState === expectedFromState) &&
            matchesExpectedParams(record.params, expectedParams),
        );
      if (!persisted) return false;

      // Here the hook *is* the operation: this method's whole purpose is repairing a projection that
      // did not get written. So a hook failure means the repair failed, and the return value must say
      // so rather than reporting success — unlike `transition`, where the state change stands on its
      // own. The failure is still logged rather than thrown, so a caller can fall through to a normal
      // transition attempt instead of receiving an opaque 500.
      return await runPostCommitHook(hooks.onTransitionComplete, {
        orgId,
        instance,
        event: persisted.event,
        fromState: persisted.fromState,
        toState: persisted.toState,
        params: persisted.params,
      });
    },

    listInstances(orgId) {
      return storage.listInstances(orgId);
    },

    async searchInstances(orgId, query): Promise<StateMachineInstancePage> {
      const limit = query.limit ?? 50;
      if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
        throw new ValidationError("limit", "must be an integer between 1 and 200");
      }
      if (query.search && query.search.trim().length > 200) {
        throw new ValidationError("search", "must be at most 200 characters");
      }
      if (query.cursor && query.cursor.length > 512) {
        throw new ValidationError("cursor", "is too long");
      }
      if (
        (query.contextExists?.length ?? 0) > 10 ||
        Object.keys(query.contextEquals ?? {}).length > 10
      ) {
        throw new ValidationError("context filters", "too many filters");
      }
      const anyOf = Object.entries(query.contextAnyOf ?? {});
      if (
        anyOf.length > 10 ||
        anyOf.some(([, values]) => values.length < 1 || values.length > 10)
      ) {
        throw new ValidationError("contextAnyOf", "filters must contain at most 10 values");
      }
      if ((query.searchContextFields?.length ?? 0) > 8) {
        throw new ValidationError("searchContextFields", "too many fields");
      }
      if ((query.contextDateAfter || query.contextDateBefore) && !query.contextDateField) {
        throw new ValidationError("contextDateField", "required with context date bounds");
      }
      const contextKeys = [
        ...(query.contextExists ?? []),
        ...Object.keys(query.contextEquals ?? {}),
        ...anyOf.map(([key]) => key),
        ...(query.searchContextFields ?? []),
        ...(query.contextDateField ? [query.contextDateField] : []),
      ];
      if (contextKeys.some((key) => !/^[A-Za-z][A-Za-z0-9_]{0,62}$/.test(key))) {
        throw new ValidationError("context field", "invalid field name");
      }
      if (storage.searchInstances) {
        return storage.searchInstances(orgId, { ...query, limit });
      }
      const all = await storage.listInstances(orgId);
      const filtered = all.filter((instance) => {
        if (query.stateMachine && instance.stateMachine !== query.stateMachine) return false;
        if (query.states?.length && !query.states.includes(instance.currentState)) return false;
        if (query.createdAfter && instance.createdAt < query.createdAfter) return false;
        if (query.createdBefore && instance.createdAt > query.createdBefore) return false;
        const contextDateValue = query.contextDateField
          ? instance.context[query.contextDateField]
          : undefined;
        const parsedContextDate =
          typeof contextDateValue === "string" ? new Date(contextDateValue) : undefined;
        const sortDate =
          parsedContextDate && Number.isFinite(parsedContextDate.getTime())
            ? parsedContextDate
            : instance.createdAt;
        if (query.contextDateAfter && sortDate < query.contextDateAfter) return false;
        if (query.contextDateBefore && sortDate > query.contextDateBefore) return false;
        if (query.contextExists?.some((key) => !(key in instance.context))) {
          return false;
        }
        if (
          query.contextEquals &&
          !Object.entries(query.contextEquals).every(
            ([key, value]) => String(instance.context[key]) === String(value),
          )
        ) {
          return false;
        }
        if (
          query.contextAnyOf &&
          !Object.entries(query.contextAnyOf).every(([key, values]) =>
            values.some((value) => String(instance.context[key]) === String(value)),
          )
        ) {
          return false;
        }
        if (query.search) {
          const searchText = query.search.toLocaleLowerCase();
          const values = [
            instance.id,
            ...(query.searchContextFields ?? []).map((key) => instance.context[key]),
          ];
          if (
            !values.some((value) =>
              String(value ?? "")
                .toLocaleLowerCase()
                .includes(searchText),
            )
          ) {
            return false;
          }
        }
        return true;
      });
      const dateValue = (instance: StateMachineInstanceDTO): number => {
        const value = query.contextDateField ? instance.context[query.contextDateField] : undefined;
        const parsed = typeof value === "string" ? new Date(value) : undefined;
        return parsed && Number.isFinite(parsed.getTime())
          ? parsed.getTime()
          : instance.createdAt.getTime();
      };
      filtered.sort((a, b) => dateValue(b) - dateValue(a) || b.id.localeCompare(a.id));
      return { items: filtered.slice(0, limit), nextCursor: null };
    },

    getInstance(orgId, id) {
      return storage.findInstance(orgId, id);
    },
  };
}

function matchesExpectedParams(
  persisted: Record<string, unknown>,
  expected: Record<string, unknown>,
): boolean {
  const entries = Object.entries(expected).filter(([, value]) => value !== undefined);
  return (
    entries.length > 0 &&
    entries.every(([key, value]) => JSON.stringify(persisted[key]) === JSON.stringify(value))
  );
}
