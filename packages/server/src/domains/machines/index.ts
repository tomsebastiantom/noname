import type { CommerceStaticContribution } from "@noname/verticals/commerce";
import type { TenantSettingsService } from "../../kernel/documents/ports";
import { createMachineEngine, type MachineEngineHooks } from "./engine";
import { ensureGuards, registeredGuardNames } from "./guard-registry";
import { createMachineRoutes } from "./http/api";
import type { Guard, MachineStorage } from "./ports";
import { xstateTransitionComputer } from "./transition-computer";
import type { TransitionComputer } from "./transition-port";

import { createTransitionRelay } from "./transition-relay";
import type { TransitionShadow } from "./transition-shadow";

export interface MachineDomainDeps {
  /** The vertical's contribution, from the composition root (VER-04): guards and the cart's identity come from this one value. */
  commerce: CommerceStaticContribution;
  /** Built by the composition root (`bootstrap.ts`). */
  storage: MachineStorage;
  /**
   * Guard **additions** for a test or a second vertical, merged over the contribution's (L30 round 2, P1-6).
   *
   * They used to *replace* the contribution's set, so supplying one guard silently unregistered commerce's — the same class
   * of failure as the P0 this lane fixed, one layer down. They are merged now, by name, and a name already claimed keeps its
   * first predicate (`guard-registry.ts` explains why that is a refusal, not an overwrite).
   */
  guardAdditions?: Record<string, Guard>;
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
  // then on production registered **no** guard: the computer reads an absent guard as `false`
  // (`guard-registry.ts` — it fails closed), so every `PAYMENT_SUCCEEDED` transition was rejected as "not allowed" and
  // nothing failed, because a refusal is a legal answer. The shadow found it: the document computer agreed with the
  // definition and disagreed with the live path on the guarded transition.
  //
  // Round 2 made the registration **idempotent** (P1-5) and **additive** (P1-6): a second `createMachineDomain` call in one
  // process skips names already claimed instead of re-registering fresh closures (which the registry's VER-05 rule would
  // refuse — boot re-entry must not fail spuriously), and additions are merged over the contribution's rather than replacing
  // them (which is how one caller could silently unregister commerce's guards).
  const guardSet = { ...(deps.commerce.guards ?? {}), ...(deps.guardAdditions ?? {}) };
  ensureGuards(guardSet, (name, reason) => {
    // Never silent: the skip is the whole difference between "idempotent" and "two rules fought and one vanished".
    console.warn(
      `[machines] guard "${name}" not re-registered (${reason}); the registered predicate stays in effect ` +
        `(registered: ${registeredGuardNames().join(", ") || "none"})`,
    );
  });

  const routes = createMachineRoutes(engine, deps.tenantSettings, deps.commerce.cart.machineName);
  /**
   * Republisher for committed-but-undelivered transitions. Not started here: the caller decides,
   * because it should run wherever background work runs (and must be stopped on shutdown).
   */
  const relay = createTransitionRelay(storage);
  return { storage, engine, routes, relay };
}
