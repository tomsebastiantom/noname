import { useActions, useStateValue } from "@json-render/react";
import type { ReplayPrivacyPolicy } from "@noname/browser-sdk";
import type { AdminComponentProps } from "@noname/catalog";
import type {
  ErrorOccurrence,
  RequestTraceSummary,
  SessionDetail,
  SessionSummary,
  SessionTimelineEntry,
} from "@noname/contracts";
import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { permissionAccessState, useAdminSession } from "../../../auth/admin-access";
import { PERMISSIONS, sessionHasPermission } from "../../../auth/team-users";
import { Alert, AlertDescription } from "../../../components/ui/alert";
import { Button } from "../../../components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "../../../components/ui/card";
import { Input } from "../../../components/ui/input";
import { ADMIN_STATE } from "../../../core/admin-state";
import { SESSION_ERROR_CODES } from "../../../core/actions/sessions";
import { useMountAction } from "../../../core/components/MountAction";
import type { ComponentCtx } from "../../../core/components/types";
import type {
  ReplayPlaybackState,
  ReplayRetentionApply,
  ReplayRetentionUsage,
} from "../../../data/session-replay";
import { fillLabelTemplate } from "../../../lib/label-template";
import { useAppUrlState } from "../../../platform/app-url-state";
import { RecordingPrivacyDialog, RecordingPrivacyStatus } from "../replay/ReplayPrivacy";
import { AdminListState } from "../shared/AdminListState";
import { DataTable, type DataTableColumn } from "../shared/DataTable";
import { PagerButtons } from "../shared/PagerButtons";
import { TabList } from "../shared/TabList";
import { SessionErrorsPanel } from "./SessionErrorsPanel";
import { SessionReplayPanel } from "./SessionReplayPanel";
import { SessionRequestsPanel } from "./SessionRequestsPanel";
import { SessionTimeline } from "./SessionTimeline";
import {
  EMPTY_SESSION_RANGE,
  SESSION_RANGES,
  parseSessionsView,
  sessionRangeWindow,
  sessionsViewHref,
  sessionsViewWindow,
  type SessionRange,
  type SessionTab,
  type SessionsView,
} from "./sessions-url";

type SessionsLabels = AdminComponentProps<"SessionsAdmin">;

function shortSessionId(sessionId: string): string {
  const tail = sessionId.replace(/[^A-Za-z0-9]/g, "").slice(-4).toUpperCase();
  return tail || "----";
}

function sessionIdentityText(session: SessionSummary, anonymousLabel: string): string {
  if (!session.userId) return `${anonymousLabel} #${shortSessionId(session.sessionId)}`;
  if (session.userDisplayName && session.userEmail) {
    return `${session.userDisplayName} <${session.userEmail}>`;
  }
  return session.userEmail ?? session.userDisplayName ?? session.userId;
}

function formatDuration(ms: number, labels: SessionsLabels): string {
  const totalSeconds = Math.max(0, Math.round(ms / 1000));
  if (totalSeconds < 60) {
    return fillLabelTemplate(labels.durationSecondsTemplate, { seconds: totalSeconds });
  }
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) {
    return fillLabelTemplate(labels.durationHoursMinutesTemplate, { hours, minutes });
  }
  return fillLabelTemplate(labels.durationMinutesSecondsTemplate, { minutes, seconds });
}

function formatBytes(bytes: number, labels: SessionsLabels): string {
  if (bytes < 1024) return `${bytes} ${labels.byteUnitBytesLabel}`;
  const units = [
    labels.byteUnitKilobytesLabel,
    labels.byteUnitMegabytesLabel,
    labels.byteUnitGigabytesLabel,
    labels.byteUnitTerabytesLabel,
  ];
  let value = bytes / 1024;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value.toFixed(value >= 10 ? 0 : 1)} ${units[index]}`;
}

function listErrorText(labels: SessionsLabels, code: string | null | undefined): string | null {
  if (!code) return null;
  if (code === SESSION_ERROR_CODES.list) return labels.loadFailedMessage;
  return code;
}

function detailErrorText(labels: SessionsLabels, code: string | null | undefined): string | null {
  if (!code) return null;
  if (code === SESSION_ERROR_CODES.notFound) return labels.sessionNoLongerAvailableMessage;
  if (code === SESSION_ERROR_CODES.detail) return labels.sessionDetailFailedMessage;
  return code;
}

function sectionErrorText(labels: SessionsLabels, code: string | null | undefined): string | null {
  if (!code) return null;
  if (code === SESSION_ERROR_CODES.timeline) return labels.sessionTimelineFailedMessage;
  if (code === SESSION_ERROR_CODES.errors) return labels.sessionErrorsFailedMessage;
  if (code === SESSION_ERROR_CODES.requests) return labels.sessionRequestsFailedMessage;
  return code;
}

function RetentionControls({
  labels,
  retention,
  canManageRetention,
  sessionUnverified,
  retentionSaving,
  onSave,
  onApply,
}: {
  labels: SessionsLabels;
  retention: ReplayRetentionUsage;
  canManageRetention: boolean;
  sessionUnverified: boolean;
  retentionSaving: boolean;
  onSave: (retentionDaysDraft: string, retentionBytesDraft: string) => void;
  onApply: () => void;
}) {
  const [retentionDaysDraft, setRetentionDaysDraft] = useState(
    String(retention.policy.retentionDays),
  );
  const [retentionBytesDraft, setRetentionBytesDraft] = useState(
    String(Math.round((retention.policy.maxBytes / 1024 ** 3) * 10) / 10),
  );
  return (
    <div className="flex flex-wrap items-end gap-3">
      <span className="flex flex-col text-xs text-muted-foreground">
        {labels.retentionDaysLabel}
        <Input
          type="number"
          min={1}
          max={3650}
          value={retentionDaysDraft}
          disabled={!canManageRetention}
          className="w-[10rem]"
          onChange={(event) => setRetentionDaysDraft(event.target.value)}
        />
      </span>
      <span className="flex flex-col text-xs text-muted-foreground">
        {labels.retentionBytesLabel}
        <Input
          type="number"
          min={0.05}
          step={0.5}
          value={retentionBytesDraft}
          disabled={!canManageRetention}
          className="w-[10rem]"
          onChange={(event) => setRetentionBytesDraft(event.target.value)}
        />
      </span>
      {canManageRetention ? (
        <>
          <Button
            type="button"
            size="sm"
            disabled={retentionSaving}
            onClick={() => onSave(retentionDaysDraft, retentionBytesDraft)}
          >
            {retentionSaving ? labels.retentionSavingLabel : labels.retentionSaveLabel}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={retentionSaving}
            onClick={onApply}
          >
            {labels.retentionApplyLabel}
          </Button>
        </>
      ) : (
        <p className="pb-2 text-xs text-muted-foreground">
          {sessionUnverified ? labels.retentionUnverifiedLabel : labels.retentionReadOnlyLabel}
        </p>
      )}
    </div>
  );
}

export function SessionsAdmin({ props }: Readonly<ComponentCtx<SessionsLabels>>) {
  const labels = props;
  const { execute } = useActions();
  const { loading: sessionLoading, session: adminSession } = useAdminSession();
  const analyticsAllowed =
    permissionAccessState(sessionLoading, adminSession, PERMISSIONS.ANALYTICS_VIEW) === "allowed";
  const replayAllowed =
    permissionAccessState(sessionLoading, adminSession, PERMISSIONS.SESSION_REPLAY) === "allowed";
  const tracesAllowed =
    permissionAccessState(sessionLoading, adminSession, PERMISSIONS.TRACES_VIEW) === "allowed";
  const canManageRetention = sessionHasPermission(adminSession, PERMISSIONS.TENANT_MANAGE);
  const sessionUnverified = !sessionLoading && adminSession === null;

  const [view, setView] = useAppUrlState<SessionsView>({
    parse: parseSessionsView,
    serialize: (value, location) => sessionsViewHref(value, location),
  });
  const [windowAnchor] = useState(() => new Date());
  const window = useMemo(
    () => sessionsViewWindow(view, windowAnchor),
    [view.range, view.from, view.to, windowAnchor],
  );

  const viewRef = useRef(view);
  viewRef.current = view;
  const executeRef = useRef(execute);
  executeRef.current = execute;

  // Persist the anchored concrete window so reload/Back/Forward restore the exact from/to.
  useEffect(() => {
    if (view.from && view.to) return;
    const current = viewRef.current;
    if (current.from && current.to) return;
    setView({ ...current, from: window.from, to: window.to }, { replace: true });
  }, [view.from, view.to, window.from, window.to, setView]);

  const detail = useStateValue(ADMIN_STATE.sessions.detail) as SessionDetail | null | undefined;
  const sessionId = view.session;
  const detailMatching = detail && sessionId && detail.session.sessionId === sessionId;
  const replayKeys = useMemo(() => {
    if (!detailMatching || !detail?.replay) return [];
    return detail.replay.chunks
      .map((chunk) => chunk.storageKey)
      .filter((key): key is string => typeof key === "string" && key.length > 0);
  }, [detailMatching, detail]);

  const availableTabs = useMemo(
    () => [
      ...(analyticsAllowed
        ? [{ id: "timeline", label: labels.sessionTimelineTabLabel }]
        : []),
      ...(replayAllowed
        ? [
            { id: "replay", label: labels.sessionReplayTabLabel },
            { id: "retention", label: labels.retentionTabLabel },
          ]
        : []),
      ...(analyticsAllowed ? [{ id: "errors", label: labels.sessionErrorsTabLabel }] : []),
      ...(tracesAllowed ? [{ id: "requests", label: labels.sessionRequestsTabLabel }] : []),
    ],
    [
      analyticsAllowed,
      replayAllowed,
      tracesAllowed,
      labels.sessionTimelineTabLabel,
      labels.sessionReplayTabLabel,
      labels.retentionTabLabel,
      labels.sessionErrorsTabLabel,
      labels.sessionRequestsTabLabel,
    ],
  );
  const availableTabIds = availableTabs.map((tab) => tab.id);
  const effectiveTab: SessionTab = availableTabIds.includes(view.tab)
    ? view.tab
    : ((availableTabs[0]?.id as SessionTab | undefined) ?? view.tab);
  const tabDenied =
    availableTabs.length === 0 || (view.tab !== "timeline" && !availableTabIds.includes(view.tab));

  const listParams = useMemo(
    () => ({
      from: window.from,
      to: window.to,
      ...(view.q ? { q: view.q } : {}),
      ...(view.cursor ? { cursor: view.cursor } : {}),
    }),
    [window.from, window.to, view.q, view.cursor],
  );
  useMountAction("loadSessionsAdmin", listParams);

  const detailParams = useMemo(
    () => (sessionId ? { sessionId, from: window.from, to: window.to } : null),
    [sessionId, window.from, window.to],
  );
  useMountAction("loadSessionDetail", detailParams);

  const timelineParams = useMemo(
    () =>
      sessionId && analyticsAllowed && effectiveTab === "timeline"
        ? {
            sessionId,
            from: window.from,
            to: window.to,
            ...(view.timelineCursor ? { cursor: view.timelineCursor } : {}),
          }
        : null,
    [sessionId, analyticsAllowed, effectiveTab, window.from, window.to, view.timelineCursor],
  );
  useMountAction("loadSessionTimeline", timelineParams);

  const errorsParams = useMemo(
    () =>
      sessionId && analyticsAllowed && effectiveTab === "errors"
        ? {
            sessionId,
            from: window.from,
            to: window.to,
            ...(view.errorsCursor ? { cursor: view.errorsCursor } : {}),
          }
        : null,
    [sessionId, analyticsAllowed, effectiveTab, window.from, window.to, view.errorsCursor],
  );
  useMountAction("loadSessionErrors", errorsParams);

  const requestsParams = useMemo(
    () =>
      sessionId && tracesAllowed && effectiveTab === "requests"
        ? {
            sessionId,
            from: window.from,
            to: window.to,
            ...(view.requestsCursor ? { cursor: view.requestsCursor } : {}),
            ...(view.outcome ? { outcome: view.outcome } : {}),
            ...(view.route.trim() ? { route: view.route.trim() } : {}),
            ...(view.minDurationMs.trim() ? { minDurationMs: Number(view.minDurationMs) } : {}),
            ...(view.maxDurationMs.trim() ? { maxDurationMs: Number(view.maxDurationMs) } : {}),
            ...(view.traceId ? { traceId: view.traceId } : {}),
          }
        : null,
    [
      sessionId,
      tracesAllowed,
      effectiveTab,
      window.from,
      window.to,
      view.requestsCursor,
      view.outcome,
      view.route,
      view.minDurationMs,
      view.maxDurationMs,
      view.traceId,
    ],
  );
  useMountAction("loadSessionRequests", requestsParams);

  const replayParams = useMemo(
    () =>
      sessionId && replayAllowed && effectiveTab === "replay" && detailMatching
        ? { sessionId, storageKeys: replayKeys }
        : null,
    [sessionId, replayAllowed, effectiveTab, detailMatching, replayKeys],
  );
  useMountAction("playSessionReplay", replayParams);
  useMountAction("loadSessionsReplayPrivacy");
  useMountAction("loadSessionReplayRetention", { enabled: replayAllowed });

  const sessions = (useStateValue(ADMIN_STATE.sessions.items) as SessionSummary[] | undefined) ?? [];
  const loading = (useStateValue(ADMIN_STATE.sessions.loading) as boolean | undefined) ?? true;
  const listError = listErrorText(
    labels,
    useStateValue(ADMIN_STATE.sessions.error) as string | null | undefined,
  );
  const nextCursor = useStateValue(ADMIN_STATE.sessions.nextCursor) as string | null | undefined;
  const previousCursor = useStateValue(ADMIN_STATE.sessions.previousCursor) as
    | string
    | null
    | undefined;
  const detailLoading =
    (useStateValue(ADMIN_STATE.sessions.detailLoading) as boolean | undefined) ?? false;
  const detailError = detailErrorText(
    labels,
    useStateValue(ADMIN_STATE.sessions.detailError) as string | null | undefined,
  );
  const selectedSessionId = useStateValue(ADMIN_STATE.sessions.selectedSessionId) as
    | string
    | null
    | undefined;

  const timelineItems =
    (useStateValue(ADMIN_STATE.sessions.timeline) as SessionTimelineEntry[] | undefined) ?? [];
  const timelineLoading =
    (useStateValue(ADMIN_STATE.sessions.timelineLoading) as boolean | undefined) ?? false;
  const timelineError = sectionErrorText(
    labels,
    useStateValue(ADMIN_STATE.sessions.timelineError) as string | null | undefined,
  );
  const timelineNext = useStateValue(ADMIN_STATE.sessions.timelineNextCursor) as
    | string
    | null
    | undefined;
  const timelinePrevious = useStateValue(ADMIN_STATE.sessions.timelinePreviousCursor) as
    | string
    | null
    | undefined;

  const errorItems =
    (useStateValue(ADMIN_STATE.sessions.errors) as ErrorOccurrence[] | undefined) ?? [];
  const errorsLoading =
    (useStateValue(ADMIN_STATE.sessions.errorsLoading) as boolean | undefined) ?? false;
  const errorsError = sectionErrorText(
    labels,
    useStateValue(ADMIN_STATE.sessions.errorsError) as string | null | undefined,
  );
  const errorsNext = useStateValue(ADMIN_STATE.sessions.errorsNextCursor) as
    | string
    | null
    | undefined;
  const errorsPrevious = useStateValue(ADMIN_STATE.sessions.errorsPreviousCursor) as
    | string
    | null
    | undefined;

  const requestItems =
    (useStateValue(ADMIN_STATE.sessions.requests) as RequestTraceSummary[] | undefined) ?? [];
  const requestsLoading =
    (useStateValue(ADMIN_STATE.sessions.requestsLoading) as boolean | undefined) ?? false;
  const requestsError = sectionErrorText(
    labels,
    useStateValue(ADMIN_STATE.sessions.requestsError) as string | null | undefined,
  );
  const requestsNext = useStateValue(ADMIN_STATE.sessions.requestsNextCursor) as
    | string
    | null
    | undefined;
  const requestsPrevious = useStateValue(ADMIN_STATE.sessions.requestsPreviousCursor) as
    | string
    | null
    | undefined;

  const playbackState = useStateValue(ADMIN_STATE.sessions.playback) as
    | ReplayPlaybackState
    | null
    | undefined;
  const playback: ReplayPlaybackState | null =
    playbackState && playbackState.status === "error" && playbackState.message === SESSION_ERROR_CODES.playback
      ? { status: "error", message: labels.sessionReplayFailedMessage }
      : (playbackState ?? null);

  const retention = useStateValue(ADMIN_STATE.sessions.retention) as
    | ReplayRetentionUsage
    | null
    | undefined;
  const retentionLoading =
    (useStateValue(ADMIN_STATE.sessions.retentionLoading) as boolean | undefined) ?? false;
  const retentionSaving =
    (useStateValue(ADMIN_STATE.sessions.retentionSaving) as boolean | undefined) ?? false;
  const retentionSaved =
    (useStateValue(ADMIN_STATE.sessions.retentionSaved) as boolean | undefined) ?? false;
  const retentionErrorCode = useStateValue(ADMIN_STATE.sessions.retentionError) as
    | string
    | null
    | undefined;
  const retentionError = retentionErrorCode
    ? retentionErrorCode === SESSION_ERROR_CODES.retention
      ? labels.retentionFailedMessage
      : retentionErrorCode
    : null;
  const retentionApplied = useStateValue(ADMIN_STATE.sessions.retentionApplied) as
    | ReplayRetentionApply
    | null
    | undefined;
  const privacy = useStateValue(ADMIN_STATE.sessions.privacy) as ReplayPrivacyPolicy | undefined;

  const [privacyOpen, setPrivacyOpen] = useState(false);
  const privacyTriggerRef = useRef<HTMLButtonElement>(null);
  const [searchQuery, setSearchQuery] = useState(view.q);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setSearchQuery(view.q);
  }, [view.q]);

  function updateView(next: Partial<SessionsView>, options?: { replace?: boolean }) {
    setView({ ...viewRef.current, ...next }, options);
  }

  function resetCursors(resetTimeline: boolean): Partial<SessionsView> {
    return {
      cursor: null,
      ...(resetTimeline
        ? {
            timelineCursor: null,
            errorsCursor: null,
            requestsCursor: null,
          }
        : {}),
    };
  }

  function changeRange(range: SessionRange) {
    const next = sessionRangeWindow(range, new Date());
    updateView(
      {
        range,
        from: next.from,
        to: next.to,
        at: null,
        ...resetCursors(true),
      },
      { replace: true },
    );
  }

  function submitSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    updateView({ q: searchQuery.trim(), ...resetCursors(true) }, { replace: true });
  }

  function clearSearch() {
    setSearchQuery("");
    updateView({ q: "", ...resetCursors(true) }, { replace: true });
  }

  function refresh() {
    void executeRef.current({ action: "loadSessionsAdmin", params: listParams });
  }

  function selectSession(next: SessionSummary) {
    setCopied(false);
    updateView({
      session: next.sessionId,
      at: null,
      timelineCursor: null,
      errorsCursor: null,
      requestsCursor: null,
      outcome: "",
      route: "",
      minDurationMs: "",
      maxDurationMs: "",
      traceId: "",
    });
  }

  function closeSession() {
    setCopied(false);
    updateView({ session: null, at: null, ...resetCursors(true) });
  }

  async function copySessionId() {
    if (!sessionId) return;
    try {
      await navigator.clipboard?.writeText(sessionId);
      setCopied(true);
    } catch {
      // The id is selectable, so a blocked clipboard is not a dead end.
    }
  }

  function saveRetention(retentionDaysDraft: string, retentionBytesDraft: string) {
    const days = Number(retentionDaysDraft);
    const gigabytes = Number(retentionBytesDraft);
    const params: { retentionDays?: number; maxBytes?: number } = {};
    if (Number.isFinite(days) && days > 0) params.retentionDays = Math.floor(days);
    if (Number.isFinite(gigabytes) && gigabytes > 0) {
      params.maxBytes = Math.round(gigabytes * 1024 ** 3);
    }
    void executeRef.current({ action: "saveSessionReplayRetention", params });
  }

  const columns = useMemo<DataTableColumn<SessionSummary>[]>(
    () => [
      {
        key: "session",
        header: labels.sessionColumnHeader,
        cell: (row) => (
          <span className="flex flex-col gap-0.5">
            <span className="text-sm font-medium">
              {sessionIdentityText(row, labels.anonymousVisitorLabel)}
            </span>
            <span className="font-mono text-xs text-muted-foreground">
              #{shortSessionId(row.sessionId)}
            </span>
          </span>
        ),
      },
      {
        key: "lastActivity",
        header: labels.lastSeenColumnHeader,
        cell: (row) => (
          <span className="whitespace-nowrap text-xs">
            {new Date(row.lastTimestamp).toLocaleString()}
          </span>
        ),
      },
      {
        key: "duration",
        header: labels.durationColumnHeader,
        cell: (row) => <span className="text-xs">{formatDuration(row.durationMs, labels)}</span>,
      },
      ...(analyticsAllowed
        ? [
            {
              key: "events",
              header: labels.eventsColumnHeader,
              cell: (row: SessionSummary) => (
                <span className="text-xs tabular-nums">{row.eventCount}</span>
              ),
            },
            {
              key: "pages",
              header: labels.pagesColumnHeader,
              cell: (row: SessionSummary) => (
                <span className="text-xs tabular-nums">{row.pageCount}</span>
              ),
            },
            {
              key: "errors",
              header: labels.errorsColumnHeader,
              cell: (row: SessionSummary) => (
                <span className="text-xs tabular-nums">{row.errorCount}</span>
              ),
            },
          ]
        : []),
      ...(tracesAllowed
        ? [
            {
              key: "requests",
              header: labels.requestsColumnHeader,
              cell: (row: SessionSummary) => (
                <span className="text-xs tabular-nums">{row.requestCount}</span>
              ),
            },
          ]
        : []),
      ...(replayAllowed
        ? [
            {
              key: "recording",
              header: labels.recordingColumnHeader,
              cell: (row: SessionSummary) => (
                <span className="text-xs">
                  {row.hasRecording
                    ? labels.recordedPresentLabel
                    : labels.recordedAbsentLabel}
                </span>
              ),
            },
          ]
        : []),
    ],
    [
      labels,
      analyticsAllowed,
      tracesAllowed,
      replayAllowed,
    ],
  );

  const hasFilters = view.q.length > 0;
  const selectedIdentity =
    detailMatching && detail
      ? sessionIdentityText(detail.session, labels.anonymousVisitorLabel)
      : "";
  const selectedSummary =
    detailMatching && detail
      ? fillLabelTemplate(labels.sessionSummaryTemplate, {
          identity: selectedIdentity,
          lastSeen: new Date(detail.session.lastTimestamp).toLocaleString(),
          duration: formatDuration(detail.session.durationMs, labels),
        })
      : "";

  return (
    <div className="space-y-4">
      {replayAllowed && retention && !retention.storage.configured ? (
        <Alert variant="destructive">
          <AlertDescription>{labels.storageNotConfiguredLabel}</AlertDescription>
        </Alert>
      ) : null}

      <form className="flex flex-wrap items-end gap-2" onSubmit={submitSearch}>
        <label className="flex min-w-[14rem] flex-1 flex-col gap-1 text-xs text-muted-foreground">
          <span>{labels.searchLabel}</span>
          <Input
            type="search"
            value={searchQuery}
            aria-label={labels.searchLabel}
            placeholder={labels.sessionSearchPlaceholder}
            maxLength={160}
            onChange={(event) => setSearchQuery(event.target.value)}
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          <span>{labels.rangeLabel}</span>
          <select
            className="rounded-md border border-input bg-background px-2 py-1.5 text-sm text-foreground"
            value={view.range}
            onChange={(event) => changeRange(event.target.value as SessionRange)}
          >
            {SESSION_RANGES.map((range) => (
              <option key={range} value={range}>
                {range === "1h"
                  ? labels.range1hLabel
                  : range === "24h"
                    ? labels.range24hLabel
                    : range === "7d"
                      ? labels.range7dLabel
                      : labels.range30dLabel}
              </option>
            ))}
          </select>
        </label>
        <Button type="submit" size="sm">
          {labels.searchActionLabel}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={loading}
          onClick={refresh}
        >
          {loading ? labels.refreshingLabel : labels.refreshSessionsLabel}
        </Button>
        {hasFilters ? (
          <Button type="button" size="sm" variant="outline" onClick={clearSearch}>
            {labels.clearFiltersLabel}
          </Button>
        ) : null}
      </form>

      <Card>
        <CardContent className="space-y-3 p-4">
          <AdminListState
            loading={loading}
            error={listError}
            itemCount={sessions.length}
            hasFilters={hasFilters}
            loadingLabel={labels.sessionsLoadingLabel}
            retryLabel={labels.retryLabel}
            onRetry={refresh}
            emptyMessage={labels.sessionsEmptyLabel}
            noMatchesMessage={labels.noFilterMatchMessage}
            clearFiltersLabel={labels.clearFiltersLabel}
            onClearFilters={clearSearch}
            pagination={
              <PagerButtons
                previousLabel={labels.previousPageLabel}
                nextLabel={labels.nextPageLabel}
                previousDisabled={loading || !previousCursor}
                nextDisabled={loading || !nextCursor}
                onPrevious={() => {
                  if (previousCursor) updateView({ cursor: previousCursor });
                }}
                onNext={() => {
                  if (nextCursor) updateView({ cursor: nextCursor });
                }}
              />
            }
          >
            <DataTable
              columns={columns}
              rows={sessions}
              rowKey={(row) => row.sessionId}
              rowLabel={(row) => sessionIdentityText(row, labels.anonymousVisitorLabel)}
              onRowClick={(row) => selectSession(row)}
            />
          </AdminListState>
        </CardContent>
      </Card>

      {sessionId ? (
        <Card>
          <CardHeader className="flex flex-row items-start justify-between gap-2 space-y-0">
            <div className="space-y-1">
              <CardTitle>{labels.sessionDetailTitle}</CardTitle>
              {detailMatching ? (
                <CardDescription>{selectedSummary}</CardDescription>
              ) : null}
            </div>
            <Button type="button" size="sm" variant="outline" onClick={closeSession}>
              {labels.backToSessionsLabel}
            </Button>
          </CardHeader>
          <CardContent className="space-y-4">
            {detailError && selectedSessionId === sessionId ? (
              <Alert variant="destructive">
                <AlertDescription>{detailError}</AlertDescription>
              </Alert>
            ) : detailLoading || selectedSessionId !== sessionId || !detail ? (
              <p className="text-sm text-muted-foreground">{labels.sessionDetailLoadingLabel}</p>
            ) : (
              <>
                <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  <span>{labels.sessionIdLabel}:</span>
                  <code className="select-all rounded bg-muted px-2 py-1 text-[11px] text-foreground">
                    {detail.session.sessionId}
                  </code>
                  <Button type="button" size="sm" variant="outline" onClick={() => void copySessionId()}>
                    {copied ? labels.copiedLabel : labels.copySessionIdLabel}
                  </Button>
                  {replayAllowed ? (
                    <RecordingPrivacyStatus
                      labels={labels}
                      policy={privacy}
                      onOpen={() => setPrivacyOpen(true)}
                      triggerRef={privacyTriggerRef}
                    />
                  ) : null}
                </div>
                {tabDenied ? (
                  <Alert>
                    <AlertDescription>{labels.sectionDeniedLabel}</AlertDescription>
                  </Alert>
                ) : null}
                <TabList
                  idPrefix="session-sections"
                  ariaLabel={labels.tabsLabel}
                  tabs={availableTabs}
                  active={effectiveTab}
                  onChange={(id) => updateView({ tab: id as SessionTab })}
                />
                {availableTabs.length === 0 ? null : (
                  <div
                    role="tabpanel"
                    id={`session-sections-panel-${effectiveTab}`}
                    aria-labelledby={`session-sections-tab-${effectiveTab}`}
                    className="space-y-3"
                  >
                    {effectiveTab === "timeline" && analyticsAllowed ? (
                      <SessionTimeline
                        labels={labels}
                        items={timelineItems}
                        loading={timelineLoading}
                        error={timelineError}
                        hasPrevious={Boolean(timelinePrevious)}
                        hasNext={Boolean(timelineNext)}
                        onPrevious={() => {
                          if (timelinePrevious) updateView({ timelineCursor: timelinePrevious });
                        }}
                        onNext={() => {
                          if (timelineNext) updateView({ timelineCursor: timelineNext });
                        }}
                        onRetry={() => {
                          if (timelineParams) {
                            void executeRef.current({
                              action: "loadSessionTimeline",
                              params: timelineParams,
                            });
                          }
                        }}
                        onJumpReplay={(timestampMs) =>
                          updateView({ tab: "replay", at: timestampMs })
                        }
                        replayAllowed={replayAllowed}
                        tracesAllowed={tracesAllowed}
                        errorsPath={props.errorsPath}
                        requestsPath={props.requestsPath}
                        window={window}
                      />
                    ) : null}
                    {effectiveTab === "replay" && replayAllowed ? (
                      <SessionReplayPanel
                        labels={labels}
                        playback={playback}
                        replay={detail.replay}
                        seekToTimestampMs={view.at}
                        onRetry={() => {
                          if (replayParams) {
                            void executeRef.current({
                              action: "playSessionReplay",
                              params: replayParams,
                            });
                          }
                        }}
                      />
                    ) : null}
                    {effectiveTab === "errors" && analyticsAllowed ? (
                      <SessionErrorsPanel
                        labels={labels}
                        items={errorItems}
                        loading={errorsLoading}
                        error={errorsError}
                        hasPrevious={Boolean(errorsPrevious)}
                        hasNext={Boolean(errorsNext)}
                        onPrevious={() => {
                          if (errorsPrevious) updateView({ errorsCursor: errorsPrevious });
                        }}
                        onNext={() => {
                          if (errorsNext) updateView({ errorsCursor: errorsNext });
                        }}
                        onRetry={() => {
                          if (errorsParams) {
                            void executeRef.current({
                              action: "loadSessionErrors",
                              params: errorsParams,
                            });
                          }
                        }}
                        errorsPath={props.errorsPath}
                      />
                    ) : null}
                    {effectiveTab === "requests" && tracesAllowed ? (
                      <SessionRequestsPanel
                        labels={labels}
                        items={requestItems}
                        loading={requestsLoading}
                        error={requestsError}
                        hasPrevious={Boolean(requestsPrevious)}
                        hasNext={Boolean(requestsNext)}
                        onPrevious={() => {
                          if (requestsPrevious) updateView({ requestsCursor: requestsPrevious });
                        }}
                        onNext={() => {
                          if (requestsNext) updateView({ requestsCursor: requestsNext });
                        }}
                        onRetry={() => {
                          if (requestsParams) {
                            void executeRef.current({
                              action: "loadSessionRequests",
                              params: requestsParams,
                            });
                          }
                        }}
                        filters={{
                          outcome: view.outcome,
                          route: view.route,
                          minDurationMs: view.minDurationMs,
                          maxDurationMs: view.maxDurationMs,
                          traceId: view.traceId,
                        }}
                        onApplyFilters={(filters) =>
                          updateView({ ...filters, requestsCursor: null }, { replace: true })
                        }
                        onClearFilters={() =>
                          updateView(
                            {
                              outcome: "",
                              route: "",
                              minDurationMs: "",
                              maxDurationMs: "",
                              traceId: "",
                              requestsCursor: null,
                            },
                            { replace: true },
                          )
                        }
                        requestsPath={props.requestsPath}
                        window={window}
                      />
                    ) : null}
                    {effectiveTab === "retention" && replayAllowed ? (
                      <div className="space-y-3">
                        <div className="space-y-1">
                          <p className="text-sm font-medium">{labels.retentionTitle}</p>
                          <p className="text-xs text-muted-foreground">
                            {labels.retentionDescription}
                          </p>
                        </div>
                        {retentionLoading ? (
                          <p className="text-sm text-muted-foreground">{labels.loadingLabel}</p>
                        ) : null}
                        {retentionError ? (
                          <Alert variant="destructive">
                            <AlertDescription>{retentionError}</AlertDescription>
                          </Alert>
                        ) : null}
                        {retentionSaved ? (
                          <p className="text-xs text-emerald-600">{labels.retentionSavedLabel}</p>
                        ) : null}
                        {retention ? (
                          <>
                            {retention.policy.state !== "ok" ? (
                              <Alert variant="destructive">
                                <AlertDescription>
                                  {fillLabelTemplate(labels.retentionPolicyInvalidTemplate, {
                                    state: retention.policy.state,
                                  })}
                                </AlertDescription>
                              </Alert>
                            ) : null}
                            <RetentionControls
                              key={`${retention.policy.source}:${retention.policy.state}:${retention.policy.retentionDays}:${retention.policy.maxBytes}:${retention.policy.updatedAt ?? ""}`}
                              labels={labels}
                              retention={retention}
                              canManageRetention={canManageRetention}
                              sessionUnverified={sessionUnverified}
                              retentionSaving={retentionSaving}
                              onSave={saveRetention}
                              onApply={() =>
                                void executeRef.current({
                                  action: "applySessionReplayRetention",
                                  params: {},
                                })
                              }
                            />
                            <div className="space-y-1 text-xs text-muted-foreground">
                              <p>
                                {labels.retentionUsageLabel}: {retention.usage.sessions}{" "}
                                {labels.retentionUsageSessionsLabel} · {retention.usage.chunks}{" "}
                                {labels.retentionUsageChunksLabel} ·{" "}
                                {formatBytes(retention.usage.bytes, labels)}
                                {retention.usage.unknownSizeChunks > 0
                                  ? ` ${fillLabelTemplate(labels.retentionUsageUnknownSizeTemplate, {
                                      count: retention.usage.unknownSizeChunks,
                                    })}`
                                  : null}
                                {retention.usage.expiredSessions > 0
                                  ? ` · ${fillLabelTemplate(labels.retentionUsageExpiredTemplate, {
                                      count: retention.usage.expiredSessions,
                                    })}`
                                  : null}
                                {retention.usage.overCap ? ` · ${labels.retentionOverCapLabel}` : null}
                              </p>
                              <p>
                                {labels.retentionStorageLabel}:{" "}
                                {retention.storage.configured
                                  ? (retention.storage.endpoint ?? labels.retentionStorageConfiguredLabel)
                                  : labels.storageNotConfiguredValueLabel}
                              </p>
                              <p>
                                {fillLabelTemplate(labels.retentionPolicySourceTemplate, {
                                  source: retention.policy.source,
                                })}
                                {retention.policy.updatedAt
                                  ? ` · ${fillLabelTemplate(labels.retentionPolicyUpdatedTemplate, {
                                      when: new Date(retention.policy.updatedAt).toLocaleString(),
                                    })}`
                                  : ""}
                                {` · ${fillLabelTemplate(labels.retentionPolicyDaysTemplate, {
                                  days: retention.policy.retentionDays,
                                })}, ${fillLabelTemplate(labels.retentionPolicyCapTemplate, {
                                  bytes: formatBytes(retention.policy.maxBytes, labels),
                                })}`}
                              </p>
                            </div>
                            {retentionApplied ? (
                              <div className="space-y-1 rounded-md border bg-muted/20 p-3 text-xs">
                                <p className="font-medium">{labels.retentionAppliedLabel}</p>
                                {retentionApplied.skipped ? (
                                  <p className="text-amber-600">
                                    {fillLabelTemplate(labels.retentionAppliedSkippedTemplate, {
                                      reason: retentionApplied.skipped,
                                    })}
                                  </p>
                                ) : (
                                  <p>
                                    {fillLabelTemplate(labels.retentionAppliedRemovedTemplate, {
                                      rows: retentionApplied.removedRows,
                                      blobs: retentionApplied.removedBlobs,
                                      bytes: formatBytes(retentionApplied.removedBytes, labels),
                                      expired: retentionApplied.expiredSessions,
                                      evicted: retentionApplied.evictedSessions,
                                    })}
                                    {retentionApplied.failedBlobs > 0
                                      ? ` ${fillLabelTemplate(labels.retentionAppliedFailedBlobsTemplate, {
                                          count: retentionApplied.failedBlobs,
                                        })}`
                                      : ""}
                                  </p>
                                )}
                              </div>
                            ) : null}
                          </>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                )}
              </>
            )}
          </CardContent>
        </Card>
      ) : (
        <p className="text-sm text-muted-foreground">{labels.selectSessionHint}</p>
      )}

      {privacyOpen ? (
        <RecordingPrivacyDialog
          labels={labels}
          policy={privacy}
          onOpenRetention={() => {
            setPrivacyOpen(false);
            updateView({ tab: "retention" });
          }}
          onClose={() => setPrivacyOpen(false)}
          triggerRef={privacyTriggerRef}
        />
      ) : null}
    </div>
  );
}
