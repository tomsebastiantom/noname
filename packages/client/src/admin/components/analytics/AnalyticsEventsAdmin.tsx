import { PERMISSIONS } from "@noname/auth";
import type { AnalyticsSession, AnalyticsSummary } from "@noname/contracts";
import { useActions, useStateValue } from "@json-render/react";
import { useEffect, useMemo, useState } from "react";
import { permissionAccessState, useAdminSession } from "../../../auth/admin-access";
import { Badge } from "../../../components/ui/badge";
import { Button } from "../../../components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "../../../components/ui/card";
import { Input } from "../../../components/ui/input";
import { useMountAction } from "../../../core/components/MountAction";
import {
  ANALYTICS_ERROR_CODES,
  ANALYTICS_SESSIONS_PAGE_SIZE,
  ANALYTICS_TIMELINE_PAGE_SIZE,
} from "../../../core/actions/analytics";
import { ADMIN_STATE } from "../../../core/admin-state";
import type { ComponentCtx } from "../../../core/components/types";
import { appLocationHref } from "../../../platform/app-navigation";
import { appHref, useAppUrlState } from "../../../platform/app-url-state";
import type {
  AnalyticsAggregationRow,
  AnalyticsEventRow,
  AnalyticsPerson,
} from "../../../data/analytics";
import {
  ANALYTICS_PAGE_SIZES,
  type AnalyticsRange,
  type AnalyticsTab,
  type AnalyticsViewState,
  analyticsEventsScopeKey,
  analyticsLoadParams,
  analyticsRangeWindow,
  analyticsViewSearch,
  classifyAnalyticsSearch,
  parseAnalyticsView,
} from "../../../lib/analytics-view";
import { AdminListState } from "../shared/AdminListState";
import { AdminPageActions, AdminPageToolbar } from "../shared/AdminPageSlots";
import { DataTable, type DataTableColumn } from "../shared/DataTable";
import { TabList } from "../shared/TabList";

const NIL_SESSION_ID = "00000000-0000-0000-0000-000000000000";

type AnalyticsEventsLabels = {
  title: string;
  description: string | null;
  sessionsPath: string;
  loadingLabel: string;
  retryLabel: string;
  sessionsLoadingLabel: string;
  timelineLoadingLabel: string;
  peopleLoadingLabel: string;
  loadFailedMessage: string;
  sessionsFailedMessage: string;
  timelineFailedMessage: string;
  peopleFailedMessage: string;
  emptyEvents: string;
  emptyEventsFiltered: string;
  emptyAggregations: string;
  emptyTimelineLabel: string;
  refreshLabel: string;
  refreshingLabel: string;
  previousPageLabel: string;
  nextPageLabel: string;
  tabsAriaLabel: string;
  eventsTabLabel: string;
  peopleTabLabel: string;
  filtersAriaLabel: string;
  dateRangeLabel: string;
  rangeAllLabel: string;
  range24hLabel: string;
  range7dLabel: string;
  range30dLabel: string;
  eventTypeFilterLabel: string;
  eventTypeFilterPlaceholder: string;
  applyFiltersLabel: string;
  sourceFilterLabel: string;
  allSourcesLabel: string;
  frontendSourceLabel: string;
  serverSourceLabel: string;
  includeReplayChunksLabel: string;
  clearFiltersLabel: string;
  searchLabel: string;
  searchPlaceholder: string;
  searchActionLabel: string;
  clearSearchLabel: string;
  invalidSearchLabel: string;
  summaryEventsLabel: string;
  summarySessionsLabel: string;
  summaryPeopleLabel: string;
  comparisonHigherTemplate: string;
  comparisonLowerTemplate: string;
  comparisonSameLabel: string;
  comparisonNewLabel: string;
  eventsOverTimeTitle: string;
  eventsOverTimeDescription: string;
  eventsChartAriaLabel: string;
  chartEmptyLabel: string;
  aggregationsTitle: string;
  aggregationsDescription: string | null;
  eventsTitle: string;
  eventsDescription: string | null;
  timestampColumnHeader: string;
  eventTypeColumnHeader: string;
  whoColumnHeader: string;
  pageColumnHeader: string;
  sourceColumnHeader: string;
  sessionColumnHeader: string;
  countColumnHeader: string;
  anonymousVisitorLabel: string;
  propertiesLabel: string;
  pageInfoEventsTemplate: string;
  pageInfoSessionsTemplate: string;
  pageInfoTimelineTemplate: string;
  pageSizeLabel: string;
  eventCountTemplate: string;
  recentPeopleTitle: string;
  recentPeopleDescription: string;
  emptyRecentPeopleLabel: string;
  recentPersonMetaTemplate: string;
  personSessionsTitle: string;
  personSessionsDescription: string;
  emptySessions: string;
  personMetaTemplate: string;
  userIdLabel: string;
  recordingBadgeLabel: string;
  recordingOpenLabel: string;
  recordingAccessLoadingLabel: string;
  recordingAccessUnavailableLabel: string;
  recordingStatusUnavailableLabel: string;
  recordingUnavailableLabel: string;
  recordingRequiresAccessLabel: string;
  sessionTimelineTitle: string;
  sessionTimelineDescription: string;
  selectSessionPrompt: string;
};

function fillTemplate(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (_match, key: string) => String(values[key] ?? ""));
}

function formatDate(value: string): string {
  return new Date(value).toLocaleString();
}

function formatShortId(value: string): string {
  return value.length > 12 ? `${value.slice(0, 12)}…` : value;
}

function eventPage(row: AnalyticsEventRow): string {
  if (row.pageKey) return row.pageKey;
  const url = row.meta.url;
  if (typeof url === "string" && url) {
    try {
      const parsed = new URL(url);
      return `${parsed.pathname}${parsed.search}` || "/";
    } catch {
      return url;
    }
  }
  return "—";
}

function eventUserId(row: AnalyticsEventRow): string | null {
  return typeof row.meta.userId === "string" && row.meta.userId ? row.meta.userId : null;
}

function messageFor(
  raw: string | null | undefined,
  labels: Pick<
    AnalyticsEventsLabels,
    "loadFailedMessage" | "sessionsFailedMessage" | "timelineFailedMessage" | "peopleFailedMessage"
  >,
): string | null {
  if (!raw) return null;
  if (raw === ANALYTICS_ERROR_CODES.load) return labels.loadFailedMessage;
  if (raw === ANALYTICS_ERROR_CODES.sessions) return labels.sessionsFailedMessage;
  if (raw === ANALYTICS_ERROR_CODES.timeline) return labels.timelineFailedMessage;
  if (raw === ANALYTICS_ERROR_CODES.people) return labels.peopleFailedMessage;
  return raw;
}

function Properties({ meta, label }: { meta: Record<string, unknown>; label: string }) {
  return (
    <details className="mt-1">
      <summary className="cursor-pointer text-xs text-muted-foreground">{label}</summary>
      <pre className="mt-1 max-w-md overflow-x-auto whitespace-pre-wrap break-words rounded-md bg-muted p-2 text-xs">
        {JSON.stringify(meta, null, 2)}
      </pre>
    </details>
  );
}

function EventsLoadingSkeleton({ label }: { label: string }) {
  return (
    <div role="status" aria-label={label} className="space-y-6">
      <span className="sr-only">{label}</span>
      <div className="grid gap-4 sm:grid-cols-3">
        {[0, 1, 2].map((card) => (
          <div key={card} className="animate-pulse rounded-lg border bg-card p-6">
            <div className="h-3 w-20 rounded bg-muted" />
            <div className="mt-4 h-8 w-24 rounded bg-muted" />
            <div className="mt-3 h-3 w-32 rounded bg-muted" />
          </div>
        ))}
      </div>
      <div className="animate-pulse rounded-lg border bg-card p-6">
        <div className="h-4 w-40 rounded bg-muted" />
        <div className="mt-3 h-3 w-56 rounded bg-muted" />
        <div className="mt-6 flex h-36 items-end gap-1">
          {[52, 78, 64, 88, 70, 58, 82].map((height, index) => (
            <div
              key={index}
              className="flex-1 rounded-t bg-muted"
              style={{ height: `${height}%` }}
            />
          ))}
        </div>
      </div>
      <div className="animate-pulse rounded-lg border bg-card p-6">
        <div className="h-4 w-32 rounded bg-muted" />
        <div className="mt-4 space-y-2">
          {[0, 1, 2, 3].map((row) => (
            <div key={row} className="h-9 w-full rounded bg-muted" />
          ))}
        </div>
      </div>
    </div>
  );
}

export function AnalyticsEventsAdmin({ props }: Readonly<ComponentCtx<AnalyticsEventsLabels>>) {
  const labels = props;
  const { execute } = useActions();
  const { loading: sessionLoading, session: adminSession, retry: retrySession } = useAdminSession();
  const replayAccess = permissionAccessState(
    sessionLoading,
    adminSession,
    PERMISSIONS.SESSION_REPLAY,
  );

  const [view, setView] = useAppUrlState<AnalyticsViewState>({
    parse: (location) => parseAnalyticsView(location.search),
    serialize: (value, location) =>
      appLocationHref({
        pathname: location.pathname,
        search: analyticsViewSearch(value),
        hash: location.hash,
      }),
  });
  const rangeWindow = useMemo(() => analyticsRangeWindow(view.range), [view.range]);
  const [typeDraft, setTypeDraft] = useState(view.eventType);
  const [searchDraft, setSearchDraft] = useState(view.query || view.session || "");
  const [searchError, setSearchError] = useState<string | null>(null);

  useEffect(() => {
    setTypeDraft(view.eventType);
    setSearchDraft(view.query || view.session || "");
  }, [view.eventType, view.query, view.session]);

  const loadParams = useMemo(() => analyticsLoadParams(view, rangeWindow), [view, rangeWindow]);
  const mountParams = useMemo(() => ({ ...loadParams }), [loadParams]);
  useMountAction("loadAnalyticsAdmin", mountParams);

  const events =
    (useStateValue(ADMIN_STATE.analytics.events) as AnalyticsEventRow[] | undefined) ?? [];
  const summary = useStateValue(ADMIN_STATE.analytics.summary) as
    AnalyticsSummary | null | undefined;
  const aggregations =
    (useStateValue(ADMIN_STATE.analytics.aggregations) as AnalyticsAggregationRow[] | undefined) ??
    [];
  const loading = (useStateValue(ADMIN_STATE.analytics.loading) as boolean | undefined) ?? true;
  const eventsScope = useStateValue(ADMIN_STATE.analytics.eventsScope) as string | undefined;
  const nextCursor = useStateValue(ADMIN_STATE.analytics.nextCursor) as string | null | undefined;
  const eventsPageIndex =
    (useStateValue(ADMIN_STATE.analytics.eventsPageIndex) as number | undefined) ?? 0;
  const eventsErrorRaw = useStateValue(ADMIN_STATE.analytics.error) as string | null | undefined;

  const sessions =
    (useStateValue(ADMIN_STATE.analytics.sessions) as AnalyticsSession[] | undefined) ?? [];
  const sessionsNextCursor = useStateValue(ADMIN_STATE.analytics.sessionsNextCursor) as
    string | null | undefined;
  const sessionsPageIndex =
    (useStateValue(ADMIN_STATE.analytics.sessionsPageIndex) as number | undefined) ?? 0;
  const sessionsLoading =
    (useStateValue(ADMIN_STATE.analytics.sessionsLoading) as boolean | undefined) ?? true;
  const sessionsErrorRaw = useStateValue(ADMIN_STATE.analytics.sessionsError) as
    string | null | undefined;
  const person = useStateValue(ADMIN_STATE.analytics.person) as AnalyticsPerson | null | undefined;
  const selectedSession = useStateValue(ADMIN_STATE.analytics.selectedSession) as
    AnalyticsSession | null | undefined;
  const selectedSessionError = useStateValue(ADMIN_STATE.analytics.selectedSessionError) as
    string | null | undefined;

  const recentPeople =
    (useStateValue(ADMIN_STATE.analytics.recentPeople) as AnalyticsPerson[] | undefined) ?? [];
  const recentPeopleLoading =
    (useStateValue(ADMIN_STATE.analytics.recentPeopleLoading) as boolean | undefined) ?? true;
  const recentPeopleErrorRaw = useStateValue(ADMIN_STATE.analytics.recentPeopleError) as
    string | null | undefined;

  const timelineEvents =
    (useStateValue(ADMIN_STATE.analytics.timelineEvents) as AnalyticsEventRow[] | undefined) ?? [];
  const timelineNextCursor = useStateValue(ADMIN_STATE.analytics.timelineNextCursor) as
    string | null | undefined;
  const timelinePageIndex =
    (useStateValue(ADMIN_STATE.analytics.timelinePageIndex) as number | undefined) ?? 0;
  const timelineLoading =
    (useStateValue(ADMIN_STATE.analytics.timelineLoading) as boolean | undefined) ?? true;
  const timelineErrorRaw = useStateValue(ADMIN_STATE.analytics.timelineError) as
    string | null | undefined;

  const eventsError = messageFor(eventsErrorRaw, labels);
  const sessionsError = messageFor(sessionsErrorRaw, labels);
  const recentPeopleError = messageFor(recentPeopleErrorRaw, labels);
  const timelineError = messageFor(timelineErrorRaw, labels);

  function commitView(next: AnalyticsViewState, options: { replace?: boolean } = {}): void {
    setView(next, options);
  }

  function switchTab(tab: AnalyticsTab): void {
    if (tab === view.tab) return;
    setSearchError(null);
    commitView({ ...view, tab });
  }

  function changeRange(range: AnalyticsRange): void {
    commitView({ ...view, range });
  }

  function clearEventsFilters(): void {
    const range: AnalyticsRange = "7d";
    setTypeDraft("");
    commitView({
      ...view,
      range,
      eventType: "",
      eventSource: "",
      includeReplayChunks: false,
    });
  }

  function applyEventType(): void {
    commitView({ ...view, eventType: typeDraft.trim() });
  }

  function clearSearch(): void {
    setSearchDraft("");
    setSearchError(null);
    commitView({ ...view, tab: "people", query: "", session: "" });
  }

  function submitSearch(): void {
    const value = searchDraft.trim();
    if (!value) {
      clearSearch();
      return;
    }
    const kind = classifyAnalyticsSearch(value);
    if (kind === "invalid" || kind === "empty") {
      setSearchError(labels.invalidSearchLabel);
      return;
    }
    setSearchError(null);
    commitView({
      ...view,
      tab: "people",
      query: kind === "session" ? "" : value,
      session: kind === "session" ? value : "",
    });
  }

  function openPerson(userId: string): void {
    setSearchError(null);
    commitView({ ...view, tab: "people", query: userId, session: "" });
  }

  function openSession(sessionId: string): void {
    if (!sessionId || sessionId === NIL_SESSION_ID) return;
    setSearchError(null);
    commitView({
      ...view,
      tab: "people",
      query: "",
      session: sessionId,
    });
  }

  function selectSession(sessionId: string): void {
    commitView({ ...view, session: sessionId });
  }

  async function refresh(): Promise<void> {
    await execute({ action: "loadAnalyticsAdmin", params: { ...loadParams } });
  }

  const currentLoading =
    view.tab === "events"
      ? loading
      : view.query || view.session
        ? sessionsLoading || timelineLoading
        : recentPeopleLoading;
  const eventsScopeReady = eventsScope === analyticsEventsScopeKey(loadParams);
  const hasEventsData = summary != null || aggregations.length > 0 || events.length > 0;

  const activeEventFilters =
    view.eventType !== "" ||
    view.eventSource !== "" ||
    view.includeReplayChunks ||
    view.range !== "7d";

  function rangeSelect() {
    return (
      <label className="flex items-center gap-2 text-xs text-muted-foreground">
        <span>{labels.dateRangeLabel}</span>
        <select
          className="h-9 rounded-md border border-input bg-background px-2 text-sm text-foreground"
          value={view.range}
          onChange={(event) => changeRange(event.target.value as AnalyticsRange)}
        >
          <option value="24h">{labels.range24hLabel}</option>
          <option value="7d">{labels.range7dLabel}</option>
          <option value="30d">{labels.range30dLabel}</option>
          <option value="all">{labels.rangeAllLabel}</option>
        </select>
      </label>
    );
  }

  function summaryComparison(
    current: number | undefined,
    previous: number | undefined,
  ): string | null {
    if (!summary?.comparison || current === undefined || previous === undefined) return null;
    if (previous === 0 && current > 0) return labels.comparisonNewLabel;
    if (current === previous) return labels.comparisonSameLabel;
    if (previous === 0) return labels.comparisonSameLabel;
    const percent = Math.round((Math.abs(current - previous) / previous) * 100);
    const template =
      current > previous ? labels.comparisonHigherTemplate : labels.comparisonLowerTemplate;
    return fillTemplate(template, { percent });
  }

  function eventPager(state: { pageIndex: number; count: number; template: string }) {
    return (
      <div className="flex w-full flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground">
          {fillTemplate(state.template, { page: state.pageIndex + 1, count: state.count })}
        </span>
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            <span>{labels.pageSizeLabel}</span>
            <select
              className="h-8 rounded-md border border-input bg-background px-2 text-xs text-foreground"
              value={view.pageSize}
              onChange={(event) => commitView({ ...view, pageSize: Number(event.target.value) })}
            >
              {ANALYTICS_PAGE_SIZES.map((size) => (
                <option key={size} value={size}>
                  {size}
                </option>
              ))}
            </select>
          </label>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={loading || eventsPageIndex === 0}
            onClick={() => void execute({ action: "previousAnalyticsEventsPage" })}
          >
            {labels.previousPageLabel}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={loading || !nextCursor}
            onClick={() => void execute({ action: "nextAnalyticsEventsPage" })}
          >
            {labels.nextPageLabel}
          </Button>
        </div>
      </div>
    );
  }

  function sessionsPager() {
    return (
      <div className="flex w-full flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground">
          {fillTemplate(labels.pageInfoSessionsTemplate, {
            page: sessionsPageIndex + 1,
            count: ANALYTICS_SESSIONS_PAGE_SIZE,
          })}
        </span>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={sessionsLoading || sessionsPageIndex === 0}
            onClick={() => void execute({ action: "previousAnalyticsSessionsPage" })}
          >
            {labels.previousPageLabel}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={sessionsLoading || !sessionsNextCursor}
            onClick={() => void execute({ action: "nextAnalyticsSessionsPage" })}
          >
            {labels.nextPageLabel}
          </Button>
        </div>
      </div>
    );
  }

  function timelinePager() {
    return (
      <div className="flex w-full flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground">
          {fillTemplate(labels.pageInfoTimelineTemplate, {
            page: timelinePageIndex + 1,
            count: ANALYTICS_TIMELINE_PAGE_SIZE,
          })}
        </span>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={timelineLoading || timelinePageIndex === 0}
            onClick={() => void execute({ action: "previousAnalyticsTimelinePage" })}
          >
            {labels.previousPageLabel}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={timelineLoading || !timelineNextCursor}
            onClick={() => void execute({ action: "nextAnalyticsTimelinePage" })}
          >
            {labels.nextPageLabel}
          </Button>
        </div>
      </div>
    );
  }

  const aggregationColumns: DataTableColumn<AnalyticsAggregationRow>[] = [
    {
      key: "key",
      header: labels.eventTypeColumnHeader,
      cell: (row) => (
        <button
          type="button"
          className="font-mono text-xs underline-offset-2 hover:underline"
          title={row.key}
          onClick={() => commitView({ ...view, eventType: row.key, tab: "events" })}
        >
          {row.key || "—"}
        </button>
      ),
    },
    {
      key: "count",
      header: labels.countColumnHeader,
      cell: (row) => row.count.toLocaleString(),
    },
  ];

  const eventColumns: DataTableColumn<AnalyticsEventRow>[] = [
    {
      key: "timestamp",
      header: labels.timestampColumnHeader,
      cell: (row) => formatDate(row.timestamp),
    },
    {
      key: "eventType",
      header: labels.eventTypeColumnHeader,
      cell: (row) => (
        <div className="min-w-0">
          <span className="break-all font-mono text-xs">{row.eventType}</span>
          <Properties meta={row.meta} label={labels.propertiesLabel} />
        </div>
      ),
    },
    {
      key: "who",
      header: labels.whoColumnHeader,
      cell: (row) => {
        const userId = eventUserId(row);
        const profileLabel = row.userDisplayName || row.userEmail || null;
        return userId ? (
          <Button
            type="button"
            variant="link"
            size="sm"
            className="h-auto max-w-40 justify-start p-0 font-mono text-xs"
            title={userId}
            onClick={() => openPerson(userId)}
          >
            {profileLabel ?? formatShortId(userId)}
          </Button>
        ) : (
          <span className="text-xs text-muted-foreground">{labels.anonymousVisitorLabel}</span>
        );
      },
    },
    {
      key: "page",
      header: labels.pageColumnHeader,
      cell: (row) => {
        const page = eventPage(row);
        return (
          <span className="block max-w-48 truncate font-mono text-xs" title={page}>
            {page}
          </span>
        );
      },
    },
    {
      key: "eventSource",
      header: labels.sourceColumnHeader,
      cell: (row) => row.eventSource,
    },
    {
      key: "sessionId",
      header: labels.sessionColumnHeader,
      cell: (row) =>
        row.sessionId && row.sessionId !== NIL_SESSION_ID ? (
          <Button
            type="button"
            variant="link"
            size="sm"
            className="h-auto p-0 font-mono text-xs"
            title={row.sessionId}
            onClick={() => openSession(row.sessionId)}
          >
            {formatShortId(row.sessionId)}…
          </Button>
        ) : (
          <span className="text-muted-foreground">—</span>
        ),
    },
  ];

  function renderSummary() {
    if (!summary) return null;
    const cards = [
      {
        label: labels.summaryEventsLabel,
        value: summary.totalEvents,
        previous: summary.comparison?.totalEvents,
      },
      {
        label: labels.summarySessionsLabel,
        value: summary.totalSessions,
        previous: summary.comparison?.totalSessions,
      },
      {
        label: labels.summaryPeopleLabel,
        value: summary.totalPeople,
        previous: summary.comparison?.totalPeople,
      },
    ];
    const maxCount = Math.max(1, ...summary.buckets.map((bucket) => bucket.count));
    return (
      <>
        <div className="grid gap-4 sm:grid-cols-3">
          {cards.map((card) => {
            const comparison = summaryComparison(card.value, card.previous);
            return (
              <Card key={card.label}>
                <CardHeader className="pb-2">
                  <CardDescription>{card.label}</CardDescription>
                  <CardTitle className="text-3xl">{card.value.toLocaleString()}</CardTitle>
                </CardHeader>
                {comparison ? (
                  <CardContent className="pt-0 text-xs text-muted-foreground">
                    {comparison}
                  </CardContent>
                ) : null}
              </Card>
            );
          })}
        </div>
        <Card>
          <CardHeader>
            <CardTitle>{labels.eventsOverTimeTitle}</CardTitle>
            <CardDescription>{labels.eventsOverTimeDescription}</CardDescription>
          </CardHeader>
          <CardContent>
            {summary.buckets.length === 0 ? (
              <p className="text-sm text-muted-foreground">{labels.chartEmptyLabel}</p>
            ) : (
              <div
                role="img"
                aria-label={labels.eventsChartAriaLabel}
                className="flex h-36 items-end gap-1"
              >
                {summary.buckets.map((bucket) => (
                  <div
                    key={bucket.start}
                    aria-hidden="true"
                    title={`${formatDate(bucket.start)}: ${bucket.count}`}
                    className="min-w-1 flex-1 rounded-t bg-primary/70"
                    style={{
                      height: `${Math.max(4, Math.round((bucket.count / maxCount) * 100))}%`,
                    }}
                  />
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </>
    );
  }

  function renderEvents() {
    if (!eventsScopeReady || (loading && !hasEventsData)) {
      return <EventsLoadingSkeleton label={labels.loadingLabel} />;
    }
    return (
      <div className="space-y-6">
        {renderSummary()}
        <Card>
          <CardHeader>
            <CardTitle>{labels.aggregationsTitle}</CardTitle>
            {labels.aggregationsDescription ? (
              <CardDescription>{labels.aggregationsDescription}</CardDescription>
            ) : null}
          </CardHeader>
          <CardContent>
            {aggregations.length > 0 ? (
              <DataTable
                columns={aggregationColumns}
                rows={aggregations}
                rowKey={(row) => row.key}
              />
            ) : (
              <p className="text-sm text-muted-foreground">{labels.emptyAggregations}</p>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>{labels.eventsTitle}</CardTitle>
            {labels.eventsDescription ? (
              <CardDescription>{labels.eventsDescription}</CardDescription>
            ) : null}
          </CardHeader>
          <CardContent>
            <AdminListState
              loading={loading}
              error={eventsError}
              itemCount={events.length}
              hasFilters={activeEventFilters}
              loadingLabel={labels.loadingLabel}
              retryLabel={labels.retryLabel}
              onRetry={() => void refresh()}
              emptyMessage={labels.emptyEvents}
              noMatchesMessage={labels.emptyEventsFiltered}
              clearFiltersLabel={labels.clearFiltersLabel}
              onClearFilters={clearEventsFilters}
              pagination={eventPager({
                pageIndex: eventsPageIndex,
                count: view.pageSize,
                template: labels.pageInfoEventsTemplate,
              })}
            >
              <DataTable columns={eventColumns} rows={events} rowKey={(row) => row.eventId} />
            </AdminListState>
          </CardContent>
        </Card>
      </div>
    );
  }

  function personTitle(personRow: AnalyticsPerson): string {
    return personRow.userDisplayName || personRow.userEmail || personRow.userId;
  }

  function renderPeopleEmptyState() {
    return (
      <div className="space-y-6">
        {searchError ? (
          <p role="alert" className="text-sm text-destructive">
            {searchError}
          </p>
        ) : null}
        <Card>
          <CardHeader>
            <CardTitle>{labels.recentPeopleTitle}</CardTitle>
            <CardDescription>{labels.recentPeopleDescription}</CardDescription>
          </CardHeader>
          <CardContent>
            <AdminListState
              loading={recentPeopleLoading}
              error={recentPeopleError}
              itemCount={recentPeople.length}
              loadingLabel={labels.peopleLoadingLabel}
              retryLabel={labels.retryLabel}
              onRetry={() => void refresh()}
              emptyMessage={labels.emptyRecentPeopleLabel}
            >
              <ul className="divide-y rounded-md border">
                {recentPeople.map((recent) => (
                  <li key={recent.userId}>
                    <button
                      type="button"
                      className="flex w-full flex-col items-start gap-1 px-4 py-3 text-left hover:bg-muted/50"
                      onClick={() => openPerson(recent.userId)}
                    >
                      <span className="text-sm font-medium">{personTitle(recent)}</span>
                      {recent.userDisplayName && recent.userEmail ? (
                        <span className="text-xs text-muted-foreground">{recent.userEmail}</span>
                      ) : null}
                      <span className="text-xs text-muted-foreground">
                        {fillTemplate(labels.recentPersonMetaTemplate, {
                          sessions: recent.sessionCount,
                          events: recent.eventCount,
                          lastSeen: formatDate(recent.lastSeen),
                        })}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </AdminListState>
          </CardContent>
        </Card>
      </div>
    );
  }

  function renderPeople() {
    if (!view.query && !view.session) return renderPeopleEmptyState();
    return (
      <div className="space-y-6">
        {searchError ? (
          <p role="alert" className="text-sm text-destructive">
            {searchError}
          </p>
        ) : null}
        {person ? (
          <Card>
            <CardHeader>
              <CardTitle>{personTitle(person)}</CardTitle>
              {person.userDisplayName && person.userEmail ? (
                <CardDescription>{person.userEmail}</CardDescription>
              ) : null}
            </CardHeader>
            <CardContent className="space-y-1 text-sm">
              <p>
                {fillTemplate(labels.personMetaTemplate, {
                  sessions: person.sessionCount,
                  events: person.eventCount,
                  firstSeen: formatDate(person.firstSeen),
                  lastSeen: formatDate(person.lastSeen),
                })}
              </p>
              <p className="text-xs text-muted-foreground">
                {labels.userIdLabel}: <span className="font-mono">{person.userId}</span>
              </p>
            </CardContent>
          </Card>
        ) : null}
        <Card>
          <CardHeader>
            <CardTitle>{labels.personSessionsTitle}</CardTitle>
            <CardDescription>{labels.personSessionsDescription}</CardDescription>
          </CardHeader>
          <CardContent>
            <AdminListState
              loading={sessionsLoading}
              error={sessionsError}
              itemCount={sessions.length}
              loadingLabel={labels.sessionsLoadingLabel}
              retryLabel={labels.retryLabel}
              onRetry={() => void refresh()}
              emptyMessage={labels.emptySessions}
              pagination={sessionsPager()}
            >
              <div className="space-y-2">
                {sessions.map((session) => {
                  const selected = session.sessionId === view.session;
                  return (
                    <button
                      key={session.sessionId}
                      type="button"
                      aria-pressed={selected}
                      className={`flex w-full flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 text-left text-sm transition-colors ${
                        selected ? "border-primary bg-muted/60" : "border-border hover:bg-muted/40"
                      }`}
                      onClick={() => selectSession(session.sessionId)}
                    >
                      <span className="min-w-0 space-y-1">
                        <span className="block text-xs text-muted-foreground">
                          {formatDate(session.firstTimestamp)} → {formatDate(session.lastTimestamp)}
                        </span>
                        <span className="block font-mono text-xs" title={session.sessionId}>
                          {formatShortId(session.sessionId)}…
                        </span>
                      </span>
                      <span className="flex flex-wrap items-center gap-2">
                        <span className="text-xs text-muted-foreground">
                          {fillTemplate(labels.eventCountTemplate, { count: session.eventCount })}
                        </span>
                        {session.hasRecording ? (
                          <Badge variant="secondary">{labels.recordingBadgeLabel}</Badge>
                        ) : null}
                      </span>
                    </button>
                  );
                })}
              </div>
            </AdminListState>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="space-y-1">
                <CardTitle>{labels.sessionTimelineTitle}</CardTitle>
                <CardDescription>{labels.sessionTimelineDescription}</CardDescription>
              </div>
              {view.session ? (
                selectedSession?.hasRecording ? (
                  replayAccess === "allowed" ? (
                    <Button asChild variant="outline" size="sm">
                      <a
                        href={appHref(props.sessionsPath, {
                          session: view.session,
                          from:
                            rangeWindow.from ??
                            new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString(),
                          to: rangeWindow.to ?? new Date().toISOString(),
                          tab: "replay",
                        })}
                      >
                        {labels.recordingOpenLabel}
                      </a>
                    </Button>
                  ) : replayAccess === "loading" ? (
                    <span role="status" className="text-xs text-muted-foreground">
                      {labels.recordingAccessLoadingLabel}
                    </span>
                  ) : replayAccess === "unavailable" ? (
                    <span className="flex items-center gap-1 text-xs text-muted-foreground">
                      {labels.recordingAccessUnavailableLabel}
                      <Button
                        type="button"
                        variant="link"
                        size="sm"
                        className="h-auto p-0 text-xs"
                        onClick={retrySession}
                      >
                        {labels.retryLabel}
                      </Button>
                    </span>
                  ) : (
                    <span className="text-xs text-muted-foreground" role="note">
                      {labels.recordingRequiresAccessLabel}
                    </span>
                  )
                ) : selectedSession ? (
                  <span className="text-xs text-muted-foreground">
                    {labels.recordingUnavailableLabel}
                  </span>
                ) : selectedSessionError ? (
                  <span className="text-xs text-muted-foreground">
                    {labels.recordingStatusUnavailableLabel}
                  </span>
                ) : null
              ) : null}
            </div>
          </CardHeader>
          <CardContent>
            {!view.session ? (
              <p className="text-sm text-muted-foreground">{labels.selectSessionPrompt}</p>
            ) : (
              <AdminListState
                loading={timelineLoading}
                error={timelineError}
                itemCount={timelineEvents.length}
                loadingLabel={labels.timelineLoadingLabel}
                retryLabel={labels.retryLabel}
                onRetry={() => void refresh()}
                emptyMessage={labels.emptyTimelineLabel}
                pagination={timelinePager()}
              >
                <ol className="space-y-2">
                  {timelineEvents.map((event) => (
                    <li key={event.eventId} className="rounded-md border px-3 py-2">
                      <div className="flex flex-wrap items-center gap-2 text-sm">
                        <time className="text-xs text-muted-foreground" dateTime={event.timestamp}>
                          {formatDate(event.timestamp)}
                        </time>
                        <span className="font-mono text-xs">{event.eventType}</span>
                        <span className="text-xs text-muted-foreground">{event.eventSource}</span>
                      </div>
                      <Properties meta={event.meta} label={labels.propertiesLabel} />
                    </li>
                  ))}
                </ol>
              </AdminListState>
            )}
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <AdminPageActions>
        <Button
          type="button"
          variant="outline"
          disabled={currentLoading}
          onClick={() => void refresh()}
        >
          {currentLoading ? labels.refreshingLabel : labels.refreshLabel}
        </Button>
      </AdminPageActions>

      <AdminPageToolbar>
        {view.tab === "events" ? (
          <form
            aria-label={labels.filtersAriaLabel}
            className="flex flex-wrap items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              applyEventType();
            }}
          >
            {rangeSelect()}
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              <span>{labels.eventTypeFilterLabel}</span>
              <Input
                type="text"
                value={typeDraft}
                onChange={(event) => setTypeDraft(event.target.value)}
                placeholder={labels.eventTypeFilterPlaceholder}
                className="h-9 w-52 font-mono text-xs"
              />
            </label>
            <Button type="submit" variant="outline" size="sm">
              {labels.applyFiltersLabel}
            </Button>
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              <span>{labels.sourceFilterLabel}</span>
              <select
                className="h-9 rounded-md border border-input bg-background px-2 text-sm text-foreground"
                value={view.eventSource}
                onChange={(event) =>
                  commitView({
                    ...view,
                    eventSource: event.target.value as AnalyticsViewState["eventSource"],
                  })
                }
              >
                <option value="">{labels.allSourcesLabel}</option>
                <option value="frontend">{labels.frontendSourceLabel}</option>
                <option value="server">{labels.serverSourceLabel}</option>
              </select>
            </label>
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              <input
                type="checkbox"
                checked={view.includeReplayChunks}
                onChange={(event) =>
                  commitView({ ...view, includeReplayChunks: event.target.checked })
                }
              />
              <span>{labels.includeReplayChunksLabel}</span>
            </label>
            {activeEventFilters ? (
              <Button type="button" variant="ghost" size="sm" onClick={clearEventsFilters}>
                {labels.clearFiltersLabel}
              </Button>
            ) : null}
          </form>
        ) : (
          <form
            aria-label={labels.searchLabel}
            className="flex flex-wrap items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              submitSearch();
            }}
          >
            {rangeSelect()}
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              <span>{labels.searchLabel}</span>
              <Input
                type="search"
                value={searchDraft}
                onChange={(event) => {
                  setSearchDraft(event.target.value);
                  if (searchError) setSearchError(null);
                }}
                placeholder={labels.searchPlaceholder}
                className="h-9 w-64"
              />
            </label>
            <Button type="submit" variant="outline" size="sm">
              {labels.searchActionLabel}
            </Button>
            {view.query || view.session ? (
              <Button type="button" variant="ghost" size="sm" onClick={clearSearch}>
                {labels.clearSearchLabel}
              </Button>
            ) : null}
          </form>
        )}
      </AdminPageToolbar>

      <TabList
        idPrefix="analytics"
        ariaLabel={labels.tabsAriaLabel}
        active={view.tab}
        tabs={[
          { id: "events", label: labels.eventsTabLabel },
          { id: "people", label: labels.peopleTabLabel },
        ]}
        onChange={(id) => switchTab(id as AnalyticsTab)}
      />

      <div
        role="tabpanel"
        id={`analytics-panel-${view.tab}`}
        aria-labelledby={`analytics-tab-${view.tab}`}
        className="space-y-4"
      >
        {view.tab === "events" ? renderEvents() : renderPeople()}
      </div>
    </div>
  );
}
