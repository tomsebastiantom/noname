import { describe, expect, it } from "vitest";
import type { EvidenceRecordInput, EvidenceService } from "../evidence/ports";
import { recordGateDecision } from "./gate";

/**
 * `EVAL-10`: the eval run record is the `platform.eval.run` evidence record, so these assertions are the row's acceptance criteria — one record per
 * decision, keyed by the run, carrying the counts and the mode that produced it.
 */
function evidenceSpy(): { service: EvidenceService; recorded: EvidenceRecordInput[] } {
  const recorded: EvidenceRecordInput[] = [];
  const service = {
    async appendRecord(input: EvidenceRecordInput) {
      recorded.push(input);
      return { id: `ev-${recorded.length}` } as never;
    },
  } as unknown as EvidenceService;
  return { service, recorded };
}

describe("eval gate run record", () => {
  it("records one run per decision, keyed by the run and labelled with its mode", async () => {
    const { service, recorded } = evidenceSpy();

    await recordGateDecision(service, {
      orgId: "org-1",
      tenantSlug: "yogastore",
      result: {
        runId: "run-1",
        passed: false,
        checksVersion: 7,
        checks: [
          { id: "a11y/images", status: "fail", level: "error" },
          { id: "perf/lcp", status: "fail", level: "warn" },
        ],
        counts: { passed: 0, failed: 2, total: 2, flaky: 0, reused: 0 },
      },
    });

    expect(recorded).toHaveLength(1);
    const record = recorded[0]!;
    expect(record.type).toBe("platform.eval.run");
    expect(record.correlationId).toBe("run-1");
    expect(record.idempotencyKey).toBe("eval:run-1:7");
    expect(record.data).toMatchObject({ mode: "gate", decision: "blocked", checkCount: 2 });
    // Only error-level failures are listed, so a warning does not read as a blocker.
    expect(record.data.failingCheckIds).toEqual(["a11y/images"]);
  });
});
