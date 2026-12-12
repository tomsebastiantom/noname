import { describe, expect, it, vi } from "vitest";
import { loadManifestObservation } from "./manifest";

/**
 * EXT-09: the server job used to read another package's source tree by path, so a move or a compiled deployment
 * broke it silently. Definitions can now be handed in; the directory read remains only for a user-supplied
 * `--runtime-dir`.
 */
function context(overrides: Record<string, unknown>) {
  return {
    stateMachinesDir: "",
    canReadDefinitions: false,
    client: { getJson: vi.fn() },
    ...overrides,
  } as never;
}

describe("manifest observation", () => {
  it("uses supplied definitions and never touches the filesystem", async () => {
    const observation = await loadManifestObservation(
      context({
        stateMachines: [
          { name: "cart", states: { active: {} } },
          { name: "inventory_reservation", states: { available: {} } },
        ],
      }),
    );

    expect(observation.error).toBeUndefined();
    expect(observation.files.map((file) => file.name)).toEqual(["cart", "inventory_reservation"]);
  });

  it("still reports a bad directory for a caller that passes one", async () => {
    const observation = await loadManifestObservation(
      context({ stateMachinesDir: "Z:/definitely-not-a-directory" }),
    );

    expect(observation.files).toEqual([]);
    expect(observation.error).toMatch(/could not read state machine definition files/);
  });
});
