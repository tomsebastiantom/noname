import { describe, expect, it } from "vitest";
import { createSeedContext, runSeedProfile } from "./index";

describe("seed profile runner", () => {
  it("runs dependencies before dependent steps once", async () => {
    const calls: string[] = [];
    const context = createSeedContext({
      profile: "full",
      runId: "test-run",
      now: new Date("2026-09-14T00:00:00.000Z"),
    });
    const result = await runSeedProfile({
      profile: "full",
      context,
      steps: [
        {
          id: "commerce",
          dependsOn: ["platform"],
          run: async () => {
            calls.push("commerce");
          },
        },
        {
          id: "platform",
          run: async () => {
            calls.push("platform");
          },
        },
      ],
    });
    expect(calls).toEqual(["platform", "commerce"]);
    expect(result.steps.map((step) => step.id)).toEqual(["platform", "commerce"]);
  });

  it("rejects missing dependencies", async () => {
    const context = createSeedContext({
      profile: "platform",
      runId: "test-run",
      now: new Date(),
    });
    await expect(
      runSeedProfile({
        profile: "platform",
        context,
        steps: [{ id: "platform", dependsOn: ["missing"], run: async () => {} }],
      }),
    ).rejects.toThrow('Seed step "missing" is not registered');
  });

  it("rejects dependency cycles", async () => {
    const context = createSeedContext({
      profile: "full",
      runId: "test-run",
      now: new Date(),
    });
    await expect(
      runSeedProfile({
        profile: "full",
        context,
        steps: [
          { id: "a", dependsOn: ["b"], run: async () => {} },
          { id: "b", dependsOn: ["a"], run: async () => {} },
        ],
      }),
    ).rejects.toThrow('Seed dependency cycle detected at "a"');
  });
});

describe("seed context", () => {
  it("carries no dryRun field the seeder never reads", () => {
    const context = createSeedContext({
      profile: "platform",
      runId: "run-1",
      now: new Date("2026-11-29T00:00:00Z"),
    });

    // A boolean that no write path consults is worse than no dry run at all: callers believed the seed
    // could be previewed. The field is gone rather than silently ignored.
    expect("dryRun" in context).toBe(false);
  });
});

describe("seeding public surface", () => {
  it("does not export a helper nothing calls", async () => {
    const module = await import("./index");

    // `deterministicSeedId` was exported and referenced only by its own definition; an exported helper
    // that nothing calls invites a caller to depend on behaviour no path exercises.
    expect("deterministicSeedId" in module).toBe(false);
  });

  it("skips steps a previous run completed, and still satisfies dependants", async () => {
    const calls: string[] = [];
    const context = createSeedContext({
      profile: "full",
      runId: "test-run-2",
      now: new Date("2026-09-14T00:00:00.000Z"),
    });

    const result = await runSeedProfile({
      profile: "full",
      context,
      skip: ["platform"],
      steps: [
        {
          id: "commerce",
          dependsOn: ["platform"],
          run: async () => {
            calls.push("commerce");
          },
        },
        {
          id: "platform",
          run: async () => {
            calls.push("platform");
          },
        },
      ],
    });

    // The dependent step ran because its dependency was satisfied; the skipped step never executed.
    expect(calls).toEqual(["commerce"]);
    // Both are reported as completed, so the ledger does not make the next run redo the skipped one.
    expect(result.steps.map((step) => step.id).sort()).toEqual(["commerce", "platform"]);
  });

  it("runs everything when nothing is skipped", async () => {
    const calls: string[] = [];
    const context = createSeedContext({
      profile: "platform",
      runId: "test-run-3",
      now: new Date("2026-09-14T00:00:00.000Z"),
    });

    await runSeedProfile({
      profile: "platform",
      context,
      steps: [
        {
          id: "platform",
          run: async () => {
            calls.push("platform");
          },
        },
      ],
    });

    expect(calls).toEqual(["platform"]);
  });
});
