import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { evalJobFailures } from "../../kernel/runtime/metrics";

/**
 * EVAL-02's last gap: a failed eval job was visible only inside Redis. A counter answers "did the sweep run, and did it
 * fail?" without attaching to a queue.
 */
describe("eval job failures", () => {
  it("is a counter with a queue label", async () => {
    const text = await evalJobFailures.get();

    expect(text.name).toContain("eval_job_failures");
    expect(text.type).toBe("counter");
    expect(evalJobFailures.labelNames).toContain("queue");
  });

  it("is incremented by the worker's failed listener", () => {
    const worker = readFileSync("packages/server/src/domains/eval/worker.ts", "utf8");

    expect(worker).toMatch(/on\("failed"/);
    expect(worker).toContain("evalJobFailures.inc");
  });
});
