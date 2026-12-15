import type {
  AdminOverviewAttentionItem,
  AdminOverviewDto,
  AdminOverviewSectionState,
} from "@noname/contracts";

/**
 * The admin overview's client model. The server owns the aggregate; this module only merges the two sources the
 * browser still reads itself (agent queues and extension probes) and adds the local load timestamp.
 */
export type OverviewItem = AdminOverviewAttentionItem & {
  /** A client-read probe returned a full page and reported more. */
  hasMore?: boolean;
};

export type AdminOverviewData = Omit<AdminOverviewDto, "attention"> & {
  loadedAt: number;
  attention: OverviewItem[];
};

export type OverviewExtraAttention = {
  state: AdminOverviewSectionState;
  items: OverviewItem[];
};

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
      hasMore: Boolean(existing.hasMore) || Boolean(item.hasMore),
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
 * Fold client-read probes into the server's attention section.
 *
 * The server's state stays authoritative unless the server had nothing to show and a client probe answered: a probe
 * that works rescues an `unavailable` section, and an error anywhere raises the page's partial-error flag without
 * hiding the items that did answer.
 */
export function mergeOverviewAttention(input: {
  baseItems: readonly OverviewItem[];
  baseState: AdminOverviewSectionState;
  basePartialError: boolean;
  extras: readonly OverviewExtraAttention[];
}): {
  items: OverviewItem[];
  state: AdminOverviewSectionState;
  partialError: boolean;
} {
  const anyExtraOk = input.extras.some((extra) => extra.state === "ok");
  const anyExtraError = input.extras.some((extra) => extra.state === "error");
  let state = input.baseState;
  if (anyExtraOk && (state === "unavailable" || state === "error")) state = "ok";
  else if (state === "unavailable" && anyExtraError) state = "error";
  return {
    items: overviewAttentionItems([
      ...input.baseItems,
      ...input.extras.flatMap((extra) => extra.items),
    ]),
    state,
    partialError: input.basePartialError || anyExtraError,
  };
}
