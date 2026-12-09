import { commerceAggregateTypes } from "@noname/verticals/commerce/aggregate-types";
import { describe, expect, it } from "vitest";
import { aggregateTypeDefinitionFor, SEEDED_AGGREGATE_FILES } from "./index";

/**
 * The seeder is the *only* writer of `aggregate_types`, and the stored row is what the engine
 * actually loads. A definition that exists but is not seeded is therefore invisible to the running system.
 *
 * Definitions are imported from `@noname/verticals` now (EXT-09) instead of read from another package's source
 * tree by path, so this checks the imported set rather than the disk.
 */
describe("seeded aggregate definitions", () => {
  it("seeds every imported aggregate definition", () => {
    expect(SEEDED_AGGREGATE_FILES.length).toBe(commerceAggregateTypes.length);
    expect(commerceAggregateTypes.map((definition) => definition.name).sort()).toEqual([
      "cart",
      "inventory_reservation",
    ]);
  });

  it("resolves a named definition for every seeded file", () => {
    for (const file of SEEDED_AGGREGATE_FILES) {
      const definition = aggregateTypeDefinitionFor(file);
      expect(definition.name.length).toBeGreaterThan(0);
      expect(Object.keys(definition.states).length).toBeGreaterThan(0);
    }
  });
});
