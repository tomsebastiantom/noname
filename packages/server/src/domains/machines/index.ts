import type { CommerceStaticContribution } from "@noname/verticals/commerce";
import type { TenantSettingsService } from "../../kernel/documents/ports";
import { createMachineEngine, type MachineEngineHooks } from "./engine";
import { createMachineRoutes } from "./http/api";
import type { MachineStorage } from "./ports";
import type { MachineStartPin } from "./start-pin";
import type { TransitionComputer } from "./transition-port";
import { createTransitionRelay } from "./transition-relay";

/**
 * Compile-time gate: **`computer` is required** (L31 round 2, review P2).
 *
 * Restoring a default computer (`computer ?? xstateTransitionComputer`, or any other fallback) makes the call below
 * typecheck, the `@ts-expect-error` becomes unused, and `pnpm typecheck` fails — which is the reminder that the cutover's
 * "no fallback" rule is enforced by the type, not by a comment. Never called; the body exists to be typechecked.
 */
function assertComputerIsRequired(): void {
  // @ts-expect-error - `computer` is required: removing this error means a default computer came back.
  createMachineDomain({
    storage: null as never,
    commerce: null as never,
    tenantSettings: null as never,
  });
}
void assertComputerIsRequired;

/**
 * The machines domain, after the cutover (RFC-WORKFLOW-006 §7 steps 5–6, L31).
 *
 * It is now **three things**: the instance store and its CAS (still the system of record for carts — the end-state
 * decision keeps the tables), the **orchestrator** that runs every transition through a `TransitionComputer`, and the HTTP
 * routes over them. It no longer contains a transition computer itself: composition injects the document computer
 * (`createDocumentTransitionComputer`), which executes the machine's published workflow document, so the definition this
 * domain loads is an input to validation and to the `(name, version, event)` pin — not the program.
 *
 * Three surfaces are gone with the XState path, deliberately leaving no fallback:
 *
 * 1. the **default computer** — `computer` is required, so a composition that forgets it does not boot instead of quietly
 *    running the old engine;
 * 2. the **shadow** — the comparison it ran is the evidence the cutover was gated on (`A5b-PUBLISH-SHADOW-MEASURE.md`),
 *    and the commit that cut over removed it in the same change (RFC §7 step 4's rollback note: a shadow that outlives the
 *    cutover keeps the dependency the deletion exists to remove);
 * 3. the **guard registry** — see `machine-definition.ts` and the ledger: after the cutover the guard is data in the
 *    published document (the translator ships the declared equivalence as a workflow condition), so a server-side registry
 *    that nothing evaluates would be a second source of truth for the payment rule.
 */
export interface MachineDomainDeps {
  /** The vertical's contribution, from the composition root (VER-04): the cart's identity comes from this one value. */
  commerce: CommerceStaticContribution;
  /** Built by the composition root (`bootstrap.ts`). */
  storage: MachineStorage;
  hooks?: MachineEngineHooks;
  /**
   * **The** transition computer. Production passes the document computer wired to the published estate
   * (`createDocumentTransitionComputer({ store, resolver })`, `composition/machines.ts`); tests may pass another
   * implementation of the same port. Required on purpose: "no computer" used to mean "the XState one", and that default is
   * what the cutover deleted. A `// @ts-expect-error` call below keeps this true.
   */
  computer: TransitionComputer;
  /**
   * Which definition version a new instance may pin (L31 round 2, P1-4). Composition answers it from the same version map the
   * transition path uses; absent is the pre-cutover "start on the head row" behaviour, kept for test doubles only.
   */
  startPin?: MachineStartPin;
  tenantSettings: Pick<TenantSettingsService, "get">;
}

export function createMachineDomain(deps: MachineDomainDeps) {
  const storage = deps.storage;
  const engine = createMachineEngine(storage, deps.hooks ?? {}, {
    computer: deps.computer,
    ...(deps.startPin ? { startPin: deps.startPin } : {}),
  });

  const routes = createMachineRoutes(engine, deps.tenantSettings, deps.commerce.cart.machineName);
  /**
   * Republisher for committed-but-undelivered transitions. Not started here: the caller decides,
   * because it should run wherever background work runs (and must be stopped on shutdown).
   */
  const relay = createTransitionRelay(storage);
  return { storage, engine, routes, relay };
}
