import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import { CursorPager, type CursorPageFetcher } from "../../../lib/pagination";

export interface CursorPagerHookOptions<T, Q> {
  query: Q;
  limit?: number;
  fetchPage: CursorPageFetcher<T, Q>;
}

/**
 * React binding for the shared `CursorPager` state machine. The pager instance (cursor history,
 * generation marker, loading/error state) lives for the component lifetime; equal queries are a
 * no-op inside `setQuery`, and a changed query resets to the first page.
 */
export function useCursorPager<T, Q>(options: CursorPagerHookOptions<T, Q>) {
  const fetchRef = useRef(options.fetchPage);
  fetchRef.current = options.fetchPage;
  const pagerRef = useRef<CursorPager<T, Q> | null>(null);
  if (pagerRef.current === null) {
    pagerRef.current = new CursorPager<T, Q>({
      query: options.query,
      ...(options.limit !== undefined ? { limit: options.limit } : {}),
      fetchPage: (request) => fetchRef.current(request),
    });
  }
  const pager = pagerRef.current;
  const subscribe = useCallback((listener: () => void) => pager.subscribe(listener), [pager]);
  const getSnapshot = useCallback(() => pager.getState(), [pager]);
  const state = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  // First load and first-page reset when the applied query changes. New object identities with
  // equal values are ignored by CursorPager's canonical query key.
  useEffect(() => {
    void pager.setQuery(options.query);
  }, [pager, options.query]);

  useEffect(() => () => pager.dispose(), [pager]);

  return { pager, state };
}
