import { describe, expect, it } from "vitest";
import { registerGuard } from "../machines/engine";
import { createProviderEventRegistry } from "./provider-events";

/**
 * VER-05: both registries were plain maps — `registry.set(...)` and `guards.set(...)` — so two verticals claiming the same
 * provider event, or two modules claiming the same guard name, overwrote each other silently. Which one ran depended on
 * registration order, and nothing said so.
 *
 * Re-registering the **same** implementation stays a no-op: bootstrap and tests may run registration twice. A different
 * implementation claiming the same name is the collision, and it is typed (`ConflictError`) so the taxonomy ratchet sees a
 * domain error rather than a raw `Error`.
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

describe("machine guard registry", () => {
  it("refuses a different guard under an existing name", () => {
    registerGuard("ver05.test.guard", () => ({ ok: true }));

    // A second definition used to replace the first across every machine that referenced the name.
    expect(() => registerGuard("ver05.test.guard", () => ({ ok: false }))).toThrow(
      /already registered/,
    );
  });

  it("treats the same guard twice as a no-op", () => {
    const guard = () => ({ ok: true });
    registerGuard("ver05.test.idempotent", guard);

    expect(() => registerGuard("ver05.test.idempotent", guard)).not.toThrow();
  });
});
