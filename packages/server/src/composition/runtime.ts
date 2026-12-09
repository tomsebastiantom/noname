import type { CommerceStaticContribution } from "@noname/verticals/commerce";
import { createRuntimeDomain } from "../domains/runtime";
import {
  createAggregateInstancePinnedCounter,
  createAggregateTypeVersionReader,
  createPostgresAggregateStorage,
} from "../domains/runtime/adapters/postgres";
import type { AggregateRuntimeHooks } from "../domains/runtime/engine";
import { createAggregateStartPin } from "../domains/runtime/start-pin";
import {
  createAggregateTypeDocumentResolver,
  createAggregateTypeRetirementBlastRadius,
} from "../domains/workflows/aggregate-type-version-map";
import { createDocumentTransitionComputer } from "../domains/workflows/document-computer";
import type { WorkflowRunStore } from "../domains/workflows/ports";
import { createWorkflowPostgresStore } from "../domains/workflows/store";
import type { Database } from "../drizzle";
import { COMMERCE_GUARD_TRANSLATIONS } from "../guard-translations";
import type { TenantSettingsService } from "../kernel/documents/ports";

/**
 * The runtime composition, out of `bootstrap.ts` — the extraction `bootstrap-size.test.ts` was owed since A5b (D-012).
 *
 * It is one object because the cutover's three facts must agree with each other, and separating them is how they drift:
 *
 * 1. **the store** — `createWorkflowPostgresStore(db)`, shared with the workflows domain (one pool, one row set);
 * 2. **the map** — `createAggregateTypeDocumentResolver` over the definition-version reader: `(aggregate, version, event)` →
 *    **published** `definitionId`. It answers the transition pin and the start pin, so a new instance and its next event can
 *    never disagree about which version is live;
 * 3. **the retirement blast radius** — `createAggregateTypeRetirementBlastRadius` over the pinned-instance counter. Without it the
 *    workflows service answers "not measured" when an operator archives a document that live carts are pinned to (review
 *    P1-5); with it the retire answer names the aggregate versions and how many live instances each would strand.
 *
 * What it deliberately does not own: the projection hook (composition builds it from the commerce/audience/analytics/
 * notification domains and passes it in) and the tenant settings (a documents-domain port). Passing them keeps this a pure
 * function of the database plus two values.
 */
export interface RuntimeCompositionDeps {
  db: Database;
  tenantSettings: Pick<TenantSettingsService, "get">;
  /** The vertical's contribution (VER-04): the cart's identity comes from this one value. */
  commerce: CommerceStaticContribution;
  /** The post-commit projection pipeline (`routes/transition-hook.ts`'s `createTransitionHook`). */
  onTransitionComplete?: NonNullable<AggregateRuntimeHooks["onTransitionComplete"]>;
}

export function createRuntimeComposition(deps: RuntimeCompositionDeps) {
  const workflowStore: WorkflowRunStore = createWorkflowPostgresStore(deps.db);
  const sources = createAggregateTypeVersionReader(deps.db);
  const resolver = createAggregateTypeDocumentResolver({
    sources,
    workflowDefinitions: workflowStore,
    guards: COMMERCE_GUARD_TRANSLATIONS,
  });

  const runtime = createRuntimeDomain({
    storage: createPostgresAggregateStorage(deps.db),
    tenantSettings: deps.tenantSettings,
    cartAggregateType: deps.commerce.cart.aggregateType,
    computer: createDocumentTransitionComputer({ store: workflowStore, resolver }),
    startPin: createAggregateStartPin(resolver),
    ...(deps.onTransitionComplete
      ? { hooks: { onTransitionComplete: deps.onTransitionComplete } }
      : {}),
  });

  // The retire answer's missing half: which aggregate versions a document serves, and how many live instances are pinned.
  const aggregateInstances = createAggregateTypeRetirementBlastRadius({
    sources,
    workflowDefinitions: workflowStore,
    guards: COMMERCE_GUARD_TRANSLATIONS,
    instances: createAggregateInstancePinnedCounter(deps.db),
  });

  return { runtime, workflowStore, aggregateInstances };
}
