import { describe, expect, it } from "vitest";
import { histogramQuantile, metricValue } from "./testing/load-harness";

const METRIC = "noname_workflow_resume_advance_seconds";
const LABELS = 'outcome="resumed"';

function body(buckets: Array<[string, number]>): string {
  return buckets.map(([le, count]) => `${METRIC}_bucket{${LABELS},le="${le}"} ${count}`).join("\n");
}

describe("AR-F1 load harness histogram helpers", () => {
  it("converts prom-client seconds buckets to milliseconds", () => {
    const text = body([
      ["0.005", 5],
      ["0.01", 10],
      ["+Inf", 10],
    ]);
    // p50 lands at the 5 ms bucket bound; the raw histogram value is 0.005 seconds.
    expect(histogramQuantile(text, METRIC, LABELS, 0.5)).toBe(5);
    expect(histogramQuantile(text, METRIC, LABELS, 0.95)).toBeCloseTo(9.5, 6);
  });

  it("keeps a zero-delta bucket as the lower bound when using a baseline", () => {
    const baseline = body([
      ["0.001", 5],
      ["0.005", 5],
      ["+Inf", 5],
    ]);
    const after = body([
      ["0.001", 5],
      ["0.005", 10],
      ["+Inf", 10],
    ]);
    // Only the 1–5 ms bucket grew by 5; p50 of the delta is 3 ms. Dropping the zero-delta
    // 1 ms bucket would interpolate from 0 and report 2.5 ms.
    expect(histogramQuantile(after, METRIC, LABELS, 0.5, baseline)).toBeCloseTo(3, 6);
  });

  it("returns zero when there is no delta since the baseline", () => {
    const text = body([
      ["0.005", 10],
      ["+Inf", 10],
    ]);
    expect(histogramQuantile(text, METRIC, LABELS, 0.5, text)).toBe(0);
  });

  it("reads a labelled counter sample", () => {
    expect(
      metricValue(
        'noname_workflow_resume_claims_total{org="org-1"} 7\n',
        "noname_workflow_resume_claims_total",
        'org="org-1"',
      ),
    ).toBe(7);
  });
});
