#!/usr/bin/env tsx
/**
 * RFC-WORKFLOW-006 §7 step 4 / RFC-WORKFLOW-001 §6 — the **shadow measurement**, over an in-memory stack.
 *
 * What it does, in the order the migration order requires:
 *
 * 1. plans the backfill for the seeded commerce machines and **publishes** the documents through the definition service
 *    (the apply path, so the measurement runs against documents an operator would really have);
 * 2. pins them per `(machine version, event)` with `createMachineDocumentResolver` (the map, not a name lookup);
 * 3. drives a representative commerce sequence through the **real** engine with the shadow attached;
 * 4. prints p95 latency, write amplification and the mismatch count, and exits with the budget gate as its code.
 *
 * **It needs no database.** The stores are the in-memory ports the repo ships, so the numbers are reproducible here and in
 * `machine-shadow.test.ts`. The deployment's numbers need the same harness over the Postgres store (see
 * `docs/2026-12-08/A5b-PUBLISH-SHADOW-MEASURE.md`, "the numbers you still owe").
 *
 * Exit contract: `0` = every gate passed (mismatch 0, p95 ≤ ceiling, writes ≤ budget, one run per occurrence);
 * `1` = a gate failed; `2` = the harness could not run (a plan/publish failure).
 *
 * Usage:
 *   pnpm --dir packages/server measure:machine-shadow            # 20 repetitions (100 transitions)
 *   SHADOW_REPETITIONS=200 pnpm --dir packages/server measure:machine-shadow
 */
import {
  cartMachineDefinition,
  inventoryMachineDefinition,
} from "@noname/verticals/commerce/machines";
import { createMachineEngine } from "../src/domains/machines/engine";
import { registerGuard } from "../src/domains/machines/engine";
import { createMemoryMachineStorage, seedMachineDefinitions } from "../src/domains/machines/memory-storage";
import { applyBackfillPlan } from "../src/domains/workflows/backfill-apply";
import { planBackfillOverStores } from "../src/domains/workflows/backfill-plan";
import { createMachineDocumentResolver } from "../src/domains/workflows/machine-version-map";
import { createMemoryWorkflowStore } from "../src/domains/workflows/memory-store";
import { createWorkflowService } from "../src/domains/workflows/service";
import { formatShadowMeasure, measureMachineShadow } from "../src/domains/workflows/shadow-measure";
import { COMMERCE_GUARD_TRANSLATIONS } from "../src/machine-migration";
import { createCommerceStaticContribution } from "@noname/verticals/commerce";

const ORG = "org-shadow-measure";
const OPERATOR = { kind: "human" as const, id: "shadow-measure-harness" };

// The live computer evaluates the vertical's predicates: without their registration a guarded transition is refused (fails
// closed), which would make the money path measure a disagreement production caused.
for (const [name, guard] of Object.entries(createCommerceStaticContribution().guards)) {
  registerGuard(name, guard);
}

const definitions = [cartMachineDefinition, inventoryMachineDefinition];
const sources = {
  async listDefinitionVersions() {
    return {
      rows: definitions.map((definition) => ({
        orgId: ORG,
        name: definition.name,
        version: definition.version ?? 1,
        definition,
      })),
      truncated: false,
    };
  },
};

const store = createMemoryWorkflowStore();
const service = createWorkflowService({ store, ports: {} });
const plan = await planBackfillOverStores(
  { sources, targets: store, guards: COMMERCE_GUARD_TRANSLATIONS },
  [ORG],
);
const applied = await applyBackfillPlan({ result: plan, service, actor: OPERATOR });
if (!applied.ok) {
  console.error(`No measurement: the backfill apply was refused — ${applied.reason}`);
  process.exit(2);
}
console.log(
  `Published ${applied.counts.published} documents (${applied.counts.authored} authored) for ${plan.plan.documents.length} planned.`,
);

const resolver = createMachineDocumentResolver({
  sources,
  workflowDefinitions: store,
  guards: COMMERCE_GUARD_TRANSLATIONS,
  ttlMs: 0,
  missRefreshMs: 0,
});

const storage = createMemoryMachineStorage();
await seedMachineDefinitions(storage, ORG, definitions);

let summary: Awaited<ReturnType<typeof measureMachineShadow>>;
try {
  summary = await measureMachineShadow({
    orgId: ORG,
    store,
    resolver,
    createEngine: (shadow) => createMachineEngine(storage, {}, { shadow }),
    machines: definitions,
    // The edge sweep needs instances **in each source state** (an unhandled-event row is only reachable by seeding it), so the
    // harness takes one insert rather than a walk that the definitions may not allow.
    seedInstance: async (machine, state, context) => {
      const definition = definitions.find((entry) => entry.name === machine);
      if (!definition) throw new Error(`no machine definition named "${machine}" in the harness fixture`);
      return storage.createInstance(ORG, machine, state, context, definition.version ?? 1);
    },
    repetitions: Number(process.env.SHADOW_REPETITIONS ?? "20"),
    // The gated number is the cost a cutover adds to one request (one comparison in flight). `SHADOW_SETTLE=end` measures the
    // detached backlog instead — reported for context, never gated.
    settleEachTransition: process.env.SHADOW_SETTLE !== "end",
  });
} catch (error) {
  // A bad `SHADOW_REPETITIONS` is a usage error, not a failing budget: exit 2 so a CI that branches on the gate cannot read
  // "the harness refused to run" as "the migration is over budget".
  console.error(`No measurement: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(2);
}

for (const line of formatShadowMeasure(summary).split("\n")) console.log(line);
process.exit(summary.gates.ok ? 0 : 1);

