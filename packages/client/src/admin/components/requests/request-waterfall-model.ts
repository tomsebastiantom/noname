import type { RequestOutcome, RequestSpan } from "@noname/contracts";

const OUTCOME_RANK: Record<RequestOutcome, number> = { ok: 1, rejected: 2, error: 3 };

export const WATERFALL_MIN_BAR_PERCENT = 1;

/**
 * The critical path of a trace is the root-to-leaf chain with the largest sum of span durations
 * (ties go to the worse outcome, then the deeper chain). It highlights the nested work that took
 * the most time — e.g. browser action → fetch → server → DB insert — rather than the widest bar.
 */
export function criticalPathSpanIds(spans: readonly RequestSpan[]): Set<string> {
  const byId = new Map(spans.map((span) => [span.spanId, span]));
  const children = new Map<string | null, RequestSpan[]>();
  for (const span of spans) {
    const parent =
      span.parentSpanId && byId.has(span.parentSpanId) && span.parentSpanId !== span.spanId
        ? span.parentSpanId
        : null;
    const list = children.get(parent) ?? [];
    list.push(span);
    children.set(parent, list);
  }
  const bestFrom = new Map<string, { weight: number; outcome: number; ids: string[] }>();
  const visiting = new Set<string>();
  function bestFor(span: RequestSpan): { weight: number; outcome: number; ids: string[] } {
    const cached = bestFrom.get(span.spanId);
    if (cached) return cached;
    if (visiting.has(span.spanId)) {
      return { weight: span.durationMs, outcome: OUTCOME_RANK[span.outcome], ids: [span.spanId] };
    }
    visiting.add(span.spanId);
    let bestChild: { weight: number; outcome: number; ids: string[] } | null = null;
    for (const child of children.get(span.spanId) ?? []) {
      const candidate = bestFor(child);
      if (
        bestChild === null ||
        candidate.weight > bestChild.weight ||
        (candidate.weight === bestChild.weight && candidate.outcome > bestChild.outcome) ||
        (candidate.weight === bestChild.weight &&
          candidate.outcome === bestChild.outcome &&
          candidate.ids.length > bestChild.ids.length)
      ) {
        bestChild = candidate;
      }
    }
    visiting.delete(span.spanId);
    const result = {
      weight: span.durationMs + (bestChild?.weight ?? 0),
      outcome: Math.max(OUTCOME_RANK[span.outcome], bestChild?.outcome ?? 0),
      ids: [span.spanId, ...(bestChild?.ids ?? [])],
    };
    bestFrom.set(span.spanId, result);
    return result;
  }

  let best: { weight: number; outcome: number; ids: string[] } | null = null;
  for (const root of children.get(null) ?? []) {
    const candidate = bestFor(root);
    if (
      best === null ||
      candidate.weight > best.weight ||
      (candidate.weight === best.weight && candidate.outcome > best.outcome) ||
      (candidate.weight === best.weight &&
        candidate.outcome === best.outcome &&
        candidate.ids.length > best.ids.length)
    ) {
      best = candidate;
    }
  }
  return new Set(best?.ids ?? []);
}

/** Position and size of a span bar as percentages of the trace's total displayed duration. */
export function waterfallBar(
  span: Pick<RequestSpan, "startOffsetMs" | "durationMs">,
  totalDurationMs: number,
): { leftPercent: number; widthPercent: number } {
  const total = Math.max(1, totalDurationMs);
  const rawLeft = Math.max(0, Math.min(100, (span.startOffsetMs / total) * 100));
  const rawWidth = (span.durationMs / total) * 100;
  const widthPercent = Math.max(
    WATERFALL_MIN_BAR_PERCENT,
    Math.min(100 - rawLeft, rawWidth),
  );
  const leftPercent = Math.min(rawLeft, 100 - widthPercent);
  return { leftPercent, widthPercent };
}

/** Longest end offset among spans, the natural axis width for the waterfall bars. */
export function traceDisplayDuration(spans: readonly Pick<RequestSpan, "startOffsetMs" | "durationMs">[]): number {
  return Math.max(1, ...spans.map((span) => span.startOffsetMs + span.durationMs));
}
