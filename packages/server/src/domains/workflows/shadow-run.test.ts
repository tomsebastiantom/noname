import { cartMachineDefinition } from "@noname/verticals/commerce/machines";
import { describe, expect, it } from "vitest";
import { createDocumentTransitionComputer } from "./document-computer";
import { createMachineDocumentResolver } from "./machine-version-map";
import { createMemoryWorkflowStore } from "./memory-store";
import { SHADOW_RUN_MARKER, type WorkflowRunStore } from "./ports";
import { createWorkflowService } from "./service";
import { translateMachineDefinition } from "./translate";
import { COMMERCE_GUARD_TRANSLATIONS } from "./translate-test-helpers";

/**
 * The **shadow-run stamp** (L30 round 2, P1-12 and the P2 that came with it).
 *
 * A shadow window writes a real run per transition (~14.8 rows+events all in — that is the cost being measured), and those
 * runs are nobody's history. Three things must hold, and each is a bug without the marker:
 *
 * 1. **the sweep never drives one** — a crashed shadow run must not be reclaimed and re-advanced through production ports,
 *    where a `send` would fire for a comparison;
 * 2. **retention can retire them on their own schedule** — `purgeShadowRuns` deletes only stamped runs, so a migration's
 *    measurement cannot be confused with a user's history being purged;
 * 3. **the cutover's runs are not stamped** — at the cutover the document *is* production history, so the computer's stamp is
 *    opt-in (`stamp`) and only the shadow wiring passes it.
 */

const ORG = "org-shadow-runs";

async function publishedCart() {
  const store = createMemoryWorkflowStore();
  const service = createWorkflowService({ store, ports: {} });
  const translated = translateMachineDefinition(cartMachineDefinition, {
    guards: COMMERCE_GUARD_TRANSLATIONS,
  });
  for (const document of translated.documents) {
    const drafted = await service.createDraft(
      ORG,
      { kind: "human", id: "l30-test" },
      document.document,
    );
    if (!drafted.ok) throw new Error(drafted.error);
    const published = await service.publish(
      ORG,
      { kind: "human", id: "l30-test" },
      drafted.value.id,
    );
    if (!published.ok) throw new Error(published.error);
  }
  const resolver = createMachineDocumentResolver({
    sources: {
      async listDefinitionVersions() {
        return {
          rows: [{ orgId: ORG, name: "cart", version: 1, definition: cartMachineDefinition }],
          truncated: false,
        };
      },
    },
    workflowDefinitions: store,
    guards: COMMERCE_GUARD_TRANSLATIONS,
    ttlMs: 0,
    missRefreshMs: 0,
  });
  return { store, resolver };
}

const input = {
  orgId: ORG,
  instanceId: "11111111-1111-4111-8111-111111111111",
  expectedRevision: 1,
  definition: cartMachineDefinition,
  currentState: "active",
  context: { total: 10 },
  event: "checkout",
  params: { email: "a@b.test" },
  occurrenceKey: "11111111-1111-4111-8111-111111111111:1",
};

async function seededRun(store: WorkflowRunStore, status: "done" | "running", stamped: boolean) {
  const created = await store.createRun({
    orgId: ORG,
    definitionId: "11111111-1111-4111-8111-111111111111",
    name: "seeded",
    version: 1,
    driver: "durable",
    currentStep: "pause",
    input: stamped ? { [SHADOW_RUN_MARKER]: "machine-shadow" } : {},
  });
  await store.saveRun({ ...created, status, finishedAt: status === "done" ? new Date(0) : null });
  return created;
}

describe("a shadow run is stamped and the stamp is what the store keys on", () => {
  it("the shadow computer stamps the run it creates; the cutover computer does not", async () => {
    const { store, resolver } = await publishedCart();
    const shadowComputer = createDocumentTransitionComputer({
      store,
      resolver,
      stamp: { [SHADOW_RUN_MARKER]: "machine-shadow" },
    });
    await shadowComputer.compute(input);
    const afterShadow = await store.listRuns(ORG, { limit: 10, offset: 0 });
    const shadowRun = await store.getRun(ORG, afterShadow.runs[0]?.id ?? "");
    expect(shadowRun?.input[SHADOW_RUN_MARKER]).toBe("machine-shadow");

    // The same computer without a stamp: the cutover's shape, where a run is production history.
    const cutoverComputer = createDocumentTransitionComputer({ store, resolver });
    await cutoverComputer.compute({
      ...input,
      expectedRevision: 2,
      occurrenceKey: `${input.instanceId}:2`,
    });
    const after = await store.listRuns(ORG, { limit: 10, offset: 0 });
    const unstamped = (
      await Promise.all(after.runs.map((run) => store.getRun(ORG, run.id)))
    ).filter((run) => run && !(SHADOW_RUN_MARKER in run.input));
    expect(unstamped).toHaveLength(1);
  });

  it("excludes stamped runs from the due queue, the claim and the lease reclaim", async () => {
    const store = createMemoryWorkflowStore();
    const live = await seededRun(store, "running", false);
    const shadow = await seededRun(store, "running", true);
    // Both are `running` with no lease: the memory adapter treats that as a crashed writer.
    const reclaimed = await store.reclaimExpiredLeases(new Date(Date.now() + 60_000));
    expect(reclaimed).toBe(1);
    const runs = await store.listRuns(ORG, { limit: 10, offset: 0 });
    const byId = new Map(runs.runs.map((run) => [run.id, run]));
    expect(byId.get(live.id)?.status).toBe("waiting");
    // The shadow run stays exactly where its crashed writer left it: nothing may re-drive it.
    expect(byId.get(shadow.id)?.status).toBe("running");

    // And once due, only the live run is due/claimable.
    const due = await store.listDueRuns(new Date(Date.now() + 120_000), 10);
    expect(due.map((run) => run.id)).toEqual([live.id]);
    const claimed = await store.claimDueRuns(new Date(Date.now() + 120_000), 10, 60_000);
    expect(claimed.map((run) => run.id)).toEqual([live.id]);
  });

  it("purges stamped terminal runs only, on its own retention", async () => {
    const store = createMemoryWorkflowStore();
    await seededRun(store, "done", false);
    await seededRun(store, "done", true);
    const before = await store.listRuns(ORG, { limit: 10, offset: 0 });
    expect(before.total).toBe(2);

    const purged = await store.purgeShadowRuns(new Date(Date.now() + 60_000), 100);
    expect(purged.runs).toBe(1);
    const after = await store.listRuns(ORG, { limit: 10, offset: 0 });
    expect(after.total).toBe(1);
    const survivor = await store.getRun(ORG, after.runs[0]?.id ?? "");
    expect(SHADOW_RUN_MARKER in (survivor?.input ?? {})).toBe(false);

    // The service method is the operator's entry point and defaults to a shorter window than history retention.
    const service = createWorkflowService({ store, ports: {} });
    const result = await service.purgeShadowRuns(7, 100);
    expect(result.cutoff).toBeTruthy();
  });
});
