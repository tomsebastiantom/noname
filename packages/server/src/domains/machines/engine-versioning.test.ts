import { cartMachineDefinition } from "@noname/verticals/commerce/machines";
import { describe, expect, it } from "vitest";
import { ValidationError } from "../../kernel/errors/domain-error";
import { createCutoverTestStack } from "./cutover-test-stack";

/**
 * Version pinning, through the **production** computer: an instance keeps the definition version it started on, so its
 * transitions execute that version's published document even after a newer version is defined and published.
 *
 * This is RFC-WORKFLOW-006 §7 step 5's first prerequisite and the reason the resolver pins a `definitionId` instead of
 * resolving a document by name: `startRun` takes the newest startable version by name, so a v1 instance would silently run
 * v2's rules. The case used to be driven by the XState computer; after the cutover the observable difference is *which
 * document executes*, which is exactly what it asserts.
 */
const ORG = "org-engine-versioning";

/** v2 of cart: `addToCart` now moves the cart straight to `awaiting_payment` (a rule a v1 instance must not see). */
const cartV2 = {
  ...cartMachineDefinition,
  version: 2,
  states: {
    ...cartMachineDefinition.states,
    active: {
      on: {
        ...cartMachineDefinition.states.active?.on,
        addToCart: { target: "awaiting_payment" },
      },
    },
  },
} as typeof cartMachineDefinition;

describe("machine definition version pinning (through the document computer)", () => {
  it("keeps a live instance on its start version's document after a newer version is published", async () => {
    const { engine, storage } = await createCutoverTestStack({
      orgId: ORG,
      definitions: [cartMachineDefinition, cartV2],
    });

    // A **live** instance: it started while v1 was the head, so it is pinned to v1 (definition versions are data; the
    // cutover does not migrate instances — RFC-006 D7). A new instance starts on the newest version.
    const onV1 = await storage.createInstance(ORG, "cart", "active", {}, 1);
    const onV2 = await engine.start(ORG, "cart", {});
    expect(onV2.definitionVersion).toBe(2);

    // The same event, two versions, two documents: v1 keeps the cart in `active`, v2 moves it to `awaiting_payment`.
    expect((await engine.transition(ORG, onV1.id, "addToCart")).currentState).toBe("active");
    expect((await engine.transition(ORG, onV2.id, "addToCart")).currentState).toBe(
      "awaiting_payment",
    );

    // v2's `awaiting_payment` declares no `addToCart` edge, so the v2 instance refuses it; the v1 instance still takes its
    // own v1 edge afterwards — one instance's pin cannot leak into the other's computation.
    await expect(engine.transition(ORG, onV2.id, "addToCart")).rejects.toBeInstanceOf(
      ValidationError,
    );
    expect((await engine.transition(ORG, onV1.id, "addToCart")).currentState).toBe("active");
  });

  it("resolves a pin to the published document of that exact version, not the newest", async () => {
    // The resolver is the pin; assert it directly so a regression in the map is named here and not only felt through the
    // engine.
    const { resolver } = await createCutoverTestStack({
      orgId: ORG,
      definitions: [cartMachineDefinition, cartV2],
    });
    const v1 = await resolver.resolve({
      orgId: ORG,
      machine: "cart",
      machineVersion: 1,
      event: "addToCart",
    });
    const v2 = await resolver.resolve({
      orgId: ORG,
      machine: "cart",
      machineVersion: 2,
      event: "addToCart",
    });

    expect(v1?.workflowVersion).toBe(1);
    expect(v2?.workflowVersion).toBe(2);
    expect(v1?.definitionId).toBeTruthy();
    expect(v2?.definitionId).toBeTruthy();
    // A name-resolving lookup would answer the same document twice; the pin is an id, so these must differ.
    expect(v1?.definitionId).not.toBe(v2?.definitionId);
  });
});
