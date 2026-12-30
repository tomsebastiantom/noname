import { describe, expect, it, vi } from "vitest";
import type { FlagDTO, FlagStorage } from "./ports";
import { createFlagService } from "./service";

function flag(index: number): FlagDTO {
  const now = new Date("2026-12-16T12:00:00.000Z");
  return {
    id: `id-${String(index).padStart(3, "0")}`,
    orgId: "org-1",
    key: `eval-key-${String(index).padStart(3, "0")}`,
    type: "boolean",
    description: "evaluation cap fixture",
    defaultValue: false,
    targeting: [{ priority: 0, condition: { type: "always" }, value: true }],
    status: "active",
    schemaId: null,
    variantId: null,
    createdAt: now,
    updatedAt: now,
  };
}

describe("flag evaluation beyond the adapter page cap", () => {
  it("targets the requested key with one serving-flag lookup instead of walking pages", async () => {
    const rows = Array.from({ length: 205 }, (_, index) => flag(index));
    const listPage = vi.fn(async () => rows);
    const listServing = vi.fn(async () => rows);
    const listServingByKeys = vi.fn(async (_orgId: string, keys: readonly string[]) =>
      rows.filter((row) => keys.includes(row.key)),
    );
    const storage = {
      listPage,
      listServing,
      listServingByKeys,
      recordEvaluations: vi.fn(async () => undefined),
      recordEvaluation: vi.fn(async () => undefined),
      listEvaluations: vi.fn(async () => []),
      deleteEvaluationsOlderThan: vi.fn(async () => 0),
    } as unknown as FlagStorage;
    const service = createFlagService(storage);

    const evaluated = await service.evaluate("org-1", {}, ["eval-key-204"]);

    expect(evaluated).toHaveLength(1);
    expect(evaluated[0]?.value).toBe(true);
    expect(listPage).not.toHaveBeenCalled();
    expect(listServing).not.toHaveBeenCalled();
    expect(listServingByKeys).toHaveBeenCalledTimes(1);
    expect(listServingByKeys).toHaveBeenCalledWith("org-1", ["eval-key-204"]);
    const recorded = vi.mocked(storage.recordEvaluations).mock.calls[0]?.[0] as
      Array<{ flagId: string; value: unknown }> | undefined;
    expect(recorded).toHaveLength(1);
    expect(recorded?.[0]?.flagId).toBe("id-204");
    expect(recorded?.[0]?.value).toBe(true);
  });
});
