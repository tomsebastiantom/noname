import type { CommerceStaticContribution } from "@noname/verticals/commerce";
import { createRuntimeDomain } from "../domains/runtime";
import {
  createPostgresStateMachineStorage,
  createStateMachineInstancePinnedCounter,
  createStateMachineVersionLifecycle,
  createStateMachineVersionReader,
} from "../domains/runtime/adapters/postgres";
import type { StateMachineRuntimeHooks } from "../domains/runtime/engine";
import { createRuntimePublishRoutes } from "../domains/runtime/http/routes/publish";
import { createStateMachineStartPin } from "../domains/runtime/start-pin";
import type { WorkflowDocumentAudit } from "../domains/workflows/definition-audit";
import { createDocumentInterpreter } from "../domains/workflows/document-interpreter";
import type { WorkflowRunStore } from "../domains/workflows/ports";
import { createWorkflowService } from "../domains/workflows/service";
import {
  createStateMachineDocumentResolver,
  createStateMachineRetirementBlastRadius,
} from "../domains/workflows/state-machine-version-map";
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
 * 2. **the map** — `createStateMachineDocumentResolver` over the definition-version reader: `(stateMachine, version, event)` →
 *    **published** `documentId`. It answers the transition pin and the start pin, so a new instance and its next event can
 *    never disagree about which version is live;
 * 3. **the retirement blast radius** — `createStateMachineRetirementBlastRadius` over the pinned-instance counter. Without it the
 *    workflows service answers "not measured" when an operator archives a document that live carts are pinned to (review
 *    P1-5); with it the retire answer names the state machine versions and how many live instances each would strand.
 *
 * It also **owns the publish action** (RFC-WORKFLOW-008 §4): publishing a state machine version is what compiles that
 * version's documents, so the route is attached to the runtime surface here with the one shared workflow store and the
 * normal RFC-005 service (`createWorkflowService`) — no second writer beside it, no seed-side compile step.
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
  /** The same evidence seam the workflows domain uses; absent, generated lifecycle acts are unaudited. */
  documentAudit?: WorkflowDocumentAudit;
  /** The post-commit projection pipeline (`routes/transition-hook.ts`'s `createTransitionHook`). */
  onTransitionComplete?: NonNullable<StateMachineRuntimeHooks["onTransitionComplete"]>;
}

export function createRuntimeComposition(deps: RuntimeCompositionDeps) {
  const workflowStore: WorkflowRunStore = createWorkflowPostgresStore(deps.db);
  const sources = createStateMachineVersionReader(deps.db);
  const resolver = createStateMachineDocumentResolver({
    sources,
    workflowDocuments: workflowStore,
    guards: COMMERCE_GUARD_TRANSLATIONS,
  });

  const runtime = createRuntimeDomain({
    storage: createPostgresStateMachineStorage(deps.db),
    tenantSettings: deps.tenantSettings,
    cartStateMachineType: deps.commerce.cart.stateMachine,
    computer: createDocumentInterpreter({ store: workflowStore, resolver }),
    startPin: createStateMachineStartPin(resolver),
    ...(deps.onTransitionComplete
      ? { hooks: { onTransitionComplete: deps.onTransitionComplete } }
      : {}),
  });

  // The retire answer's missing half: which state machine versions a document serves, and how many live instances are pinned.
  const stateMachineInstances = createStateMachineRetirementBlastRadius({
    sources,
    workflowDocuments: workflowStore,
    guards: COMMERCE_GUARD_TRANSLATIONS,
    instances: createStateMachineInstancePinnedCounter(deps.db),
  });

  // **Publishing a state machine version compiles it** (RFC-WORKFLOW-008 §4). The route joins the runtime surface rather
  // than the workflows surface because it is a runtime-definition write (`POST /api/runtime/definitions/:name/publish`),
  // and it is attached here, in the domain's composition, so the composition root keeps one mount per domain. The
  // workflow service is the normal RFC-005 lifecycle (`createWorkflowService`), sharing the runtime's single store — the
  // publish path writes documents through the same rows the transition map reads.
  runtime.routes.route(
    "/",
    createRuntimePublishRoutes({
      versions: createStateMachineVersionLifecycle(deps.db),
      documents: workflowStore,
      service: createWorkflowService({
        store: workflowStore,
        ports: {},
        ...(deps.documentAudit ? { documentAudit: deps.documentAudit } : {}),
      }),
      guards: COMMERCE_GUARD_TRANSLATIONS,
    }),
  );

  return { runtime, workflowStore, stateMachineInstances };
}
