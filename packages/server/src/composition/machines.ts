import type { CommerceStaticContribution } from "@noname/verticals/commerce";
import { createMachineDomain } from "../domains/machines";
import {
  createMachineDefinitionVersionReader,
  createMachineInstancePinnedCounter,
  createPostgresMachineStorage,
} from "../domains/machines/adapters/postgres";
import type { MachineEngineHooks } from "../domains/machines/engine";
import { createMachineStartPin } from "../domains/machines/start-pin";
import { createDocumentTransitionComputer } from "../domains/workflows/document-computer";
import {
  createMachineDocumentResolver,
  createMachineRetirementBlastRadius,
} from "../domains/workflows/machine-version-map";
import type { WorkflowRunStore } from "../domains/workflows/ports";
import { createWorkflowPostgresStore } from "../domains/workflows/store";
import type { Database } from "../drizzle";
import type { TenantSettingsService } from "../kernel/documents/ports";
import { COMMERCE_GUARD_TRANSLATIONS } from "../machine-migration";

/**
 * The machines composition, out of `bootstrap.ts` — the extraction `bootstrap-size.test.ts` was owed since A5b (D-012).
 *
 * It is one object because the cutover's three facts must agree with each other, and separating them is how they drift:
 *
 * 1. **the store** — `createWorkflowPostgresStore(db)`, shared with the workflows domain (one pool, one row set);
 * 2. **the map** — `createMachineDocumentResolver` over the definition-version reader: `(machine, version, event)` →
 *    **published** `definitionId`. It answers the transition pin and the start pin, so a new instance and its next event can
 *    never disagree about which version is live;
 * 3. **the retirement blast radius** — `createMachineRetirementBlastRadius` over the pinned-instance counter. Without it the
 *    workflows service answers "not measured" when an operator archives a document that live carts are pinned to (review
 *    P1-5); with it the retire answer names the machine versions and how many live instances each would strand.
 *
 * What it deliberately does not own: the projection hook (composition builds it from the commerce/audience/analytics/
 * notification domains and passes it in) and the tenant settings (a documents-domain port). Passing them keeps this a pure
 * function of the database plus two values.
 */
export interface MachineCompositionDeps {
  db: Database;
  tenantSettings: Pick<TenantSettingsService, "get">;
  /** The vertical's contribution (VER-04): the cart's identity comes from this one value. */
  commerce: CommerceStaticContribution;
  /** The post-commit projection pipeline (`routes/machines.ts`'s `createTransitionHook`). */
  onTransitionComplete?: NonNullable<MachineEngineHooks["onTransitionComplete"]>;
}

export function createMachineComposition(deps: MachineCompositionDeps) {
  const workflowStore: WorkflowRunStore = createWorkflowPostgresStore(deps.db);
  const sources = createMachineDefinitionVersionReader(deps.db);
  const resolver = createMachineDocumentResolver({
    sources,
    workflowDefinitions: workflowStore,
    guards: COMMERCE_GUARD_TRANSLATIONS,
  });

  const machines = createMachineDomain({
    storage: createPostgresMachineStorage(deps.db),
    tenantSettings: deps.tenantSettings,
    commerce: deps.commerce,
    computer: createDocumentTransitionComputer({ store: workflowStore, resolver }),
    startPin: createMachineStartPin(resolver),
    ...(deps.onTransitionComplete
      ? { hooks: { onTransitionComplete: deps.onTransitionComplete } }
      : {}),
  });

  // The retire answer's missing half: which machine versions a document serves, and how many live instances are pinned.
  const machineInstances = createMachineRetirementBlastRadius({
    sources,
    workflowDefinitions: workflowStore,
    guards: COMMERCE_GUARD_TRANSLATIONS,
    instances: createMachineInstancePinnedCounter(deps.db),
  });

  return { machines, workflowStore, machineInstances };
}
