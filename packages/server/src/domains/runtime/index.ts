import type { TenantSettingsService } from "../../kernel/documents/ports";
import type { CursorCodec } from "../../kernel/http/pagination";
import { createStateMachineRuntime, type StateMachineRuntimeHooks } from "./engine";
import { createRuntimeRoutes } from "./http/api";
import type { StateMachineStorage } from "./ports";
import type { StateMachineStartPin } from "./start-pin";
import type { TransitionComputer } from "./transition-port";
import { createTransitionRelay } from "./transition-relay";

/**
 * Compile-time gates on the production wiring (L31 round 2, P2; extended in round 3 to the start pin).
 *
 * Restoring a default computer (`computer ?? xstateTransitionComputer`, or any other fallback) or dropping the start pin
 * makes one of the calls below typecheck, its `@ts-expect-error` becomes unused, and `pnpm typecheck` fails — which is the
 * reminder that the cutover's rules are enforced by the type, not by a comment. Never called; the bodies exist to be
 * typechecked.
 */
function assertCutoverWiringIsRequired(): void {
  // @ts-expect-error - `computer` is required: removing this error means a default computer came back.
  createRuntimeDomain({
    storage: null as never,
    cartStateMachineType: null as never,
    startPin: null as never,
    tenantSettings: null as never,
  });
  // @ts-expect-error - `startPin` is required: removing this error means a start can pin the head definition row again.
  createRuntimeDomain({
    storage: null as never,
    cartStateMachineType: null as never,
    computer: null as never,
    tenantSettings: null as never,
  });
}
void assertCutoverWiringIsRequired;

/**
 * The runtime domain, after the cutover (RFC-WORKFLOW-006 §7 steps 5–6, L31).
 *
 * It is now **three things**: the instance store and its CAS (still the system of record for carts — the end-state
 * decision keeps the tables), the **orchestrator** that runs every transition through a `TransitionComputer`, and the HTTP
 * routes over them. It no longer contains a transition computer itself: composition injects the document computer
 * (`createDocumentTransitionComputer`), which executes the stateMachine type's published workflow document, so the definition this
 * domain loads is an input to validation and to the `(name, version, event)` pin — not the program.
 *
 * Three surfaces are gone with the XState path, deliberately leaving no fallback:
 *
 * 1. the **default computer** — `computer` is required, so a composition that forgets it does not boot instead of quietly
 *    running the old engine;
 * 2. the **shadow** — the comparison it ran is the evidence the cutover was gated on (`A5b-PUBLISH-SHADOW-MEASURE.md`),
 *    and the commit that cut over removed it in the same change (RFC §7 step 4's rollback note: a shadow that outlives the
 *    cutover keeps the dependency the deletion exists to remove);
 * 3. the **guard registry** — see `stateMachine-type-definition.ts` and the ledger: after the cutover the guard is data in the
 *    published document (the translator ships the declared equivalence as a workflow condition), so a server-side registry
 *    that nothing evaluates would be a second source of truth for the payment rule.
 */
export interface RuntimeDomainDeps {
  /**
   * The vertical's cart stateMachine type, handed in by the composition root as **data** (VER-04, ADR D3/D5): the runtime
   * names no domain and imports no vertical, so a fabricated stateMachine type needs no runtime change.
   */
  cartStateMachineType: string;
  /** Built by the composition root (`bootstrap.ts`). */
  storage: StateMachineStorage;
  hooks?: StateMachineRuntimeHooks;
  /**
   * **The** transition computer. Production passes the document computer wired to the published estate
   * (`createDocumentTransitionComputer({ store, resolver })`, `composition/runtime.ts`); tests may pass another
   * implementation of the same port. Required on purpose: "no computer" used to mean "the XState one", and that default is
   * what the cutover deleted. A `// @ts-expect-error` call below keeps this true.
   */
  computer: TransitionComputer;
  /**
   * Which definition version a new instance may pin (L31 round 2, P1-4; **required** since round 3). Composition answers it
   * from the same version map the transition path uses. Optional here would have been the same hole the computer had: a
   * composition that forgets it silently starts on the head definition row, which is the defect the pin exists to close. The
   * engine keeps it optional for its own fakes; the domain does not.
   */
  startPin: StateMachineStartPin;
  tenantSettings: Pick<TenantSettingsService, "get">;
  /** Shared opaque-cursor codec for the runtime list/search surfaces; absent uses env lazily. */
  cursorCodec?: CursorCodec;
}

export function createRuntimeDomain(deps: RuntimeDomainDeps) {
  const storage = deps.storage;
  const engine = createStateMachineRuntime(storage, deps.hooks ?? {}, {
    computer: deps.computer,
    startPin: deps.startPin,
    ...(deps.cursorCodec ? { cursorCodec: deps.cursorCodec } : {}),
  });

  const routes = createRuntimeRoutes(engine, deps.tenantSettings, deps.cartStateMachineType, {
    ...(deps.cursorCodec ? { cursorCodec: deps.cursorCodec } : {}),
  });
  /**
   * Republisher for committed-but-undelivered transitions. Not started here: the caller decides,
   * because it should run wherever background work runs (and must be stopped on shutdown).
   */
  const relay = createTransitionRelay(storage);
  return { storage, engine, routes, relay };
}
