import type { CommerceStaticContribution } from "@noname/verticals/commerce";
import type { TenantSettingsService } from "../../kernel/documents/ports";
import { createMachineEngine, type MachineEngineHooks, registerGuard } from "./engine";
import { createMachineRoutes } from "./http/api";
import type { Guard, MachineStorage } from "./ports";
import { type TransitionComputer, xstateTransitionComputer } from "./transition-computer";
import { createTransitionRelay } from "./transition-relay";
import type { TransitionShadow } from "./transition-shadow";

export interface MachineDomainDeps {
  /** The vertical's contribution, from the composition root (VER-04): guards and the cart's identity come from this one value. */
  commerce: CommerceStaticContribution;
  /** Built by the composition root (`bootstrap.ts`). */
  storage: MachineStorage;
  /**
   * Guard **overrides**, for a test or a second vertical. Absent (the production case) registers the contribution's own
   * guards — see the registration below for why that is not optional.
   */
  guards?: Record<string, Guard>;
  hooks?: MachineEngineHooks;
  /**
   * The transition computer. Defaults to the XState one, which is what production runs until the cutover;
   * the cutover substitutes a computer that executes the translated workflow document, and every
   * orchestration behaviour around it (log, CAS, publish, relay marker, projection, replay) is unchanged.
   */
  computer?: TransitionComputer;
  /**
   * The shadow (RFC-WORKFLOW-006 §7 step 4, L30). Composition builds it from the flag; present means every transition is
   * also computed through the document computer and compared, and nothing else changes. Forwarded rather than decided
   * here: the domain must not read the environment.
   */
  shadow?: TransitionShadow;
  tenantSettings: Pick<TenantSettingsService, "get">;
}

export function createMachineDomain(deps: MachineDomainDeps) {
  const storage = deps.storage;
  const engine = createMachineEngine(storage, deps.hooks ?? {}, {
    computer: deps.computer ?? xstateTransitionComputer,
    ...(deps.shadow ? { shadow: deps.shadow } : {}),
  });

  // **The guards are the contribution's**, and that is a fix, not a tidy-up (L30, found while shadowing the money path).
  //
  // This used to be `if (deps.guards)`: an optional override that composition passed `commerceStatic.guards` to until commit
  // `52abc684` ("every commerce wiring reads the vertical's manifest") rewrote the bootstrap call and dropped the line. From
  // then on production registered **no** guard: `xstateTransitionComputer` reads an absent guard as `false`
  // (`transition-computer.ts` — it fails closed), so every `PAYMENT_SUCCEEDED` transition was rejected as "not allowed" and
  // nothing failed, because a refusal is a legal answer. The shadow found it: the document computer agreed with the
  // definition and disagreed with the live path on the guarded transition.
  //
  // The root-cause fix is to stop having two places that must agree: the domain is handed the vertical's contribution, so it
  // registers the guards in it. A composition root cannot forget what it does not have to wire, and `guards` stays for a
  // test or a second vertical to override.
  const guards = deps.guards ?? deps.commerce.guards;
  for (const [name, guard] of Object.entries(guards ?? {})) {
    registerGuard(name, guard);
  }

  const routes = createMachineRoutes(engine, deps.tenantSettings, deps.commerce.cart.machineName);
  /**
   * Republisher for committed-but-undelivered transitions. Not started here: the caller decides,
   * because it should run wherever background work runs (and must be stopped on shutdown).
   */
  const relay = createTransitionRelay(storage);
  return { storage, engine, routes, relay };
}
