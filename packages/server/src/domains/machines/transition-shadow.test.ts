import { describe, expect, it } from "vitest";
import type { ComputedTransition, TransitionInput } from "./transition-computer";
import {
  compareTransition,
  createShadowRecorder,
  createTransitionShadow,
  formatShadowCounters,
} from "./transition-shadow";

/**
 * The shadow's **primitives** — the parts that are not about machines at all: the comparison's verdict, the recorder's
 * counters and bound, the in-flight cap, the timeout, and `flush()`.
 *
 * The end-to-end properties (isolation from the live transition, no effects, one run per occurrence) are proved against the
 * real engine and the real document computer in `domains/workflows/machine-shadow.test.ts`; keeping those out of here is what
 * lets this file drive broken computers on purpose.
 */

const input: TransitionInput = {
  orgId: "org-shadow-unit",
  instanceId: "11111111-1111-4111-8111-111111111111",
  expectedRevision: 4,
  definition: { name: "unit", initial: "a", states: { a: { on: { GO: { target: "b" } } }, b: {} } },
  currentState: "a",
  context: { total: 1 },
  event: "GO",
  params: { item: "x" },
  occurrenceKey: "11111111-1111-4111-8111-111111111111:4",
};

const live: ComputedTransition = {
  status: "transitioned",
  fromState: "a",
  toState: "b",
  context: { total: 1, item: "x" },
};

describe("the transition shadow is bounded and cannot outlive its caller", () => {
  it("counts a comparison it refused to start (the in-flight cap) instead of queueing it", async () => {
    const recorder = createShadowRecorder();
    const shadow = createTransitionShadow({
      computer: { start: () => ({ state: "a", context: {} }), compute: async () => live },
      recorder,
      maxInFlight: 0,
    });
    shadow.observe(input, live, 0);
    await shadow.flush();
    // The drop is recorded, not silent: a window with drops must not read as a clean window.
    expect(shadow.observations()).toHaveLength(1);
    expect(shadow.observations()[0]?.shadowStatus).toBe("dropped");
    expect(shadow.counters()).toMatchObject({ dropped: 1, shadowFailure: 1, notAgreeing: 1 });
    expect(formatShadowCounters(shadow.counters())).toContain("1 dropped");
  });

  it("abandons a comparison that overruns and records it as a timeout", async () => {
    const recorder = createShadowRecorder();
    const shadow = createTransitionShadow({
      computer: {
        start: () => ({ state: "a", context: {} }),
        // Never resolves: the live transition must not care (it already returned), and `flush` must still finish.
        compute: () => new Promise<ComputedTransition>(() => undefined),
      },
      recorder,
      timeoutMs: 5,
    });
    shadow.observe(input, live, 0);
    // The slot stays held for the abandoned work (the cap bounds work, not verdicts), so `flush` times out — bounded, and
    // it says how much is still in flight instead of hanging.
    const flushed = await shadow.flush({ timeoutMs: 100 });
    expect(flushed.settled).toBe(false);
    expect(flushed.pending).toBe(1);
    const observation = shadow.observations()[0];
    expect(observation?.outcome).toBe("shadow_failure");
    expect(observation?.shadowStatus).toBe("timeout");
    expect(observation?.failure?.kind).toBe("timeout");
  });

  it("waits for every in-flight comparison on flush, and records the occurrence each one belongs to", async () => {
    const recorder = createShadowRecorder();
    // The gate exists before the comparison starts: the shadow defers the computer call by a microtask (so a synchronous
    // throw is a rejection, not an exception from `observe`), which means a resolver assigned inside `compute` would not be
    // set yet at the moment the test releases it.
    let release: ((value: ComputedTransition) => void) | undefined;
    const gate = new Promise<ComputedTransition>((resolve) => {
      release = resolve;
    });
    const shadow = createTransitionShadow({
      computer: { start: () => ({ state: "a", context: {} }), compute: () => gate },
      recorder,
    });
    shadow.observe(input, live, 0);
    expect(shadow.observations()).toHaveLength(0);
    release?.(live);
    await expect(shadow.flush()).resolves.toEqual({ settled: true, pending: 0 });
    expect(shadow.observations()).toHaveLength(1);
    expect(shadow.observations()[0]?.occurrenceKey).toBe(input.occurrenceKey);
    expect(shadow.counters()).toMatchObject({ compared: 1, agreement: 1, notAgreeing: 0 });
  });
});

describe("the recorder", () => {
  it("keeps counting after its ring is full, and keeps only the newest observations", () => {
    const recorder = createShadowRecorder({ keep: 2 });
    for (let index = 0; index < 5; index += 1) {
      recorder.record({
        occurrenceKey: `instance:${index}`,
        orgId: "org",
        instanceId: "instance",
        event: "GO",
        outcome: "agreement",
        mismatches: [],
        liveStatus: "transitioned",
        shadowStatus: "transitioned",
        durationMs: index,
        liveDurationMs: 0,
      });
    }
    expect(recorder.counters().compared).toBe(5);
    expect(recorder.observations()).toHaveLength(2);
    expect(recorder.observations().map((observation) => observation.occurrenceKey)).toEqual([
      "instance:3",
      "instance:4",
    ]);
  });

  it("keeps an explained difference out of the failing count, and a real one in", () => {
    const recorder = createShadowRecorder();
    const base = {
      orgId: "org",
      instanceId: "instance",
      event: "GO",
      mismatches: [] as ("state" | "context" | "rejection")[],
      liveStatus: "transitioned" as const,
      shadowStatus: "transitioned" as const,
      durationMs: 0,
      liveDurationMs: 0,
    };
    recorder.record({
      ...base,
      occurrenceKey: "instance:1",
      outcome: "known_difference",
      knownDifference: "self_transition",
    });
    recorder.record({
      ...base,
      occurrenceKey: "instance:2",
      outcome: "mismatch",
      mismatches: ["state"],
    });
    expect(recorder.counters()).toMatchObject({
      knownDifference: 1,
      mismatch: 1,
      notAgreeing: 1,
    });
  });
});

describe("the comparison's verdicts", () => {
  const before = { state: "a", context: { total: 1 } };
  it("agrees on the same status even when the sentences differ", () => {
    expect(
      compareTransition(
        { status: "failed", fromState: "a", error: "run failed at step x" },
        { status: "failed", fromState: "a", error: "something else entirely" },
        before,
      ),
    ).toEqual({ verdict: "agreement", classes: [] });
  });

  it("reports both a state and a context difference only as the first that applies", () => {
    // A reader needs the class that explains the difference; a state mismatch makes the context comparison meaningless.
    expect(
      compareTransition(
        live,
        { status: "transitioned", fromState: "a", toState: "c", context: { other: true } },
        before,
      ).classes,
    ).toEqual(["state"]);
  });
});
