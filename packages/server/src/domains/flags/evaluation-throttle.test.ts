import { afterEach, describe, expect, it, vi } from "vitest";
import { recordEvaluations, resetEvaluationThrottle } from "./evaluation";
import type { EvaluationResult, FlagDTO, FlagEvaluationContext } from "./ports";

const flag = { id: "flag-1", key: "show_sale", defaultValue: true } as FlagDTO;
const ctx: FlagEvaluationContext = {
  orgId: "org-1",
  subject: { kind: "global", key: "global" },
  audienceKeys: [],
  contextProperties: {},
  schemaId: null,
  variantId: null,
};
const result: EvaluationResult = {
  flagKey: "show_sale",
  flagId: "flag-1",
  value: true,
  matchedRule: null,
  reason: "default",
};

function storage() {
  return { recordEvaluations: vi.fn(async () => undefined) };
}

afterEach(() => {
  resetEvaluationThrottle();
});

describe("evaluation write throttle", () => {
  it("writes once for repeated identical evaluations inside the window", async () => {
    const store = storage();

    await recordEvaluations(store as never, [{ flag, ctx, result }]);
    await recordEvaluations(store as never, [{ flag, ctx, result }]);
    await recordEvaluations(store as never, [{ flag, ctx, result }]);

    // An anonymous storefront read path used to insert a row per request.
    expect(store.recordEvaluations).toHaveBeenCalledTimes(1);
  });

  it("still records a different subject", async () => {
    const store = storage();

    await recordEvaluations(store as never, [{ flag, ctx, result }]);
    await recordEvaluations(store as never, [
      { flag, ctx: { ...ctx, subject: { kind: "session", key: "s-2" } }, result },
    ]);

    expect(store.recordEvaluations).toHaveBeenCalledTimes(2);
  });

  it("still records a changed answer", async () => {
    const store = storage();

    await recordEvaluations(store as never, [{ flag, ctx, result }]);
    await recordEvaluations(store as never, [{ flag, ctx, result: { ...result, value: false } }]);

    expect(store.recordEvaluations).toHaveBeenCalledTimes(2);
  });

  it("records again after the window", async () => {
    const store = storage();
    const now = 1_000_000;
    const spy = vi.spyOn(Date, "now").mockReturnValue(now);

    await recordEvaluations(store as never, [{ flag, ctx, result }]);
    spy.mockReturnValue(now + 61_000);
    await recordEvaluations(store as never, [{ flag, ctx, result }]);
    spy.mockRestore();

    expect(store.recordEvaluations).toHaveBeenCalledTimes(2);
  });
});
