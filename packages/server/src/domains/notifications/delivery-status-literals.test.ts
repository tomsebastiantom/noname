import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * SRV-CM-02's invariant: no code outside `delivery-state.ts` names a status literal, and status moves only through the
 * guarded transition. The compiler enforces the second half (the port no longer accepts a status patch); this pins the
 * first, because a status literal in a plain object still type-checks against a string column.
 */
const SOURCES = [
  "packages/server/src/domains/notifications/worker.ts",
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

  it("goes through the guarded transition", () => {
    const worker = readFileSync(SOURCES[0] ?? "", "utf8");
    expect(worker).toContain("transitionDeliveryStatus");
    // The retry reset and the send path are the transitions the finding listed as unguarded.
    expect(worker).toMatch(/expected:\s*"failed"/);
    expect(worker).toMatch(/next:\s*"sent"/);
  });
});
