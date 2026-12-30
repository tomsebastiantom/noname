import { STORED_SPAN_ATTRIBUTE_KEYS } from "../../platform/tracing/observability-spans";
import type { RequestSummaryRow, StoredSpanRow } from "./read-ports";

const OUTCOME_RANK = { ok: 1, rejected: 2, error: 3 } as const;

function compareStartThenId(left: StoredSpanRow, right: StoredSpanRow): number {
  const start = left.startTime.getTime() - right.startTime.getTime();
  if (start !== 0) return start;
  return left.spanId < right.spanId ? -1 : left.spanId > right.spanId ? 1 : 0;
}

/**
 * Trace summary from spans, with the same rules the ClickHouse aggregate applies:
 * - root: a null-parent span first, then the earliest span (span id breaks ties);
 * - outcome: the worst span outcome — error, then rejected, then ok;
 * - route: the root's route, falling back to the earliest span that carries one (a browser action
 *   root has no normalized route while its server fetch does);
 * - duration: from the earliest span start to the latest span end.
 */
export function summarizeTraceSpans(spans: readonly StoredSpanRow[]): RequestSummaryRow | null {
  if (spans.length === 0) return null;
  const traceId = spans[0]?.traceId ?? "";
  const ordered = [...spans].sort(compareStartThenId);
  const rootCandidates = [...spans].sort((left, right) => {
    const leftRoot = left.parentSpanId === null ? 0 : 1;
    const rightRoot = right.parentSpanId === null ? 0 : 1;
    if (leftRoot !== rightRoot) return leftRoot - rightRoot;
    return compareStartThenId(left, right);
  });
  const root = rootCandidates[0] as StoredSpanRow;
  const startMs = Math.min(...spans.map((span) => span.startTime.getTime()));
  const endMs = Math.max(
    ...spans.map((span) => span.startTime.getTime() + Math.max(0, span.durationMs)),
  );
  let outcome: RequestSummaryRow["outcome"] = "ok";
  let status: RequestSummaryRow["status"] = "ok";
  for (const span of spans) {
    if (OUTCOME_RANK[span.outcome] > OUTCOME_RANK[outcome]) outcome = span.outcome;
    if (span.status === "error") status = "error";
  }
  const route =
    root.route ?? ordered.find((span) => span.route !== null && span.route !== "")?.route ?? null;
  const sessionId =
    root.sessionId ?? ordered.find((span) => span.sessionId !== null)?.sessionId ?? null;
  const userId = root.userId ?? ordered.find((span) => span.userId !== null)?.userId ?? null;
  const requestId =
    root.requestId ?? ordered.find((span) => span.requestId !== null)?.requestId ?? null;
  return {
    traceId,
    rootSpanId: root.spanId,
    rootName: root.name,
    rootService: root.service,
    route,
    outcome,
    status,
    startTime: new Date(startMs),
    durationMs: Math.max(0, endMs - startMs),
    spanCount: spans.length,
    sessionId,
    userId,
    requestId,
  };
}

export interface SpanLayout {
  span: StoredSpanRow;
  /** Effective parent inside the returned set: null for an orphan or the cycle breaker. */
  parentSpanId: string | null;
  depth: number;
  startOffsetMs: number;
}

/**
 * Detach a trace span tree for the waterfall.
 *
 * - A parent id that is not in the returned set is an orphan → treated as a root (depth 0), so a
 *   truncated page still renders a truthful forest instead of dropping spans.
 * - A parent cycle is broken deterministically at the earliest span in the cycle (span id breaks
 *   ties); every other member keeps its parent, so no span has unbounded depth and no row is lost.
 * - Path/span order is by start offset then span id; depth is distance from the effective root.
 */
export function layoutSpanTree(spans: readonly StoredSpanRow[]): SpanLayout[] {
  const byId = new Map(spans.map((span) => [span.spanId, span]));
  const parent = new Map<string, string | null>();
  for (const span of spans) {
    const raw = span.parentSpanId;
    parent.set(span.spanId, raw && raw !== span.spanId && byId.has(raw) ? raw : null);
  }

  // Break every parent cycle at a deterministic member until the forest is acyclic.
  for (;;) {
    let broke = false;
    for (const span of spans) {
      const path: string[] = [];
      const index = new Map<string, number>();
      let current: string | null = span.spanId;
      while (current !== null && !index.has(current)) {
        index.set(current, path.length);
        path.push(current);
        current = parent.get(current) ?? null;
      }
      if (current === null) continue;
      const cycleStart = index.get(current);
      if (cycleStart === undefined) continue;
      const cycle = path.slice(cycleStart);
      const breaker = cycle
        .map((id) => byId.get(id) as StoredSpanRow)
        .sort(compareStartThenId)[0] as StoredSpanRow;
      parent.set(breaker.spanId, null);
      broke = true;
      break;
    }
    if (!broke) break;
  }

  const depths = new Map<string, number>();
  const depthOf = (spanId: string): number => {
    const cached = depths.get(spanId);
    if (cached !== undefined) return cached;
    const parentId = parent.get(spanId) ?? null;
    const depth = parentId === null ? 0 : depthOf(parentId) + 1;
    depths.set(spanId, depth);
    return depth;
  };

  const traceStart = Math.min(...spans.map((span) => span.startTime.getTime()));
  return [...spans].sort(compareStartThenId).map((span) => ({
    span,
    parentSpanId: parent.get(span.spanId) ?? null,
    depth: depthOf(span.spanId),
    startOffsetMs: Math.max(0, span.startTime.getTime() - traceStart),
  }));
}

/** Re-apply the stored attribute allowlist at the read boundary (defense in depth). */
export function safeSpanAttributes(attributes: Record<string, string>): Record<string, string> {
  const safe: Record<string, string> = {};
  for (const [key, value] of Object.entries(attributes)) {
    if (STORED_SPAN_ATTRIBUTE_KEYS.has(key) && typeof value === "string") safe[key] = value;
  }
  return safe;
}
