import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * EVAL-02: the queue side. A job with no attempt limit, no backoff and no id loses a transient failure entirely and lets a
 * scheduler bug multiply identical sweeps — each of which executes in full.
 *
 * The enqueue is inside a Hono route, so this pins the options the route passes rather than driving BullMQ (no Redis in
 * this environment).
 */
describe("eval job options", () => {
  const source = readFileSync("packages/server/src/domains/eval/http/api.ts", "utf8");
  const call = source.slice(source.indexOf("queue.add("), source.indexOf("return ok(c, { jobId"));

  it("retries a transient failure once, with backoff", () => {
    expect(call).toMatch(/attempts:\s*2/);
    expect(call).toMatch(/backoff:\s*\{\s*type:\s*"exponential"/);
  });

  it("carries an id so an identical sweep collapses", () => {
    expect(call).toMatch(/jobId:\s*`eval:\$\{orgId\}/);
  });

  it("keeps failed jobs for inspection", () => {
    expect(call).toMatch(/removeOnFail/);
  });

  it("bounds the run by a per-check deadline", () => {
    // The hung-check half lives in @noname/eval; this asserts the wiring did not drift from it.
    const worker = readFileSync("packages/server/src/domains/eval/worker.ts", "utf8");
    expect(worker).toMatch(/lockDuration:\s*120_000/);
  });
});
