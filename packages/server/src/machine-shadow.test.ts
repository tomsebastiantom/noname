import { createCommerceStaticContribution } from "@noname/verticals/commerce";
import { cartMachineDefinition } from "@noname/verticals/commerce/machines";
import { describe, expect, it } from "vitest";
import { createMachineEngine } from "./domains/machines/engine";
import { ensureGuards } from "./domains/machines/guard-registry";
import {
  createMemoryMachineStorage,
  seedMachineDefinitions,
} from "./domains/machines/memory-storage";
import { createMemoryWorkflowStore } from "./domains/workflows/memory-store";
import { SHADOW_RUN_MARKER } from "./domains/workflows/ports";
import { createWorkflowService } from "./domains/workflows/service";
import { COMMERCE_GUARD_TRANSLATIONS } from "./machine-migration";
import { createMachineShadow, machineShadowEnabled, machineShadowFromEnv } from "./machine-shadow";

/**
 * The shadow's **composition wiring** (L30 round 2, P2: "the bootstrap shadow branch is untested and the flag silently ignores
 * `true`").
 *
 * The branch used to live inline in `bootstrap.ts` behind `process.env.MACHINE_TRANSITION_SHADOW === "1"`, which meant two
 * things had no gate: that the wiring actually builds a working shadow, and that the flag's spelling means what an operator
 * thinks. Both live in `src/machine-shadow.ts` now, so both are testable with the same memory ports every other test uses —
 * and a flag that says `true` builds a shadow instead of silently doing nothing.
 */

const ORG = "org-machine-shadow-wiring";

/** Idempotent registration: this file builds the domain-independent path twice, and the registry refuses a second function. */
function registerCommerceGuards(): void {
  ensureGuards(createCommerceStaticContribution().guards);
}

async function publishedStore() {
  const store = createMemoryWorkflowStore();
  const service = createWorkflowService({ store, ports: {} });
  const { translateMachineDefinition } = await import("./domains/workflows/translate");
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
  const sources = {
    async listDefinitionVersions() {
      return {
        rows: [{ orgId: ORG, name: "cart", version: 1, definition: cartMachineDefinition }],
        truncated: false,
      };
    },
  };
  return { store, sources };
}

describe("the flag", () => {
  it("accepts the spellings an operator writes, and treats everything else as off (reporting the unknown)", () => {
    for (const value of ["1", "true", "TRUE", " on ", "yes"]) {
      expect(machineShadowEnabled(value)).toBe(true);
    }
    for (const value of [undefined, "", "0", "false", "off", "no"]) {
      expect(machineShadowEnabled(value)).toBe(false);
    }
    const unknown: string[] = [];
    expect(machineShadowEnabled("TRUE!", (value) => unknown.push(value))).toBe(false);
    expect(unknown).toEqual(["TRUE!"]);
  });
});

describe("the composition branch", () => {
  it("builds a working shadow when the flag is on, and stamps its runs", async () => {
    registerCommerceGuards();
    const { store, sources } = await publishedStore();
    const logs: string[] = [];
    const shadow = machineShadowFromEnv(
      { MACHINE_TRANSITION_SHADOW: "true" },
      { store, sources, workflowDefinitions: store, guards: COMMERCE_GUARD_TRANSLATIONS },
      { warn: (line) => logs.push(line) },
    );
    expect(shadow).toBeDefined();
    expect(logs.join("\n")).toContain("transition shadow ON");

    const storage = createMemoryMachineStorage();
    await seedMachineDefinitions(storage, ORG, [cartMachineDefinition]);
    const engine = createMachineEngine(storage, {}, { shadow });
    const cart = await engine.start(ORG, "cart", {
      checkoutAmount: 2500,
      checkoutCurrency: "CAD",
    });
    await engine.transition(ORG, cart.id, "checkout", { email: "a@b.test" });
    await shadow?.flush();

    expect(shadow?.counters().mismatch).toBe(0);
    expect(shadow?.counters().compared).toBe(1);
    // The run the shadow wrote is **stamped**: that marker is what keeps it out of the due-run sweep and lets
    // `purgeShadowRuns` retire it.
    const runs = await store.listRuns(ORG, { limit: 10, offset: 0 });
    expect(runs.total).toBe(1);
    const run = runs.runs[0];
    if (!run) throw new Error("the shadow must have written a run");
    const full = await store.getRun(ORG, run.id);
    expect(full?.input[SHADOW_RUN_MARKER]).toBe("machine-shadow");
  });

  it("builds nothing when the flag is off or unrecognised, and says why for an unrecognised value", async () => {
    const { store, sources } = await publishedStore();
    const deps = {
      store,
      sources,
      workflowDefinitions: store,
      guards: COMMERCE_GUARD_TRANSLATIONS,
    };
    const logs: string[] = [];
    expect(
      machineShadowFromEnv({ MACHINE_TRANSITION_SHADOW: "0" }, deps, { warn: (l) => logs.push(l) }),
    ).toBeUndefined();
    expect(logs).toEqual([]);

    expect(
      machineShadowFromEnv({ MACHINE_TRANSITION_SHADOW: "ture" }, deps, {
        warn: (l) => logs.push(l),
      }),
    ).toBeUndefined();
    expect(logs.join("\n")).toContain("not a recognised on/off value");
  });

  it("creates the shadow over the real ports without needing the flag (the wiring half)", async () => {
    registerCommerceGuards();
    const { store, sources } = await publishedStore();
    const shadow = createMachineShadow({
      store,
      sources,
      workflowDefinitions: store,
      guards: COMMERCE_GUARD_TRANSLATIONS,
    });
    const storage = createMemoryMachineStorage();
    await seedMachineDefinitions(storage, ORG, [cartMachineDefinition]);
    const engine = createMachineEngine(storage, {}, { shadow });
    const cart = await engine.start(ORG, "cart", {
      checkoutAmount: 2500,
      checkoutCurrency: "CAD",
    });
    await engine.transition(ORG, cart.id, "checkout", { email: "a@b.test" });
    await shadow.flush();
    expect(shadow.counters()).toMatchObject({ compared: 1, mismatch: 0, shadowFailure: 0 });
  });
});
