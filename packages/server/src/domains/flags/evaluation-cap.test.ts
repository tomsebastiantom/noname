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
  it("evaluates a flag that sorts after the first 200 rows", async () => {
    const rows = Array.from({ length: 205 }, (_, index) => flag(index));
    const listPage = vi.fn(
      async (
        _orgId: string,
        _filters: { status?: string },
        page: { limit: number; position: readonly [string, string] | null },
      ) => {
        const ordered = rows
          .slice()
          .sort((left, right) =>
            left.key === right.key
              ? left.id.localeCompare(right.id)
              : left.key.localeCompare(right.key),
          );
        const after = page.position
          ? ordered.filter((row) => {
              const [key, id] = page.position!;
              return row.key > key || (row.key === key && row.id > id);
            })
          : ordered;
        return after.slice(0, page.limit + 1);
      },
    );
    const list = vi.fn(async () => rows.slice(0, 200));
    const storage = {
      list,
      listPage,
      recordEvaluations: vi.fn(async () => undefined),
      recordEvaluation: vi.fn(async () => undefined),
      listEvaluations: vi.fn(async () => []),
      deleteEvaluationsOlderThan: vi.fn(async () => 0),
    } as unknown as FlagStorage;
    const service = createFlagService(storage);

    const evaluated = await service.evaluate("org-1", {}, ["eval-key-204"]);

    expect(evaluated).toHaveLength(1);
    expect(evaluated[0]?.value).toBe(true);
    const recorded = vi.mocked(storage.recordEvaluations).mock.calls[0]?.[0] as
      | Array<{ flagId: string; value: unknown }>
      | undefined;
    expect(recorded?.[0]?.flagId).toBe("id-204");
    expect(recorded?.[0]?.value).toBe(true);
    expect(listPage).toHaveBeenCalledTimes(2);
    expect(list).not.toHaveBeenCalled();
  });
});
