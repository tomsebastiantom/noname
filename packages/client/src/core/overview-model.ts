import type { AdminStatusDto, NotificationScheduledDto, OrderPageDto } from "@noname/contracts";

/**
 * The admin overview's data model. Pure functions only: fetching lives in `core/actions/overview.ts`, labels live in
 * the layout props, and this module turns the two into what the overview renders.
 */
export type OverviewItem = {
  /** Label key into the panel's `itemLabels` prop. */
  id: string;
  count: number;
  href: string;
  /** The source reported more rows than it returned (a capped page). */
  hasMore: boolean;
};

export type OverviewScheduledSend = {
  id: string;
  deliverAt: string;
  to: string | null;
  trigger: string | null;
};

export type OverviewSourceState = "ok" | "unavailable" | "error";

export type AdminOverviewData = {
  loadedAt: number;
  attention: OverviewItem[];
  /** At least one attention source answered for this session. */
  attentionAvailable: boolean;
  /** A source failed (not a permission/extension absence). */
  partialError: boolean;
  scheduled: OverviewScheduledSend[];
  scheduledState: OverviewSourceState;
  status: AdminStatusDto | null;
  statusState: OverviewSourceState;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** Destination of a queued notification payload, whichever flat key the trigger uses. */
function payloadDestination(payload: unknown): string | null {
  if (!isRecord(payload)) return null;
  return (
    readString(payload.to) ??
    readString(payload.email) ??
    readString(payload.phone) ??
    readString(payload.toAddress)
  );
}

function payloadTrigger(payload: unknown): string | null {
  return isRecord(payload) ? readString(payload.trigger) : null;
}

/** Upcoming sends, soonest first, bounded for the card. */
export function overviewScheduledSends(
  rows: readonly NotificationScheduledDto[],
  limit = 5,
): OverviewScheduledSend[] {
  return [...rows]
    .sort((left, right) => left.deliverAt.localeCompare(right.deliverAt))
    .slice(0, limit)
    .map((row) => ({
      id: row.id,
      deliverAt: row.deliverAt,
      to: payloadDestination(row.payload),
      trigger: payloadTrigger(row.payload),
    }));
}

/** Keep only real work, and merge duplicate ids (two probes may describe the same destination). */
export function overviewAttentionItems(items: readonly OverviewItem[]): OverviewItem[] {
  const merged = new Map<string, OverviewItem>();
  for (const item of items) {
    if (item.count <= 0) continue;
    const existing = merged.get(item.id);
    if (!existing) {
      merged.set(item.id, { ...item });
      continue;
    }
    merged.set(item.id, {
      ...existing,
      count: existing.count + item.count,
      hasMore: existing.hasMore || item.hasMore,
    });
  }
  return [...merged.values()];
}

/** One capability probe's page answers one attention card. */
export function overviewProbeItem(
  probe: { id: string; href: string },
  page: { items: readonly unknown[]; nextCursor: string | null },
): OverviewItem {
  return {
    id: probe.id,
    count: page.items.length,
    href: probe.href,
    hasMore: page.nextCursor !== null,
  };
}

/**
 * A delivery-count summary from the failed/bounced/complained lists.
 *
 * `unavailable` only when every requested read was refused; a partial refusal still reports what answered.
 */
export function overviewDeliveryCount(
  counts: ReadonlyArray<{ state: OverviewSourceState; rows: readonly unknown[] }>,
): { count: number; state: OverviewSourceState } {
  const answered = counts.filter((entry) => entry.state === "ok");
  if (answered.length === 0) {
    return {
      count: 0,
      state: counts.some((entry) => entry.state === "error") ? "error" : "unavailable",
    };
  }
  return {
    count: answered.reduce((sum, entry) => sum + entry.rows.length, 0),
    state: counts.some((entry) => entry.state === "error") ? "error" : "ok",
  };
}

/** Count failed rows in a list a source returns without a status filter. */
export function overviewFailedCount(rows: readonly { status: string }[]): {
  count: number;
  hasMore: boolean;
} {
  return { count: rows.filter((row) => row.status === "failed").length, hasMore: false };
}

/** Order page count from the commerce attention probes (the generic capability page shape). */
export function overviewOrderPageCount(page: OrderPageDto): { count: number; hasMore: boolean } {
  return { count: page.items.length, hasMore: page.nextCursor !== null };
}
