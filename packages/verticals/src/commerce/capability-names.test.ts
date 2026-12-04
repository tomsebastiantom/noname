import { describe, expect, it } from "vitest";
import {
  COMMERCE_CAPABILITY_NAMES,
  type CommerceCapabilityName,
  createCommerceContribution,
} from "./capabilities";

/**
 * VER-04: the commerce contribution was an untyped object literal joined to a second, separately-keyed handler map by eight
 * `handlers["commerce.x"]!` assertions. Rename a key in one and the descriptor shipped `handler: undefined`, with nothing to
 * notice — `Record<string, CapabilityRegistration>` accepts any key, so the registry could not complain either.
 *
 * The names are now one exported union that both sites are keyed by, so a rename is a compile error (verified by mutating
 * the handler map). What the compiler cannot check is that the runtime values are actually supplied, which is what this
 * covers.
 */
const contribution = createCommerceContribution({
  machines: {
    getInstance: async () => null,
    transition: async () => {
      throw new Error("not used by these assertions");
    },
  },
  integrations: { proxyProvider: async () => ({}) } as never,
});

describe("commerce capability names", () => {
  it("has no duplicates", () => {
    // A duplicate in the tuple collapses the union, silently making one descriptor unreachable.
    expect(new Set(COMMERCE_CAPABILITY_NAMES).size).toBe(COMMERCE_CAPABILITY_NAMES.length);
  });

  it("gives every declared name a descriptor", () => {
    const missing = COMMERCE_CAPABILITY_NAMES.filter(
      (name: CommerceCapabilityName) => contribution.capabilities[name] === undefined,
    );

    expect(missing).toEqual([]);
  });

  it("gives every descriptor a callable handler", () => {
    // The `!` assertions made "handler: undefined" representable; a union-keyed map does not.
    const withoutHandler = COMMERCE_CAPABILITY_NAMES.filter(
      (name: CommerceCapabilityName) =>
        typeof contribution.capabilities[name].handler !== "function",
    );

    expect(withoutHandler).toEqual([]);
  });

  it("derives its public routes and permissions from the descriptors (VER-04)", () => {
    const publicNames = Object.entries(contribution.capabilities)
      .filter(([, descriptor]) => descriptor.publicAccess)
      .map(([name]) => name)
      .sort();
    const permissions = [
      ...new Set(
        Object.values(contribution.capabilities).map((descriptor) => descriptor.permission),
      ),
    ].sort();

    // The manifest is a projection of the descriptors, not a second list that can go stale.
    expect([...contribution.publicRoutes].sort()).toEqual(publicNames);
    expect([...contribution.permissions].sort()).toEqual(permissions);
    expect(contribution.publicRoutes.length).toBeGreaterThan(0);
  });

  it("carries the evidence vocabulary the evidence domain merges", () => {
    expect(contribution.evidenceTypes).toEqual([
      "commerce.order.created",
      "commerce.order.cancelled",
      "commerce.order.fulfilled",
      "commerce.payment.receipt",
    ]);
  });

  it("declares exactly the descriptors it registers", () => {
    // A runtime oracle for the union: `Record` already enforces coverage at compile time.
    expect(Object.keys(contribution.capabilities).sort()).toEqual(
      [...COMMERCE_CAPABILITY_NAMES].sort(),
    );
  });
});
