import { commerceStateMachines } from "@noname/verticals/commerce/aggregate-types";
import { describe, expect, it } from "vitest";
import { SEEDED_STATE_MACHINE_FILES, stateMachineDefinitionFor } from "./index";

/**
 * The seeder is the *only* writer of `state_machines`, and the stored row is what the engine
 * actually loads. A definition that exists but is not seeded is therefore invisible to the running system.
 *
 * Definitions are imported from `@noname/verticals` now (EXT-09) instead of read from another package's source
 * tree by path, so this checks the imported set rather than the disk.
 */
describe("seeded state machine definitions", () => {
  it("seeds every imported state machine definition", () => {
    expect(SEEDED_STATE_MACHINE_FILES.length).toBe(commerceStateMachines.length);
    expect(commerceStateMachines.map((definition) => definition.name).sort()).toEqual([
      "cart",
      "inventory_reservation",
    ]);
  });

  it("resolves a named definition for every seeded file", () => {
    for (const file of SEEDED_STATE_MACHINE_FILES) {
      const definition = stateMachineDefinitionFor(file);
      expect(definition.name.length).toBeGreaterThan(0);
      expect(Object.keys(definition.states).length).toBeGreaterThan(0);
    }
  });
});
