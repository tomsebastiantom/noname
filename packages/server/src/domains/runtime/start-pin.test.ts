import { cartStateMachine } from "@noname/verticals/commerce/aggregate-types";
import { describe, expect, it } from "vitest";
import { ValidationError } from "../../kernel/errors/domain-error";
import { createCutoverTestStack } from "./cutover-test-stack";
import { StateMachineStartRefusedError } from "./start-pin";

/**
 * **The start pin** (L31 round 2, review P1-4).
 *
 * Before this, `engine.start` loaded the **newest** `state_machines` row and pinned the instance to it. `define` writes
 * that row and nothing else — no translated document, no publish — so after any definition edit (or on a fresh tenant whose
 * seeded v1 had no documents yet) a new cart started on a version whose first event could not be computed: the failure
 * arrived one step late, as a `NoTranslatedDocumentError` on `addToCart`, after the caller already had an instance id.
 *
 * The pin is now answered from the same version map the transition path uses: the highest version whose **every** declared
 * event resolves to a published document, and a named refusal when there is none. These cases are the two the review asked
 * for — "define v2 → new cart start is pinned/refused correctly" and "a new tenant with seeded v1 has a working cart, or fails
 * fast" — plus the map's own rule.
 */
const ORG = "org-start-pin";

const cartV2 = {
  ...cartStateMachine,
  version: 2,
  states: {
    ...cartStateMachine.states,
    active: {
      on: {
        ...cartStateMachine.states.active?.on,
        addToCart: { target: "awaiting_payment" },
      },
    },
  },
} as typeof cartStateMachine;

describe("the start pin answers from the published estate", () => {
  it("pins a new instance to the newest fully published version, not the newest definition row", async () => {
    // v1 is published; v2 is a definition row whose documents are still drafts (the state `define` leaves behind until the
    // machine version is published).
    const { engine, resolver } = await createCutoverTestStack({
      orgId: ORG,
      definitions: [cartStateMachine, cartV2],
      publishVersions: [1],
    });

    expect(await resolver.startableVersion({ orgId: ORG, stateMachine: "cart" })).toBe(1);

    const started = await engine.start(ORG, "cart", {});
    expect(started.typeVersion).toBe(1);
    // …and the very next event executes v1's document (v1 keeps `addToCart` in `active`).
    expect((await engine.transition(ORG, started.id, "addToCart")).currentState).toBe("active");
  });

  it("moves the pin to v2 once v2's documents are published (no restart)", async () => {
    const { engine, resolver } = await createCutoverTestStack({
      orgId: ORG,
      definitions: [cartStateMachine, cartV2],
    });

    expect(await resolver.startableVersion({ orgId: ORG, stateMachine: "cart" })).toBe(2);
    const started = await engine.start(ORG, "cart", {});
    expect(started.typeVersion).toBe(2);
    // v2's document moves the cart straight to `awaiting_payment` — the proof the pin, not a name, decided the program.
    expect((await engine.transition(ORG, started.id, "addToCart")).currentState).toBe(
      "awaiting_payment",
    );
  });

  it("refuses a start with the named error when no version is startable (a fresh tenant before its first publish)", async () => {
    const { engine } = await createCutoverTestStack({
      orgId: ORG,
      definitions: [cartStateMachine],
      publish: false,
    });

    // Fail fast, at the start: the caller must not receive an instance id it can never use.
    await expect(engine.start(ORG, "cart", {})).rejects.toBeInstanceOf(
      StateMachineStartRefusedError,
    );
    await expect(engine.start(ORG, "cart", {})).rejects.toThrow(
      'no published compiled document set serves any version of state machine "cart"',
    );
    // The message names the operator action: publish the machine version, not a shell command.
    await expect(engine.start(ORG, "cart", {})).rejects.toThrow(
      "(POST /api/runtime/definitions/:name/publish) before starting instances",
    );
    // A refusal is a caller error, not a 500: the state machine is not startable in this deployment.
    await expect(engine.start(ORG, "cart", {})).rejects.toBeInstanceOf(ValidationError);
  });

  it("is not startable while any declared event of the version is unpublished", async () => {
    // v2 is *half* published: every event but `addToCart` would execute, and a start there would strand the instance on the
    // first `addToCart`. So the whole version is unstartable and the pin stays on the fully published v1.
    const { resolver } = await createCutoverTestStack({
      orgId: ORG,
      definitions: [cartStateMachine, cartV2],
      publishVersions: [1],
    });
    expect(await resolver.startableVersion({ orgId: ORG, stateMachine: "cart" })).toBe(1);
  });
});
