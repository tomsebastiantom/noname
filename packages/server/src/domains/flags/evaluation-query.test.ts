import { beforeEach, describe, expect, it, vi } from "vitest";
import { createInMemoryFlagStorage } from "./adapters/mock";
import { resetEvaluationThrottle } from "./evaluation";
import { createFlagService } from "./service";

async function seedFlag(
  storage: ReturnType<typeof createInMemoryFlagStorage>,
  key: string,
  defaultValue = false,
  orgId = "org-1",
) {
  return storage.create(orgId, {
    key,
    type: "boolean",
    description: "",
    defaultValue,
    offValue: false,
    targeting: [],
  });
}

beforeEach(() => {
  resetEvaluationThrottle();
});

describe("flag evaluation reads and writes", () => {
  it("caches the serving flag set per tenant and refreshes after the TTL", async () => {
    const storage = createInMemoryFlagStorage();
    await seedFlag(storage, "alpha");
    const listServing = vi.spyOn(storage, "listServing");
    const listServingByKeys = vi.spyOn(storage, "listServingByKeys");
    let now = 1_000;
    const service = createFlagService(storage, {
      servingFlagCacheTtlMs: 100,
      now: () => now,
    });

    const first = await service.evaluate("org-1", {});
    const second = await service.evaluate("org-1", {});
    expect(second).toEqual(first);
    expect(listServing).toHaveBeenCalledTimes(1);
    expect(listServingByKeys).not.toHaveBeenCalled();

    now += 101;
    await service.evaluate("org-1", {});
    expect(listServing).toHaveBeenCalledTimes(2);
  });

  it("bounds the serving flag cache by org and reloads an evicted org", async () => {
    const storage = createInMemoryFlagStorage();
    await seedFlag(storage, "alpha", false, "org-1");
    await seedFlag(storage, "beta", false, "org-2");
    const listServing = vi.spyOn(storage, "listServing");
    const service = createFlagService(storage, {
      servingFlagCacheTtlMs: 1_000,
      servingFlagCacheMaxEntries: 1,
    });

    const first = await service.evaluate("org-1", {});
    const second = await service.evaluate("org-2", {});
    const firstAgain = await service.evaluate("org-1", {});

    expect(listServing).toHaveBeenCalledTimes(3);
    expect(first.map((entry) => entry.flagKey)).toEqual(["alpha"]);
    expect(second.map((entry) => entry.flagKey)).toEqual(["beta"]);
    expect(firstAgain.map((entry) => entry.flagKey)).toEqual(["alpha"]);
  });

  it("targets only the requested keys and records only those evaluations", async () => {
    const storage = createInMemoryFlagStorage();
    for (const key of ["key_1", "key_2", "key_3", "key_4", "key_5"]) {
      await seedFlag(storage, key);
    }
    const listServing = vi.spyOn(storage, "listServing");
    const listServingByKeys = vi.spyOn(storage, "listServingByKeys");
    const recordEvaluations = vi.spyOn(storage, "recordEvaluations");
    const service = createFlagService(storage);

    const evaluated = await service.evaluate("org-1", {}, ["key_1", "key_3", "key_5"]);

    expect(evaluated.map((entry) => entry.flagKey)).toEqual(["key_1", "key_3", "key_5"]);
    expect(listServing).not.toHaveBeenCalled();
    expect(listServingByKeys).toHaveBeenCalledTimes(1);
    expect(listServingByKeys).toHaveBeenCalledWith("org-1", ["key_1", "key_3", "key_5"]);
    expect(recordEvaluations).toHaveBeenCalledTimes(1);
    const records = recordEvaluations.mock.calls[0]?.[0] ?? [];
    expect(records).toHaveLength(3);
    expect(records.map((record) => record.flagId)).toEqual(evaluated.map((entry) => entry.flagId));
  });

  it("skips every flag read and write for an explicit empty key list", async () => {
    const storage = createInMemoryFlagStorage();
    await seedFlag(storage, "alpha");
    const listServing = vi.spyOn(storage, "listServing");
    const listServingByKeys = vi.spyOn(storage, "listServingByKeys");
    const recordEvaluations = vi.spyOn(storage, "recordEvaluations");
    const service = createFlagService(storage);

    await expect(service.evaluate("org-1", {}, [])).resolves.toEqual([]);
    expect(listServing).not.toHaveBeenCalled();
    expect(listServingByKeys).not.toHaveBeenCalled();
    expect(recordEvaluations).not.toHaveBeenCalled();
  });

  it("loads the serving set once for a batch and records every context/flag evaluation", async () => {
    const storage = createInMemoryFlagStorage();
    for (const key of ["alpha", "beta", "gamma"]) await seedFlag(storage, key);
    const listServing = vi.spyOn(storage, "listServing");
    const listServingByKeys = vi.spyOn(storage, "listServingByKeys");
    const recordEvaluations = vi.spyOn(storage, "recordEvaluations");
    const service = createFlagService(storage);

    const batch = await service.evaluateBatch("org-1", [
      { subject: { kind: "session", key: "session-1" } },
      { subject: { kind: "session", key: "session-2" } },
      { subject: { kind: "session", key: "session-3" } },
    ]);

    expect(listServing).toHaveBeenCalledTimes(1);
    expect(listServingByKeys).not.toHaveBeenCalled();
    expect(batch).toHaveLength(3);
    for (const entry of batch) expect(entry.evaluations).toHaveLength(3);
    expect(recordEvaluations).toHaveBeenCalledTimes(1);
    expect(recordEvaluations.mock.calls[0]?.[0]).toHaveLength(9);
  });

  it("loads a targeted set once for a batch and records only the requested flags", async () => {
    const storage = createInMemoryFlagStorage();
    for (const key of ["a", "b", "c", "d", "e"]) await seedFlag(storage, key);
    const listServing = vi.spyOn(storage, "listServing");
    const listServingByKeys = vi.spyOn(storage, "listServingByKeys");
    const recordEvaluations = vi.spyOn(storage, "recordEvaluations");
    const service = createFlagService(storage);

    const batch = await service.evaluateBatch(
      "org-1",
      [
        { subject: { kind: "session", key: "session-1" } },
        { subject: { kind: "session", key: "session-2" } },
      ],
      ["a", "b", "c"],
    );

    expect(listServing).not.toHaveBeenCalled();
    expect(listServingByKeys).toHaveBeenCalledTimes(1);
    expect(listServingByKeys).toHaveBeenCalledWith("org-1", ["a", "b", "c"]);
    expect(batch).toHaveLength(2);
    for (const entry of batch) expect(entry.evaluations).toHaveLength(3);
    expect(recordEvaluations.mock.calls[0]?.[0]).toHaveLength(6);
  });

  it("invalidates the cached serving set after a flag update", async () => {
    const storage = createInMemoryFlagStorage();
    const flag = await seedFlag(storage, "alpha", false);
    const listServing = vi.spyOn(storage, "listServing");
    const service = createFlagService(storage);

    expect((await service.evaluate("org-1", {}))[0]?.value).toBe(false);
    expect(listServing).toHaveBeenCalledTimes(1);

    await service.update("org-1", flag.id, { defaultValue: true });
    expect(listServing).toHaveBeenCalledTimes(1);
    expect((await service.evaluate("org-1", {}))[0]?.value).toBe(true);
    expect(listServing).toHaveBeenCalledTimes(2);
  });
});
