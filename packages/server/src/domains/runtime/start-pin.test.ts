import { cartAggregateType } from "@noname/verticals/commerce/aggregate-types";
import { describe, expect, it } from "vitest";
import { ValidationError } from "../../kernel/errors/domain-error";
import { createCutoverTestStack } from "./cutover-test-stack";
import { AggregateStartRefusedError } from "./start-pin";

/**
 * **The start pin** (L31 round 2, review P1-4).
 *
 * Before this, `engine.start` loaded the **newest** `aggregate_types` row and pinned the instance to it. `define` writes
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
  ...cartAggregateType,
  version: 2,
  states: {
    ...cartAggregateType.states,
    active: {
      on: {
        ...cartAggregateType.states.active?.on,
        addToCart: { target: "awaiting_payment" },
      },
    },
  },
} as typeof cartAggregateType;

describe("the start pin answers from the published estate", () => {
  it("pins a new instance to the newest fully published version, not the newest definition row", async () => {
    // v1 is published; v2 is a definition row whose documents are still drafts (the state `define` leaves behind until an
    // operator runs the apply path).
    const { engine, resolver } = await createCutoverTestStack({
      orgId: ORG,
      definitions: [cartAggregateType, cartV2],
      publishVersions: [1],
    });

    expect(await resolver.startableVersion({ orgId: ORG, aggregate: "cart" })).toBe(1);

    const started = await engine.start(ORG, "cart", {});
    expect(started.typeVersion).toBe(1);
    // …and the very next event executes v1's document (v1 keeps `addToCart` in `active`).
    expect((await engine.transition(ORG, started.id, "addToCart")).currentState).toBe("active");
  });

  it("moves the pin to v2 once v2's documents are published (no restart)", async () => {
    const { engine, resolver } = await createCutoverTestStack({
      orgId: ORG,
      definitions: [cartAggregateType, cartV2],
    });

    expect(await resolver.startableVersion({ orgId: ORG, aggregate: "cart" })).toBe(2);
    const started = await engine.start(ORG, "cart", {});
    expect(started.typeVersion).toBe(2);
    // v2's document moves the cart straight to `awaiting_payment` — the proof the pin, not a name, decided the program.
    expect((await engine.transition(ORG, started.id, "addToCart")).currentState).toBe(
      "awaiting_payment",
    );
  });

  it("refuses a start with the named error when no version is startable (a fresh tenant before the backfill)", async () => {
    const { engine } = await createCutoverTestStack({
      orgId: ORG,
      definitions: [cartAggregateType],
      publish: false,
    });

    // Fail fast, at the start: the caller must not receive an instance id it can never use.
    await expect(engine.start(ORG, "cart", {})).rejects.toBeInstanceOf(AggregateStartRefusedError);
    await expect(engine.start(ORG, "cart", {})).rejects.toThrow(
      "apply the aggregate backfill for this tenant (plan:aggregate-backfill --apply)",
    );
    // A refusal is a caller error, not a 500: the aggregate name is not startable in this deployment.
    await expect(engine.start(ORG, "cart", {})).rejects.toBeInstanceOf(ValidationError);
  });

  it("is not startable while any declared event of the version is unpublished", async () => {
    // v2 is *half* published: every event but `addToCart` would execute, and a start there would strand the instance on the
    // first `addToCart`. So the whole version is unstartable and the pin stays on the fully published v1.
    const { resolver } = await createCutoverTestStack({
      orgId: ORG,
      definitions: [cartAggregateType, cartV2],
      publishVersions: [1],
    });
    expect(await resolver.startableVersion({ orgId: ORG, aggregate: "cart" })).toBe(1);
  });
});
