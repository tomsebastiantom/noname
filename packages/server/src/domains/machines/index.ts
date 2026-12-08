import type { CommerceStaticContribution } from "@noname/verticals/commerce";
import type { TenantSettingsService } from "../../kernel/documents/ports";
import { createMachineEngine, type MachineEngineHooks, registerGuard } from "./engine";
import { createMachineRoutes } from "./http/api";
import type { Guard, MachineStorage } from "./ports";
import {
  type TransitionComputer,
  xstateTransitionComputer,
} from "./transition-computer";
import { createTransitionRelay } from "./transition-relay";

export interface MachineDomainDeps {
  /** The vertical's contribution, from the composition root (VER-04): guards and the cart's identity come from this one value. */
  commerce: CommerceStaticContribution;
  /** Built by the composition root (`bootstrap.ts`). */
  storage: MachineStorage;
  guards?: Record<string, Guard>;
  hooks?: MachineEngineHooks;
  /**
   * The transition computer. Defaults to the XState one, which is what production runs until the cutover;
   * the cutover substitutes a computer that executes the translated workflow document, and every
   * orchestration behaviour around it (log, CAS, publish, relay marker, projection, replay) is unchanged.
   */
  computer?: TransitionComputer;
  tenantSettings: Pick<TenantSettingsService, "get">;
}

export function createMachineDomain(deps: MachineDomainDeps) {
  const storage = deps.storage;
  const engine = createMachineEngine(storage, deps.hooks ?? {}, {
    computer: deps.computer ?? xstateTransitionComputer,
  });

  if (deps.guards) {
    for (const [name, guard] of Object.entries(deps.guards)) {
      registerGuard(name, guard);
    }
  }

  const routes = createMachineRoutes(engine, deps.tenantSettings, deps.commerce.cart.machineName);
  /**
   * Republisher for committed-but-undelivered transitions. Not started here: the caller decides,
   * because it should run wherever background work runs (and must be stopped on shutdown).
   */
  const relay = createTransitionRelay(storage);
  return { storage, engine, routes, relay };
}
