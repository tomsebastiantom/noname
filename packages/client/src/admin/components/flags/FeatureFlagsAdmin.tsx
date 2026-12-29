import { FLAG_LIST_DEFAULT_LIMIT, MAX_FLAG_SEARCH_LENGTH } from "@noname/contracts";
import { useActions, useStateValue } from "@json-render/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAdminRouteState } from "../../../auth/admin-access";
import { Alert, AlertDescription } from "../../../components/ui/alert";
import { Badge } from "../../../components/ui/badge";
import { Button } from "../../../components/ui/button";
import { Card, CardContent } from "../../../components/ui/card";
import { Input } from "../../../components/ui/input";
import { ADMIN_STATE } from "../../../core/admin-state";
import type { ComponentCtx } from "../../../core/components/types";
import { useMountAction } from "../../../core/components/MountAction";
import { useCatalogSubmit } from "../../../core/use-catalog-submit";
import type { FlagRow } from "../../../data/flags";
import { fillLabelTemplate } from "../../../lib/label-template";
import { useDebouncedValue } from "../../../lib/use-debounced-value";
import { appLocationHref, getAppLocation } from "../../../platform/app-navigation";
import { useAppUrlState } from "../../../platform/app-url-state";
import { AdminListState } from "../shared/AdminListState";
import { AdminPageToolbar } from "../shared/AdminPageSlots";
import { AdminWriteScope } from "../shared/AdminWriteScope";
import { FlagDetail } from "./FlagDetail";
import { flagStatusText, flagTypeText, flagValueText } from "./flag-display";
import type { FeatureFlagsAdminLabels } from "./flags-labels";
import {
  clearFlagListFilters,
  flagsPagerQuery,
  hasFlagListFilters,
  parseFlagListFilters,
  serializeFlagListFilters,
  type FlagsListFilters,
} from "./flags-url";
import {
  canQuickToggle,
  flagValueSummary,
  quickToggleUpdate,
  quickToggleValue,
} from "./flags-model";

const SEARCH_DEBOUNCE_MS = 300;

function formatNumber(value: number): string {
  return value.toLocaleString("en-US");
}

export function FeatureFlagsAdmin({ props }: ComponentCtx<FeatureFlagsAdminLabels>) {
  const labels = props;
  // The panel is in the document, so the page may open; the state only decides whether the write controls may be used.
  const write = useAdminRouteState("flags");
  const catalog = useCatalogSubmit();
  const { submit, error } = catalog;
  const { execute } = useActions();

  // URL-owned filters survive reload/Back; the opaque cursor stays in CursorPager history.
  const [filters, setFilters] = useAppUrlState<FlagsListFilters>({
    parse: parseFlagListFilters,
    serialize: serializeFlagListFilters,
  });
  const pagerQuery = useMemo(() => flagsPagerQuery(filters), [filters]);
  useMountAction("listFlags", { ...pagerQuery });
  const [searchDraft, setSearchDraft] = useState(filters.q);
  useEffect(() => setSearchDraft(filters.q), [filters.q]);
  const debouncedSearch = useDebouncedValue(searchDraft.trim(), SEARCH_DEBOUNCE_MS);
  // A URL-driven q change (Back, a shared link, Enter) supersedes a pending local debounce. The
  // flag is derived from the previous rendered URL so an older timer cannot write the old q back.
  const previousUrlQRef = useRef(filters.q);
  const urlQChanged = previousUrlQRef.current !== filters.q;
  const applyFilters = useCallback(
    (next: FlagsListFilters) => {
      setFilters(next, { replace: true });
    },
    [setFilters],
  );
  useEffect(() => {
    if (urlQChanged) {
      previousUrlQRef.current = filters.q;
      return;
    }
    // Only the settled draft may write. A URL change also changes filters.q while debouncedSearch
    // may still hold an older draft; that stale value must not undo the newer state.
    if (debouncedSearch !== searchDraft.trim() || debouncedSearch === filters.q) return;
    applyFilters({ ...filters, q: debouncedSearch });
  }, [applyFilters, debouncedSearch, filters, searchDraft, urlQChanged]);
  useEffect(() => {
    const current = getAppLocation();
    const canonical = serializeFlagListFilters(filters, current);
    if (canonical !== appLocationHref(current)) setFilters(filters, { replace: true });
  }, [filters, setFilters]);

  const flags = (useStateValue(ADMIN_STATE.flags.flags) as FlagRow[] | undefined) ?? [];
  const selectedId = useStateValue(ADMIN_STATE.flags.selectedId) as string | null | undefined;
  const loading = (useStateValue(ADMIN_STATE.flags.loading) as boolean | undefined) ?? true;
  const nextCursor = useStateValue(ADMIN_STATE.flags.nextCursor) as string | null | undefined;
  const total = useStateValue(ADMIN_STATE.flags.total) as number | null | undefined;
  const pageCursors = useStateValue(ADMIN_STATE.flags.pageCursors) as
    Array<string | null> | undefined;
  const pageIndex = Math.max(0, (pageCursors?.length ?? 1) - 1);
  const hasPreviousPage = pageIndex > 0;
  const loadError = useStateValue(ADMIN_STATE.flags.error) as string | null | undefined;
  const [toggling, setToggling] = useState<string | null>(null);

  const hasFilters = hasFlagListFilters(filters);
  const totalValue = total ?? null;
  const pageCount =
    totalValue === null ? null : Math.max(1, Math.ceil(totalValue / FLAG_LIST_DEFAULT_LIMIT));
  const showPager = totalValue !== null && totalValue > FLAG_LIST_DEFAULT_LIMIT;
  const rangeStart = pageIndex * FLAG_LIST_DEFAULT_LIMIT + 1;
  const rangeEnd =
    totalValue === null
      ? rangeStart
      : Math.min(totalValue, rangeStart + Math.max(0, flags.length - 1));
  const pagerSummary =
    showPager && totalValue !== null && pageCount !== null
      ? fillLabelTemplate(labels.pageSummaryTemplate, {
          start: formatNumber(rangeStart),
          end: formatNumber(rangeEnd),
          total: formatNumber(totalValue),
          page: formatNumber(pageIndex + 1),
          pages: formatNumber(pageCount),
        })
      : null;

  function commitSearchImmediately() {
    const next = searchDraft.trim();
    setSearchDraft(next);
    if (next !== filters.q) applyFilters({ ...filters, q: next });
  }

  function clearFilters() {
    setSearchDraft("");
    applyFilters(clearFlagListFilters());
  }

  async function toggleDefault(flag: FlagRow) {
    const current = quickToggleValue(flag);
    if (current === null) return;
    await submit({
      action: "updateFlag",
      params: { flagId: flag.id, ...quickToggleUpdate(flag, !current) },
      onPendingChange: (pending) => setToggling(pending ? flag.id : null),
    });
  }

  function openDetail(flag: FlagRow): void {
    void execute({ action: "loadFlagDetail", params: { flagId: flag.id } });
    void execute({ action: "loadFlagHistory", params: { flagId: flag.id } });
  }

  return (
    <>
      <AdminPageToolbar>
        <label className="text-sm" htmlFor="flags-search">
          <span className="block text-muted-foreground">{labels.searchLabel}</span>
          <Input
            id="flags-search"
            className="h-9 w-56"
            value={searchDraft}
            placeholder={labels.searchPlaceholder}
            maxLength={MAX_FLAG_SEARCH_LENGTH}
            onChange={(event) => setSearchDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                commitSearchImmediately();
              }
            }}
          />
        </label>
        <label className="text-sm" htmlFor="flags-status-filter">
          <span className="block text-muted-foreground">{labels.statusLabel}</span>
          <select
            id="flags-status-filter"
            className="h-9 rounded-md border border-input bg-background px-2 text-sm"
            value={filters.status}
            onChange={(event) => {
              const value = event.target.value;
              if (
                value === "" ||
                value === "active" ||
                value === "inactive" ||
                value === "archived"
              ) {
                applyFilters({ ...filters, status: value });
              }
            }}
          >
            <option value="">{labels.allLabel}</option>
            <option value="active">{labels.statusActiveLabel}</option>
            <option value="inactive">{labels.statusInactiveLabel}</option>
            <option value="archived">{labels.statusArchivedLabel}</option>
          </select>
        </label>
        <label className="text-sm" htmlFor="flags-type-filter">
          <span className="block text-muted-foreground">{labels.typeLabel}</span>
          <select
            id="flags-type-filter"
            className="h-9 rounded-md border border-input bg-background px-2 text-sm"
            value={filters.type}
            onChange={(event) => {
              const value = event.target.value;
              if (
                value === "" ||
                value === "boolean" ||
                value === "multivariate" ||
                value === "percentage"
              ) {
                applyFilters({ ...filters, type: value });
              }
            }}
          >
            <option value="">{labels.allLabel}</option>
            <option value="boolean">{labels.typeBooleanLabel}</option>
            <option value="multivariate">{labels.typeMultivariateLabel}</option>
            <option value="percentage">{labels.typePercentageLabel}</option>
          </select>
        </label>
        <Button type="button" variant="outline" disabled={!hasFilters} onClick={clearFilters}>
          {labels.clearFiltersLabel}
        </Button>
      </AdminPageToolbar>
      <AdminWriteScope state={write.state} onRetry={write.retry}>
        <div className="space-y-6">
          <Card>
            <CardContent className="space-y-4 p-6">
              {error ? (
                <Alert variant="destructive">
                  <AlertDescription>{error}</AlertDescription>
                </Alert>
              ) : null}
              <AdminListState
                loading={loading}
                error={loadError}
                itemCount={flags.length}
                hasFilters={hasFilters}
                loadingLabel={labels.loadingLabel}
                retryLabel={labels.retryLabel}
                onRetry={() => void execute({ action: "retryFlags" })}
                emptyMessage={labels.empty}
                noMatchesMessage={labels.noMatchesLabel}
                clearFiltersLabel={labels.clearFiltersLabel}
                onClearFilters={clearFilters}
                pagination={
                  showPager && pagerSummary ? (
                    <footer className="flex w-full flex-wrap items-center justify-between gap-2 text-sm">
                      <span className="text-muted-foreground">{pagerSummary}</span>
                      <div className="flex items-center gap-2">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={loading || pageIndex === 0}
                          onClick={() => void execute({ action: "firstFlagsPage" })}
                        >
                          {labels.firstPageLabel}
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={loading || !hasPreviousPage}
                          onClick={() => void execute({ action: "previousFlagsPage" })}
                        >
                          {labels.previousLabel}
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={loading || !nextCursor}
                          onClick={() => void execute({ action: "nextFlagsPage" })}
                        >
                          {labels.nextLabel}
                        </Button>
                      </div>
                    </footer>
                  ) : undefined
                }
              >
                <ul className="divide-y rounded-md border">
                  {flags.map((flag) => {
                    const summary = flagValueSummary(flag);
                    const summaryLabel =
                      summary.kind === "targeted"
                        ? labels.targetedLabel
                        : flagValueText(summary.value, labels);
                    const quickToggleAvailable = canQuickToggle(flag);
                    const quickToggleCurrent = quickToggleAvailable ? quickToggleValue(flag) : null;
                    const noQuickToggleHint =
                      flag.status === "active"
                        ? labels.noQuickToggleHint
                        : labels.statusNoQuickToggleHint;
                    return (
                      <li
                        key={flag.id}
                        className="flex flex-wrap items-start justify-between gap-3 px-4 py-3"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="font-mono text-sm font-medium">{flag.key}</p>
                          {flag.description ? (
                            <p className="text-sm text-muted-foreground">{flag.description}</p>
                          ) : null}
                          <div className="mt-1 flex flex-wrap gap-2">
                            <Badge variant="outline">{flagTypeText(flag.type, labels)}</Badge>
                            <Badge variant={flag.status === "active" ? "default" : "secondary"}>
                              {flagStatusText(flag.status, labels)}
                            </Badge>
                            <Badge variant={summary.kind === "targeted" ? "outline" : "secondary"}>
                              {summaryLabel}
                            </Badge>
                          </div>
                        </div>
                        <div className="flex max-w-md flex-wrap items-center justify-end gap-2">
                          {quickToggleAvailable ? (
                            <Button
                              type="button"
                              variant={quickToggleCurrent === true ? "outline" : "default"}
                              disabled={toggling === flag.id}
                              onClick={() => void toggleDefault(flag)}
                            >
                              {toggling === flag.id
                                ? labels.togglingLabel
                                : quickToggleCurrent === true
                                  ? labels.setDefaultOffLabel
                                  : labels.setDefaultOnLabel}
                            </Button>
                          ) : (
                            <p className="max-w-xs text-xs text-muted-foreground">
                              {noQuickToggleHint}
                            </p>
                          )}
                          <Button type="button" variant="outline" onClick={() => openDetail(flag)}>
                            {labels.editLabel}
                          </Button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </AdminListState>
            </CardContent>
          </Card>
          <FlagDetail key={selectedId ?? "closed"} labels={labels} />
        </div>
      </AdminWriteScope>
    </>
  );
}
