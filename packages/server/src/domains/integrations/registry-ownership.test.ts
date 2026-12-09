import { describe, expect, it } from "vitest";
import { createProviderEventRegistry } from "./provider-events";

/**
 * VER-05: the provider-event registry was a plain map (`registry.set(...)`), so two verticals claiming the same provider
 * event overwrote each other silently. Which one ran depended on registration order, and nothing said so.
 *
 * Re-registering the **same** implementation stays a no-op: bootstrap and tests may run registration twice. A different
 * implementation claiming the same name is the collision, and it is typed (`ConflictError`) so the taxonomy ratchet sees a
 * domain error rather than a raw `Error`.
 *
 * The aggregate-guard half of this file is **gone with the guard registry** (L31, RFC-WORKFLOW-006 §7 step 6.1): the guard a
 * aggregate transition evaluates is a condition inside the instance's published workflow document, so there is no
 * process-global guard map left to collide on. The predicate itself survives as the equivalence oracle in
 * `verticals/commerce/aggregate-types/guard-equivalence.test.ts`.
 */
function mapping(eventType: string, normalize: () => null = () => null) {
  return { integrationId: "commerce", eventType, normalize } as never;
}

describe("provider event registry", () => {
  it("refuses a different handler for the same key", () => {
    const registry = createProviderEventRegistry([mapping("order.created")]);

    expect(() => registry.register(mapping("order.created", () => null))).toThrow(
      /already registered/,
    );
  });

  it("treats the same registration twice as a no-op", () => {
    const first = mapping("order.created");
    const registry = createProviderEventRegistry([first]);

    expect(() => registry.register(first)).not.toThrow();
  });

  it("accepts a different event type for the same integration", () => {
    const registry = createProviderEventRegistry([mapping("order.created")]);

    expect(() => registry.register(mapping("order.paid"))).not.toThrow();
  });

  it("names the key in the refusal, so the collision is diagnosable", () => {
    const registry = createProviderEventRegistry([mapping("order.created")]);

    expect(() => registry.register(mapping("order.created", () => null))).toThrow(
      /commerce\/order\.created/,
    );
  });
});
