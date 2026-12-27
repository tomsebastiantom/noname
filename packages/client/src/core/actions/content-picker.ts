import type { ContentAdminEntryDto } from "@noname/contracts";
import {
  entryLabel,
  getContentEntry,
  getContentType,
  listContentEntriesPage,
} from "../../documents/content-entries";
import { formatApiError } from "../../lib/api";
import type { CursorPageFetcher } from "../../lib/pagination";
import { contentPickerStatePath } from "../admin-state";
import { ActionPager, applyPagerQuery, nextPagerPage, previousPagerPage } from "./action-pager";
import type { CatalogActionHandler } from "./types";

/**
 * A content-entry picker rendered by catalog panels (Routes and Layouts).
 *
 * A picker is a catalog component, so its requests live here: ActionPager owns cursor
 * history/stale-response handling, and the component reads only `$state`. The value is still the
 * server's `type:id` contentRef; the labels are humanised here, never in the component.
 */
export type ContentPickerOption = {
  value: string;
  label: string;
  /** True when the stored reference can no longer be resolved to an entry label. */
  unavailable?: boolean;
};

export type ContentPickerOptionsState = {
  items: ContentPickerOption[];
  nextCursor: string | null;
  previousCursors: Array<string | null>;
  loading: boolean;
  error: string | null;
  locale?: string;
  q?: string;
};

type PickerQuery = { locale?: string; q?: string };

const pickers = new Map<string, ActionPager<ContentAdminEntryDto, PickerQuery>>();

function optionFromEntry(entry: ContentAdminEntryDto): ContentPickerOption {
  return {
    value: `${entry.type}:${entry.id}`,
    label: `${entry.label} · ${entry.type}`,
  };
}

function pickerKeyFrom(params: unknown): string {
  const raw = (params ?? {}) as { key?: unknown };
  return typeof raw.key === "string" ? raw.key.trim() : "";
}

function pickerFor(key: string): ActionPager<ContentAdminEntryDto, PickerQuery> {
  const existing = pickers.get(key);
  if (existing) return existing;
  const fetchPage: CursorPageFetcher<ContentAdminEntryDto, PickerQuery> = ({
    query,
    cursor,
    limit,
    signal,
  }) =>
    listContentEntriesPage(
      {
        limit: limit ?? 25,
        ...(query.locale ? { locale: query.locale } : {}),
        ...(query.q ? { q: query.q } : {}),
        ...(cursor !== null ? { cursor } : {}),
      },
      { signal },
    );
  const pager = new ActionPager<ContentAdminEntryDto, PickerQuery>(fetchPage, (state, setState) => {
    setState(contentPickerStatePath(key, "options"), {
      items: state.items.map(optionFromEntry),
      nextCursor: state.nextCursor,
      previousCursors: [...state.previousCursors],
      loading: state.loading,
      error: state.error ? formatApiError(state.error) : null,
      ...(state.query.locale ? { locale: state.query.locale } : {}),
      ...(state.query.q ? { q: state.query.q } : {}),
    } satisfies ContentPickerOptionsState);
  });
  pickers.set(key, pager);
  return pager;
}

const selectionGenerations = new Map<string, number>();

/** Resolve one stored `type:id` reference to the human label and type the picker displays. */
async function resolveOption(
  contentRef: string,
  locale: string | undefined,
): Promise<ContentPickerOption> {
  const separator = contentRef.indexOf(":");
  if (separator <= 0 || separator === contentRef.length - 1) {
    return { value: contentRef, label: "", unavailable: true };
  }
  const type = contentRef.slice(0, separator);
  const id = contentRef.slice(separator + 1);
  try {
    const [entry, typeSummary] = await Promise.all([
      getContentEntry(type, id),
      getContentType(type),
    ]);
    if (!entry) return { value: contentRef, label: "", unavailable: true };
    const label = typeSummary
      ? entryLabel(entry, typeSummary.schema, locale ?? "en-US")
      : entry.key;
    return { value: contentRef, label: `${label} · ${type}` };
  } catch {
    return { value: contentRef, label: "", unavailable: true };
  }
}

export const contentPickerActions = {
  loadContentPickerOptions: (async (params, setState) => {
    const key = pickerKeyFrom(params);
    if (!key) return;
    const raw = (params ?? {}) as { locale?: unknown; q?: unknown };
    const locale =
      typeof raw.locale === "string" && raw.locale.trim() ? raw.locale.trim() : undefined;
    const q = typeof raw.q === "string" && raw.q.trim() ? raw.q.trim() : undefined;
    const query: PickerQuery = { ...(locale ? { locale } : {}), ...(q ? { q } : {}) };
    const pager = pickerFor(key).attach(setState, query);
    await applyPagerQuery(pager, query, "restart");
  }) satisfies CatalogActionHandler,

  nextContentPickerOptionsPage: (async (params, setState) => {
    const key = pickerKeyFrom(params);
    if (!key) return;
    await nextPagerPage(pickerFor(key), setState);
  }) satisfies CatalogActionHandler,

  previousContentPickerOptionsPage: (async (params, setState) => {
    const key = pickerKeyFrom(params);
    if (!key) return;
    await previousPagerPage(pickerFor(key), setState);
  }) satisfies CatalogActionHandler,

  resolveContentPickerSelection: (async (params, setState) => {
    const key = pickerKeyFrom(params);
    if (!key) return;
    const raw = (params ?? {}) as { contentRef?: unknown; locale?: unknown };
    const contentRef =
      typeof raw.contentRef === "string" && raw.contentRef.trim() ? raw.contentRef.trim() : null;
    const locale =
      typeof raw.locale === "string" && raw.locale.trim() ? raw.locale.trim() : undefined;
    const path = contentPickerStatePath(key, "selected");
    if (!contentRef) {
      setState(path, null);
      return;
    }
    const generation = (selectionGenerations.get(key) ?? 0) + 1;
    selectionGenerations.set(key, generation);
    const option = await resolveOption(contentRef, locale);
    if (selectionGenerations.get(key) !== generation) return;
    setState(path, option);
  }) satisfies CatalogActionHandler,
};

/** Tests only: drop the per-surface pagers and selection generations between cases. */
export function resetContentPickerStateForTests(): void {
  for (const pager of pickers.values()) pager.reset();
  pickers.clear();
  selectionGenerations.clear();
}
