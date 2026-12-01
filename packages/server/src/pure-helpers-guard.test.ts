import { describe, expect, it } from "vitest";
import { pureHelperCovers, pureHelperViolations } from "../tools/layering";

/**
 * `SRV-C-08` stage 1: the pure helpers are a leaf.
 *
 * `platform/` is being reduced to pure utilities (RFC-KERNEL-BOUNDARY), so the folder that holds them must import nothing from
 * `platform/` itself, `domains/` or a future `kernel/`. The sibling `platform/layer-direction.test.ts` already guards the
 * infrastructure→feature direction, so this file deliberately does not restate it — one rule, one home.
 *
 * Two helpers were *not* moved despite `PLAN-DECIDED-WORK.md` §L listing them, and the reason is not judgement:
 * - `pagination` takes a Hono `Context` and reads its query, so it is an HTTP adapter (stage 2 → `kernel/http`);
 * - `metric-labels` imports the domain-event vocabulary, so it is not a leaf (stage 4 → `kernel/runtime`).
 * Both are recorded in the plan and the register row rather than silently dropped.
 */
describe("pure helpers are a leaf", () => {
  it("imports nothing from platform, domains or kernel", () => {
    expect(pureHelperViolations()).toEqual([]);
  });

  it("covers the helpers that are actually there", () => {
    // A count alone would tolerate drift; name the five that stage 1 moved, so deleting one fails this test.
    const covered = pureHelperCovers().map((file) => file.replaceAll("\\", "/"));
    expect(covered).toEqual(
      expect.arrayContaining([
        "platform/utils/canonical-json.ts",
        "platform/utils/csv.ts",
        "platform/utils/late-bound.ts",
        "platform/utils/slugify.ts",
        "platform/utils/ttl.ts",
      ]),
    );
  });
});
