import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SCHEDULE_DEFINITIONS } from "../schedules/definitions";

/**
 * `SRV-DO-01`: a read must not write.
 *
 * `resolveExperience` and the two attribution reads pruned expired decisions inline via `cleanupExpiredExperienceDecisions`, so every GET
 * deleted rows and the read's cost grew with the table. The pruning now belongs to a scheduled job, which is where every other sweep lives.
 *
 * The second case is a source-shape pin rather than a behavioural one: the service's read paths need a full storage double to exercise, and
 * the property being kept is "this module does not reference the cleanup at all" — which a behavioural test of one path would not pin for
 * the other two.
 */
describe("experience decision cleanup ownership", () => {
  it("is a scheduled job, dry-run by default like every other sweep", () => {
    const definition = SCHEDULE_DEFINITIONS.find(
      (entry) => entry.name === "audiences-decision-cleanup",
    );

    expect(definition).toMatchObject({ dryRunDefault: true });
    expect(definition?.description).toMatch(/SRV-DO-01/);
  });

  it("is not referenced by the audience service", () => {
    const source = readFileSync(new URL("./service.ts", import.meta.url), "utf8");

    expect(source).not.toMatch(/cleanupExpiredExperienceDecisions/);
  });
});
