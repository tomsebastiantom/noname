import { useActions, useStateValue } from "@json-render/react";
import type { ReplayPrivacyPolicy } from "@noname/browser-sdk";
import type { AdminComponentProps } from "@noname/catalog";
import { useEffect, useMemo, useRef, useState } from "react";
import { useAdminRouteSession } from "../../../auth/admin-access";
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
import { useMountAction } from "../../../core/components/MountAction";
import type { ComponentCtx } from "../../../core/components/types";
import type {
  ReplayPlaybackState,
  ReplayRetentionApply,
  ReplayRetentionUsage,
  ReplaySessionSummary,
  ReplayStorageStatus,
} from "../../../data/session-replay";
import { ReplayPlayer } from "./ReplayPlayer";
import { AdminListState } from "../shared/AdminListState";

type SessionReplayLabels = AdminComponentProps<"SessionReplayAdmin">;

function formatBytes(bytes: number, labels: SessionReplayLabels): string {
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

function fillTemplate(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in values ? String(values[key]) : match,
  );
}

function shortSessionId(sessionId: string): string {
  const tail = sessionId
    .replace(/[^A-Za-z0-9]/g, "")
    .slice(-4)
    .toUpperCase();
  return tail || "----";
}

function sessionIdentity(
  session: ReplaySessionSummary,
  anonymousLabel: string,
): { primary: string; secondary: string | null } {
  if (!session.userId) {
    return {
      primary: `${anonymousLabel} #${shortSessionId(session.sessionId)}`,
      secondary: null,
    };
  }
  if (session.userDisplayName && session.userEmail) {
    return { primary: `${session.userDisplayName} <${session.userEmail}>`, secondary: null };
  }
  if (session.userEmail) return { primary: session.userEmail, secondary: null };
  if (session.userDisplayName) return { primary: session.userDisplayName, secondary: null };
  return { primary: session.userId, secondary: null };
}

function formatDuration(session: ReplaySessionSummary, labels: SessionReplayLabels): string {
  const start = Date.parse(session.firstTimestamp);
  const end = Date.parse(session.lastTimestamp);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return "";
  const totalSeconds = Math.round((end - start) / 1000);
  if (totalSeconds < 60) {
    return fillTemplate(labels.durationSecondsTemplate, { seconds: totalSeconds });
  }
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) {
    return fillTemplate(labels.durationHoursMinutesTemplate, { hours, minutes });
  }
  return fillTemplate(labels.durationMinutesSecondsTemplate, { minutes, seconds });
}

function readSessionIdFromUrl(): string | null {
  if (typeof window === "undefined") return null;
  return new URLSearchParams(window.location.search).get("session");
}

function writeSessionIdToUrl(sessionId: string | null): void {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  if (sessionId) url.searchParams.set("session", sessionId);
  else url.searchParams.delete("session");
  window.history.pushState({}, "", `${url.pathname}${url.search}${url.hash}`);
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
  labels: SessionReplayLabels;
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

function RecordingPrivacyCard({
  labels,
  policy,
  onOpenRetention,
}: {
  labels: SessionReplayLabels;
  policy: ReplayPrivacyPolicy | undefined;
  onOpenRetention: () => void;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{labels.privacyTitle}</CardTitle>
        <CardDescription>{labels.privacyDescription}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {policy ? (
          <>
            <div className="space-y-1">
              <p className="font-medium">
                {policy.enabled && policy.sampleRate > 0
                  ? labels.privacyStatusOnLabel
                  : labels.privacyStatusOffLabel}
                {policy.enabled ? (
                  <>
                    {" · "}
                    {fillTemplate(labels.privacySampleTemplate, {
                      percent: Math.round(policy.sampleRate * 100),
                    })}
                  </>
                ) : null}
              </p>
              {!policy.enabled ? (
                <p className="text-muted-foreground">{labels.privacyDisabledMessage}</p>
              ) : policy.sampleRate === 0 ? (
                <p className="text-muted-foreground">
                  {policy.zeroSamplingReason === "local-dev-host-only"
                    ? labels.privacyZeroSamplingLocalDevOnlyLabel
                    : labels.privacyZeroSamplingSampleRateLabel}
                </p>
              ) : null}
            </div>
            <div className="space-y-1">
              <p className="font-medium">{labels.privacyMaskingTitle}</p>
              <p>
                {policy.maskAllInputs
                  ? labels.privacyMaskAllInputsOnLabel
                  : labels.privacyMaskAllInputsOffLabel}
              </p>
              {policy.alwaysMaskedInputTypes.includes("password") ? (
                <p>{labels.privacyPasswordAlwaysLabel}</p>
              ) : null}
              <p>
                {fillTemplate(labels.privacyMaskedInputTypesTemplate, {
                  types: policy.maskedInputTypes.join(", "),
                })}
              </p>
              <p>{labels.privacyUnmaskedInputsNote}</p>
              <p>
                {fillTemplate(labels.privacyTextMaskingTemplate, {
                  maskTextClass: policy.maskTextClass,
                  blockClass: policy.blockClass,
                  ignoreClass: policy.ignoreClass,
                })}
              </p>
            </div>
            <div className="space-y-1">
              <p className="font-medium">{labels.privacyCaptureTitle}</p>
              <p>{labels.privacyCaptureDescription}</p>
            </div>
            <div className="space-y-1">
              <p className="font-medium">{labels.privacyConsentTitle}</p>
              <p>{labels.privacyConfigurationDescription}</p>
              <p>
                {policy.privacy.respectDoNotTrack
                  ? labels.privacyDntRespectedLabel
                  : labels.privacyDntNotRespectedLabel}
              </p>
              <p>
                {policy.privacy.respectGlobalPrivacyControl
                  ? labels.privacyGpcRespectedLabel
                  : labels.privacyGpcNotRespectedLabel}
              </p>
              <p>
                {policy.privacy.excludeBots
                  ? labels.privacyBotsExcludedLabel
                  : labels.privacyBotsNotExcludedLabel}
              </p>
            </div>
          </>
        ) : (
          <p className="text-muted-foreground">{labels.privacyLoadingLabel}</p>
        )}
        <Button type="button" size="sm" variant="outline" onClick={onOpenRetention}>
          {labels.privacyRetentionLinkLabel}
        </Button>
      </CardContent>
    </Card>
  );
}

export function SessionReplayAdmin({ props }: ComponentCtx<SessionReplayLabels>) {
  const labels = props;
  const { loading: sessionLoading, session } = useAdminRouteSession("replay");
  const canManageRetention = sessionHasPermission(session, PERMISSIONS.TENANT_MANAGE);
  const sessionUnverified = !sessionLoading && session === null;
  const { execute } = useActions();
  useMountAction("listReplaySessions");
  useMountAction("loadReplayRetention");
  useMountAction("loadReplayPrivacy");

  const sessionsValue = useStateValue(ADMIN_STATE.replay.sessions) as
    ReplaySessionSummary[] | undefined;
  const sessions = useMemo(() => sessionsValue ?? [], [sessionsValue]);
  const loading = (useStateValue(ADMIN_STATE.replay.loading) as boolean | undefined) ?? true;
  const loadError = useStateValue(ADMIN_STATE.replay.error) as string | null | undefined;
  const storage = useStateValue(ADMIN_STATE.replay.storage) as
    ReplayStorageStatus | null | undefined;
  const selectedSessionId = useStateValue(ADMIN_STATE.replay.selectedSessionId) as
    string | null | undefined;
  const nextCursor = useStateValue(ADMIN_STATE.replay.nextCursor) as string | null | undefined;
  const pageCursors = useStateValue(ADMIN_STATE.replay.pageCursors) as
    Array<string | null> | undefined;
  const pageNumber = Math.max(1, pageCursors?.length ?? 1);
  const playback = useStateValue(ADMIN_STATE.replay.playback) as
    ReplayPlaybackState | null | undefined;
  const retention = useStateValue(ADMIN_STATE.replay.retention) as
    ReplayRetentionUsage | null | undefined;
  const retentionLoading =
    (useStateValue(ADMIN_STATE.replay.retentionLoading) as boolean | undefined) ?? false;
  const retentionSaving =
    (useStateValue(ADMIN_STATE.replay.retentionSaving) as boolean | undefined) ?? false;
  const retentionSaved =
    (useStateValue(ADMIN_STATE.replay.retentionSaved) as boolean | undefined) ?? false;
  const retentionError = useStateValue(ADMIN_STATE.replay.retentionError) as
    string | null | undefined;
  const retentionApplied = useStateValue(ADMIN_STATE.replay.retentionApplied) as
    ReplayRetentionApply | null | undefined;
  const privacy = useStateValue(ADMIN_STATE.replay.privacy) as ReplayPrivacyPolicy | undefined;

  const [tab, setTab] = useState<"sessions" | "retention">("sessions");
  const [searchQuery, setSearchQuery] = useState("");
  const [activeSearch, setActiveSearch] = useState<string | undefined>(undefined);
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [requestedSessionId, setRequestedSessionId] = useState<string | null>(() =>
    readSessionIdFromUrl(),
  );
  const [copiedSessionId, setCopiedSessionId] = useState<string | null>(null);

  // The action context changes identity on every dispatch; keep a stable handle for URL-driven effects.
  const executeRef = useRef(execute);
  executeRef.current = execute;
  const autoLoadKeyRef = useRef<string | null>(null);

  useEffect(() => {
    const onPopState = () => setRequestedSessionId(readSessionIdFromUrl());
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  // A session in the URL is the single source of the player selection: deep links, the back button and row clicks
  // all converge here instead of each doing their own fetch.
  useEffect(() => {
    if (loading) return;
    if (!requestedSessionId) {
      if (selectedSessionId) {
        executeRef.current({ action: "clearReplayPlayback", params: {} });
      }
      return;
    }
    if (selectedSessionId === requestedSessionId) return;
    const requested = sessions.find((item) => item.sessionId === requestedSessionId);
    if (!requested) return;
    executeRef.current({
      action: "playReplaySession",
      params: { sessionId: requested.sessionId, storageKeys: requested.storageKeys },
    });
  }, [requestedSessionId, loading, sessions, selectedSessionId]);

  // A retention run or filter can remove the selected session from the playable list; clear the player instead of
  // leaving a cached recording underneath a list that no longer contains it.
  useEffect(() => {
    if (loading) return;
    if (selectedSessionId && !sessions.some((item) => item.sessionId === selectedSessionId)) {
      executeRef.current({ action: "clearReplayPlayback", params: {} });
    }
  }, [loading, sessions, selectedSessionId]);

  // A deep link may point at a session older than the first page. Walk the keyset cursor only while the requested id
  // is absent; once found (or the list is exhausted) this stops. The cursor is the progress key, so a repeat request
  // cannot spin.
  useEffect(() => {
    if (loading || !requestedSessionId || selectedSessionId === requestedSessionId) return;
    if (sessions.some((item) => item.sessionId === requestedSessionId) || !nextCursor) return;
    const key = `${requestedSessionId}:${nextCursor}`;
    if (autoLoadKeyRef.current === key) return;
    autoLoadKeyRef.current = key;
    executeRef.current({ action: "nextReplayPage", params: {} });
  }, [requestedSessionId, loading, sessions, selectedSessionId, nextCursor]);

  const selectedSession = sessions.find((item) => item.sessionId === selectedSessionId) ?? null;
  const requestedMissing =
    !loading &&
    !loadError &&
    !nextCursor &&
    requestedSessionId !== null &&
    !sessions.some((item) => item.sessionId === requestedSessionId);

  function currentFilter(q?: string): { q?: string; from?: string; to?: string } {
    const filter: { q?: string; from?: string; to?: string } = {};
    if (q) filter.q = q;
    // `<input type="date">` is a local calendar day, so the bounds are local-day instants converted to UTC.
    if (fromDate) filter.from = new Date(`${fromDate}T00:00:00`).toISOString();
    if (toDate) filter.to = new Date(`${toDate}T23:59:59.999`).toISOString();
    return filter;
  }

  function reload(q?: string) {
    void execute({ action: "listReplaySessions", params: currentFilter(q) });
  }

  function nextPage() {
    if (!nextCursor) return;
    void execute({ action: "nextReplayPage", params: {} });
  }

  function previousPage() {
    if (pageNumber <= 1) return;
    void execute({ action: "previousReplayPage", params: {} });
  }

  function openSession(sessionItem: ReplaySessionSummary) {
    writeSessionIdToUrl(sessionItem.sessionId);
    setRequestedSessionId(sessionItem.sessionId);
    setCopiedSessionId(null);
  }

  function closeSession() {
    writeSessionIdToUrl(null);
    setRequestedSessionId(null);
    setCopiedSessionId(null);
  }

  function playSelectedSession() {
    if (!selectedSession) return;
    void execute({
      action: "playReplaySession",
      params: {
        sessionId: selectedSession.sessionId,
        storageKeys: selectedSession.storageKeys,
      },
    });
  }

  function saveRetention(retentionDaysDraft: string, retentionBytesDraft: string) {
    const days = Number(retentionDaysDraft);
    const gigabytes = Number(retentionBytesDraft);
    const params: { retentionDays?: number; maxBytes?: number } = {};
    if (Number.isFinite(days) && days > 0) params.retentionDays = Math.floor(days);
    if (Number.isFinite(gigabytes) && gigabytes > 0) {
      params.maxBytes = Math.round(gigabytes * 1024 ** 3);
    }
    void execute({ action: "saveReplayRetention", params });
  }

  async function copySessionId(sessionId: string) {
    try {
      await navigator.clipboard?.writeText(sessionId);
      setCopiedSessionId(sessionId);
    } catch {
      // The id is selectable in the diagnostics panel, so a blocked clipboard is not a dead end.
    }
  }

  const hasFilters = Boolean(activeSearch || fromDate || toDate);
  const selectedIdentity = selectedSession
    ? sessionIdentity(selectedSession, labels.anonymousVisitorLabel)
    : null;
  const selectedDuration = selectedSession ? formatDuration(selectedSession, labels) : "";

  return (
    <div className="space-y-4">
      {storage && !storage.configured ? (
        <Alert variant="destructive">
          <AlertDescription>{labels.storageNotConfiguredLabel}</AlertDescription>
        </Alert>
      ) : null}

      <div role="tablist" className="flex gap-2 border-b pb-2">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "sessions"}
          className={`rounded-md px-3 py-1.5 text-sm ${
            tab === "sessions" ? "bg-muted font-medium" : "text-muted-foreground"
          }`}
          onClick={() => setTab("sessions")}
        >
          {labels.sessionsTabLabel}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "retention"}
          className={`rounded-md px-3 py-1.5 text-sm ${
            tab === "retention" ? "bg-muted font-medium" : "text-muted-foreground"
          }`}
          onClick={() => setTab("retention")}
        >
          {labels.retentionTabLabel}
        </button>
      </div>

      {tab === "sessions" ? (
        <>
          <RecordingPrivacyCard
            labels={labels}
            policy={privacy}
            onOpenRetention={() => setTab("retention")}
          />
          {requestedMissing ? (
            <Alert>
              <AlertDescription>{labels.sessionNoLongerAvailableMessage}</AlertDescription>
            </Alert>
          ) : null}

          <div className="grid gap-4 lg:grid-cols-[minmax(18rem,24rem)_minmax(0,1fr)]">
            <Card className={selectedSession ? "hidden lg:block" : ""}>
              <CardContent className="space-y-4 p-6">
                <form
                  className="flex flex-wrap items-end gap-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    const q = searchQuery.trim();
                    setActiveSearch(q || undefined);
                    reload(q || undefined);
                  }}
                >
                  <div className="min-w-[14rem] flex-1">
                    <Input
                      type="search"
                      value={searchQuery}
                      aria-label={labels.searchLabel}
                      placeholder={labels.searchPlaceholder}
                      onChange={(event) => setSearchQuery(event.target.value)}
                    />
                  </div>
                  <span className="flex flex-col text-xs text-muted-foreground">
                    {labels.filterFromLabel}
                    <Input
                      type="date"
                      value={fromDate}
                      className="w-[10rem]"
                      onChange={(event) => setFromDate(event.target.value)}
                    />
                  </span>
                  <span className="flex flex-col text-xs text-muted-foreground">
                    {labels.filterToLabel}
                    <Input
                      type="date"
                      value={toDate}
                      className="w-[10rem]"
                      onChange={(event) => setToDate(event.target.value)}
                    />
                  </span>
                  <Button type="submit" size="sm" disabled={loading}>
                    {labels.searchLabel}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={loading}
                    onClick={() => reload(activeSearch)}
                  >
                    {labels.refreshSessionsLabel}
                  </Button>
                  {hasFilters ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={loading}
                      onClick={() => {
                        setSearchQuery("");
                        setActiveSearch(undefined);
                        setFromDate("");
                        setToDate("");
                        reload(undefined);
                      }}
                    >
                      {labels.clearSearchLabel}
                    </Button>
                  ) : null}
                </form>

                <AdminListState
                  loading={loading}
                  error={loadError}
                  itemCount={sessions.length}
                  hasFilters={hasFilters}
                  loadingLabel={labels.loadingLabel}
                  retryLabel={labels.retryLabel}
                  onRetry={() => reload(activeSearch)}
                  emptyMessage={
                    <>
                      <p className="font-medium">{labels.empty}</p>
                      <p className="text-xs">{labels.noRecordingsHint}</p>
                    </>
                  }
                  noMatchesMessage={labels.noFilterMatchMessage}
                  clearFiltersLabel={labels.clearSearchLabel}
                  onClearFilters={() => {
                    setSearchQuery("");
                    setActiveSearch(undefined);
                    setFromDate("");
                    setToDate("");
                    reload(undefined);
                  }}
                  pagination={
                    <div className="flex w-full flex-wrap items-center justify-between gap-2 pt-1">
                      <div className="flex items-center gap-2">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={loading || pageNumber <= 1}
                          onClick={() => reload(activeSearch)}
                        >
                          {labels.firstPageLabel}
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={loading || pageNumber <= 1}
                          onClick={previousPage}
                        >
                          {labels.previousPageLabel}
                        </Button>
                      </div>
                      <span className="text-xs text-muted-foreground">
                        {fillTemplate(labels.pageLabelTemplate, { page: pageNumber })}
                      </span>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={loading || !nextCursor}
                        onClick={nextPage}
                      >
                        {labels.nextPageLabel}
                      </Button>
                    </div>
                  }
                >
                  <ul className="max-h-[70vh] divide-y overflow-y-auto rounded-md border">
                    {sessions.map((sessionItem) => {
                      const identity = sessionIdentity(sessionItem, labels.anonymousVisitorLabel);
                      const duration = formatDuration(sessionItem, labels);
                      const isSelected = sessionItem.sessionId === selectedSessionId;
                      return (
                        <li key={sessionItem.sessionId}>
                          <button
                            type="button"
                            aria-current={isSelected ? "true" : undefined}
                            className={`w-full space-y-1 px-3 py-3 text-left ${
                              isSelected ? "bg-muted" : "hover:bg-muted/40"
                            }`}
                            onClick={() => openSession(sessionItem)}
                          >
                            <span className="block text-sm font-medium">{identity.primary}</span>
                            {identity.secondary ? (
                              <span className="block font-mono text-xs text-muted-foreground">
                                {identity.secondary}
                              </span>
                            ) : null}
                            <span className="block text-xs text-muted-foreground">
                              {new Date(sessionItem.lastTimestamp).toLocaleString()}
                              {duration ? ` · ${duration}` : ""}
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </AdminListState>
              </CardContent>
            </Card>

            <Card className={selectedSession ? "" : "hidden lg:block"}>
              <CardHeader className="flex flex-row items-start justify-between gap-2 space-y-0">
                <div>
                  <CardTitle>{labels.previewTitle}</CardTitle>
                  {selectedSession && selectedIdentity ? (
                    <CardDescription>
                      {selectedIdentity.primary}
                      {" · "}
                      {new Date(selectedSession.lastTimestamp).toLocaleString()}
                      {selectedDuration ? ` · ${selectedDuration}` : ""}
                    </CardDescription>
                  ) : null}
                </div>
                {selectedSession ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="lg:hidden"
                    onClick={closeSession}
                  >
                    {labels.backToSessionsLabel}
                  </Button>
                ) : null}
              </CardHeader>
              <CardContent className="space-y-4">
                {selectedSession ? (
                  <>
                    {playback ? (
                      <ReplayPlayer
                        state={playback}
                        playerLoadingLabel={labels.playerLoadingLabel}
                        playerEmptyLabel={labels.playerEmptyLabel}
                        playerMissingLabel={labels.playerMissingLabel}
                        playerUnavailableLabel={labels.playerUnavailableLabel}
                        playerErrorLabel={labels.playerErrorLabel}
                        playerImportFailedLabel={labels.playerImportFailedLabel}
                        playerFailedLabel={labels.playerFailedLabel}
                        playerRetryLabel={labels.playerRetryLabel}
                        playerPartialLabel={labels.playerPartialLabel}
                        playerEventCountLabel={labels.playerEventCountLabel}
                        playerEmptyDetailTemplate={labels.playerEmptyDetailTemplate}
                        playerMissingDetailTemplate={labels.playerMissingDetailTemplate}
                        playerPartialCountTemplate={labels.playerPartialCountTemplate}
                        playerEventCountTemplate={labels.playerEventCountTemplate}
                        timelineTitle={labels.timelineTitle}
                        timelineHint={labels.timelineHint}
                        timelineNavigationLabel={labels.timelineNavigationLabel}
                        timelineClickLabel={labels.timelineClickLabel}
                        timelineInputLabel={labels.timelineInputLabel}
                        timelineCustomLabel={labels.timelineCustomLabel}
                        onRetry={playSelectedSession}
                      />
                    ) : (
                      <p className="text-sm text-muted-foreground">{labels.playerLoadingLabel}</p>
                    )}
                    <details className="rounded-md border p-3 text-xs">
                      <summary className="cursor-pointer font-medium">
                        {labels.diagnosticsLabel}
                      </summary>
                      <div className="mt-3 space-y-2 text-muted-foreground">
                        <p>{labels.diagnosticsHint}</p>
                        <div className="flex flex-wrap items-center gap-2">
                          <span>{labels.sessionIdLabel}:</span>
                          <code className="select-all rounded bg-muted px-2 py-1 text-[11px] text-foreground">
                            {selectedSession.sessionId}
                          </code>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => void copySessionId(selectedSession.sessionId)}
                          >
                            {copiedSessionId === selectedSession.sessionId
                              ? labels.copiedLabel
                              : labels.copySessionIdLabel}
                          </Button>
                        </div>
                        <p>
                          {labels.chunksColumnHeader}: {selectedSession.chunkCount}
                        </p>
                        <div className="space-y-1">
                          <p>{labels.storageKeysLabel}:</p>
                          {selectedSession.storageKeys.length > 0 ? (
                            <ul className="space-y-1">
                              {selectedSession.storageKeys.map((key) => (
                                <li key={key}>
                                  <code className="select-all rounded bg-muted px-2 py-1 text-[11px] text-foreground">
                                    {key}
                                  </code>
                                </li>
                              ))}
                            </ul>
                          ) : (
                            <p>{labels.noChunksLabel}</p>
                          )}
                        </div>
                        {selectedSession.identifiedMidSession ? (
                          <p>{labels.identifiedMidSessionLabel}</p>
                        ) : null}
                      </div>
                    </details>
                  </>
                ) : (
                  <p className="text-sm text-muted-foreground">
                    {requestedMissing
                      ? labels.sessionNoLongerAvailableMessage
                      : labels.selectSessionHint}
                  </p>
                )}
              </CardContent>
            </Card>
          </div>
        </>
      ) : (
        <Card>
          <CardHeader>
            <CardTitle>{labels.retentionTitle}</CardTitle>
            <CardDescription>{labels.retentionDescription}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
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
                      {fillTemplate(labels.retentionPolicyInvalidTemplate, {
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
                  onApply={() => void execute({ action: "applyReplayRetention", params: {} })}
                />

                <div className="space-y-1 text-xs text-muted-foreground">
                  <p>
                    {labels.retentionUsageLabel}: {retention.usage.sessions}{" "}
                    {labels.retentionUsageSessionsLabel} · {retention.usage.chunks}{" "}
                    {labels.retentionUsageChunksLabel} ·{" "}
                    {formatBytes(retention.usage.bytes, labels)}
                    {retention.usage.unknownSizeChunks > 0
                      ? ` ${fillTemplate(labels.retentionUsageUnknownSizeTemplate, {
                          count: retention.usage.unknownSizeChunks,
                        })}`
                      : null}
                    {retention.usage.expiredSessions > 0
                      ? ` · ${fillTemplate(labels.retentionUsageExpiredTemplate, {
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
                    {fillTemplate(labels.retentionPolicySourceTemplate, {
                      source: retention.policy.source,
                    })}
                    {retention.policy.updatedAt
                      ? ` · ${fillTemplate(labels.retentionPolicyUpdatedTemplate, {
                          when: new Date(retention.policy.updatedAt).toLocaleString(),
                        })}`
                      : ""}
                    {` · ${fillTemplate(labels.retentionPolicyDaysTemplate, {
                      days: retention.policy.retentionDays,
                    })}, ${fillTemplate(labels.retentionPolicyCapTemplate, {
                      bytes: formatBytes(retention.policy.maxBytes, labels),
                    })}`}
                  </p>
                </div>

                {retentionApplied ? (
                  <div className="space-y-1 rounded-md border bg-muted/20 p-3 text-xs">
                    <p className="font-medium">{labels.retentionAppliedLabel}</p>
                    {retentionApplied.skipped ? (
                      <p className="text-amber-600">
                        {fillTemplate(labels.retentionAppliedSkippedTemplate, {
                          reason: retentionApplied.skipped,
                        })}
                      </p>
                    ) : (
                      <p>
                        {fillTemplate(labels.retentionAppliedRemovedTemplate, {
                          rows: retentionApplied.removedRows,
                          blobs: retentionApplied.removedBlobs,
                          bytes: formatBytes(retentionApplied.removedBytes, labels),
                          expired: retentionApplied.expiredSessions,
                          evicted: retentionApplied.evictedSessions,
                        })}
                        {retentionApplied.failedBlobs > 0
                          ? ` ${fillTemplate(labels.retentionAppliedFailedBlobsTemplate, {
                              count: retentionApplied.failedBlobs,
                            })}`
                          : ""}
                      </p>
                    )}
                  </div>
                ) : null}
              </>
            ) : null}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
