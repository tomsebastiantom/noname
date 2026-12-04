import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * SRV-CM-02's invariant: no code outside `delivery-state.ts` names a status literal, and status moves only through the
 * guarded transition. The compiler enforces the second half (the port no longer accepts a status patch); this pins the
 * first, because a status literal in a plain object still type-checks against a string column.
 */
const SOURCES = [
  "packages/server/src/domains/notifications/worker.ts",
  "packages/server/src/domains/notifications/delivery/transitions.ts",
  "packages/server/src/domains/notifications/service.ts",
  "packages/server/src/domains/notifications/outbound.ts",
  "packages/server/src/domains/notifications/adapters/webhooks/apply-event.ts",
];

describe("delivery status writes", () => {
  it("never assigns a status directly", () => {
    const offenders = SOURCES.filter((file) => {
      const source = readFileSync(file, "utf8");
      // A status assignment is `status: "…"` in a patch object; reads (`row.status === "failed"`) and the transition's
      // own `next: "…"` argument are not assignments.
      return /updateDelivery\([^)]*\{[\s\S]*?status:/.test(source);
    });

    expect(offenders).toEqual([]);
  });

  it("guards every transition with expected states and a next state", () => {
    // The old assertions ("the worker contains transitionDeliveryStatus", "it does not") were tautologies about file
    // layout and would break on a comment. What the defect actually looks like is a transition call without a guard.
    const offenders = SOURCES.flatMap((file) => {
      const source = readFileSync(file, "utf8");
      return [...source.matchAll(/transitionDeliveryStatus\(\{[\s\S]*?\}\)/g)]
        .map((match) => match[0])
        .filter((call) => !/expected:/.test(call) || !/(next:|next,|next\s*\})/.test(call))
        .map((call) => `${file}: ${call.split("\n")[0]?.trim()}`);
    });

    expect(offenders).toEqual([]);
  });
});
