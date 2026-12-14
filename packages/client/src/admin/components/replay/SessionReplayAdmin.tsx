import { useActions, useStateValue } from "@json-render/react";
import { useEffect, useState } from "react";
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
  ReplayBlobProbe,
  ReplayChunkLoad,
  ReplayPlaybackState,
  ReplayRetentionApply,
  ReplayRetentionUsage,
  ReplaySessionSummary,
  ReplayStorageStatus,
  ReplayVisitorSummary,
} from "../../../data/session-replay";
import { DataTable, type DataTableColumn } from "../shared/DataTable";
import { ReplayPlayer, type ReplayPlayerLabels } from "./ReplayPlayer";

type SessionReplayLabels = {
  title: string;
  description: string | null;
  loadingLabel: string;
  empty: string;
  sessionColumnHeader: string;
  userColumnHeader: string;
  chunksColumnHeader: string;
  lastSeenColumnHeader: string;
  searchPlaceholder: string;
  searchLabel: string;
  clearSearchLabel: string;
  identifiedMidSessionLabel: string;
  anonymousVisitorLabel: string;
  expandSessionsLabel: string;
  collapseSessionsLabel: string;
  storageColumnHeader: string;
  checkStorageLabel: string;
  storedLabel: string;
  missingBlobLabel: string;
  storageUnavailableLabel: string;
  expiredLabel: string;
  filterFromLabel: string;
  filterToLabel: string;
  hasChunksLabel: string;
  showUnavailableLabel: string;
  noFilterMatchMessage: string;
  noRecordingsHint: string;
  recordingUnavailableLabel: string;
  selectSessionHint: string;
  previewTitle: string;
  previewLoadingLabel: string;
  loadChunkLabel: string;
  playSessionLabel: string;
  playerLoadingLabel: string;
  playerEmptyLabel: string;
  playerMissingLabel: string;
  playerUnavailableLabel: string;
  playerErrorLabel: string;
  playerImportFailedLabel: string;
  playerFailedLabel: string;
  playerRetryLabel: string;
  playerPartialLabel: string;
  playerEventCountLabel: string;
  retentionTitle: string;
  retentionDescription: string;
  retentionDaysLabel: string;
  retentionBytesLabel: string;
  retentionSaveLabel: string;
  retentionSavingLabel: string;
  retentionSavedLabel: string;
  retentionApplyLabel: string;
  retentionAppliedLabel: string;
  retentionUsageLabel: string;
  retentionOverCapLabel: string;
  retentionStorageLabel: string;
  storageNotConfiguredLabel: string;
  storageNotConfiguredValueLabel: string;
  retentionStorageConfiguredLabel: string;
  retentionPolicyInvalidTemplate: string;
  retentionReadOnlyLabel: string;
  retentionUnverifiedLabel: string;
  retentionUsageSessionsLabel: string;
  retentionUsageChunksLabel: string;
  retentionUsageUnknownSizeTemplate: string;
  retentionUsageExpiredTemplate: string;
  retentionPolicySourceTemplate: string;
  retentionPolicyUpdatedTemplate: string;
  retentionPolicyDaysTemplate: string;
  retentionPolicyCapTemplate: string;
  retentionAppliedSkippedTemplate: string;
  retentionAppliedRemovedTemplate: string;
  retentionAppliedFailedBlobsTemplate: string;
  forbiddenLabel: string;
  noChunksLabel: string;
};

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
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

function visitorIdentity(
  row: ReplayVisitorSummary,
  anonymousLabel: string,
): {
  primary: string;
  secondary: string | null;
} {
  if (!row.identified) {
    return { primary: `${anonymousLabel} · ${row.sessions[0]?.sessionId ?? "—"}`, secondary: null };
  }
  const id = row.userId ?? "—";
  // `Name <email>` with the numeric id underneath; when ZITADEL could not resolve the user, the id is the row.
  if (row.userDisplayName && row.userEmail) {
    return { primary: `${row.userDisplayName} <${row.userEmail}>`, secondary: id };
  }
  if (row.userEmail) return { primary: row.userEmail, secondary: id };
  if (row.userDisplayName) return { primary: row.userDisplayName, secondary: id };
  return { primary: id, secondary: null };
}

function ProbeBadge({
  probe,
  labels,
}: {
  probe: ReplayBlobProbe | undefined;
  labels: { stored: string; missing: string; unavailable: string };
}) {
  // Unchecked rows say nothing: a permanent "…" reads as "still loading" for every row the operator never asked about.
  if (!probe) return null;
  if (probe === "checking") {
    return <span className="text-xs text-muted-foreground">…</span>;
  }
  if (probe === "present") {
    return <span className="text-xs text-emerald-600">{labels.stored}</span>;
  }
  if (probe === "missing") {
    return <span className="text-xs text-destructive">{labels.missing}</span>;
  }
  return <span className="text-xs text-amber-600">{labels.unavailable}</span>;
}

function ChunkOutcome({
  chunk,
  labels,
}: {
  chunk: ReplayChunkLoad;
  labels: {
    eventCount: string;
    empty: string;
    missing: string;
    unavailable: string;
    error: string;
  };
}) {
  if (chunk.state === "loaded") {
    return (
      <p className="text-xs">
        <span className="font-medium">{chunk.events.length}</span> {labels.eventCount}
        {chunk.events.length === 0 ? ` — ${labels.empty}` : null}
      </p>
    );
  }
  if (chunk.state === "missing") {
    return (
      <p className="text-xs text-destructive">
        0 {labels.eventCount} — {labels.missing} ({chunk.reason === "forbidden" ? "403" : "404"})
      </p>
    );
  }
  if (chunk.state === "unavailable") {
    return (
      <p className="text-xs text-amber-600">
        {labels.unavailable} — {chunk.message}
      </p>
    );
  }
  return (
    <p className="text-xs text-destructive">
      {labels.error} — {chunk.message}
    </p>
  );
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
        // A replay viewer may read the policy; changing it needs tenant:manage, which is what the route
        // enforces. When the session read itself failed, do not claim the caller lacks a role they may hold.
        <p className="pb-2 text-xs text-muted-foreground">
          {sessionUnverified ? labels.retentionUnverifiedLabel : labels.retentionReadOnlyLabel}
        </p>
      )}
    </div>
  );
}

export function SessionReplayAdmin({ props }: ComponentCtx<SessionReplayLabels>) {
  const labels = props;
  const playerLabels: ReplayPlayerLabels = {
    loading: labels.playerLoadingLabel,
    empty: labels.playerEmptyLabel,
    missing: labels.playerMissingLabel,
    unavailable: labels.playerUnavailableLabel,
    error: labels.playerErrorLabel,
    importFailed: labels.playerImportFailedLabel,
    playerFailed: labels.playerFailedLabel,
    retry: labels.playerRetryLabel,
    partial: labels.playerPartialLabel,
    eventCount: labels.playerEventCountLabel,
  };
  // One session read for both decisions: may this caller open the panel, and may they change retention. The panel
  // used to keep a second, private copy of the session in a one-shot mount effect; `useActions()` hands back a new
  // `execute` identity on every dispatch (json-render memoises its action context over `loadingActions`), so the
  // effect's cleanup cancelled the fetch it had just started and the `loadedRef` early return meant it was never
  // re-issued — a session read that **succeeded** was dropped and the retention controls never rendered (DEF-WE-2).
  const { loading: sessionLoading, session } = useAdminRouteSession("replay");
  // Retention writes need tenant:manage (the route enforces it); the panel is read-only for a replay viewer.
  const canManageRetention = sessionHasPermission(session, PERMISSIONS.TENANT_MANAGE);
  // A settled-but-unknown session (the read failed or timed out) is not "you lack the role"; say so instead.
  const sessionUnverified = !sessionLoading && session === null;
  const { execute } = useActions();
  useMountAction("listReplaySessions");
  useMountAction("loadReplayRetention");

  const visitors =
    (useStateValue(ADMIN_STATE.replay.sessions) as ReplayVisitorSummary[] | undefined) ?? [];
  const loading = (useStateValue(ADMIN_STATE.replay.loading) as boolean | undefined) ?? true;
  const loadError = useStateValue(ADMIN_STATE.replay.error) as string | null | undefined;
  const storage = useStateValue(ADMIN_STATE.replay.storage) as
    | ReplayStorageStatus
    | null
    | undefined;
  const selectedSessionId = useStateValue(ADMIN_STATE.replay.selectedSessionId) as
    | string
    | null
    | undefined;
  // The player's retry for parent-owned states re-runs the same action the Play button uses.
  const selectedSession = visitors
    .flatMap((visitor) => visitor.sessions ?? [])
    .find((session) => session.sessionId === selectedSessionId);
  const chunkPreview = useStateValue(ADMIN_STATE.replay.chunkPreview) as
    | ReplayChunkLoad
    | null
    | undefined;
  const chunkLoading =
    (useStateValue(ADMIN_STATE.replay.chunkLoading) as boolean | undefined) ?? false;
  const playback = useStateValue(ADMIN_STATE.replay.playback) as
    | ReplayPlaybackState
    | null
    | undefined;
  const blobProbes =
    (useStateValue(ADMIN_STATE.replay.blobProbes) as Record<string, ReplayBlobProbe> | undefined) ??
    {};
  const retention = useStateValue(ADMIN_STATE.replay.retention) as
    | ReplayRetentionUsage
    | null
    | undefined;
  const retentionLoading =
    (useStateValue(ADMIN_STATE.replay.retentionLoading) as boolean | undefined) ?? false;
  const retentionSaving =
    (useStateValue(ADMIN_STATE.replay.retentionSaving) as boolean | undefined) ?? false;
  const retentionSaved =
    (useStateValue(ADMIN_STATE.replay.retentionSaved) as boolean | undefined) ?? false;
  const retentionError = useStateValue(ADMIN_STATE.replay.retentionError) as
    | string
    | null
    | undefined;
  const retentionApplied = useStateValue(ADMIN_STATE.replay.retentionApplied) as
    | ReplayRetentionApply
    | null
    | undefined;

  const [searchQuery, setSearchQuery] = useState("");
  const [activeSearch, setActiveSearch] = useState<string | undefined>(undefined);
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [hasChunks, setHasChunks] = useState(false);
  /** Unavailable recordings (rows whose blobs are gone) are hidden by default; this reveals them with a badge. */
  const [showUnavailable, setShowUnavailable] = useState(false);
  const [expandedVisitor, setExpandedVisitor] = useState<string | null>(null);

  useEffect(() => {
    // Probe the first chunk of every session in the open visitor row, so a recording whose blobs are gone is shown
    // as unavailable instead of offering Play and then failing chunk by chunk. One HEAD per session, on demand.
    if (!expandedVisitor) return;
    const visitor = visitors.find((entry) => entry.visitorKey === expandedVisitor);
    for (const session of visitor?.sessions ?? []) {
      const key = session.storageKeys[0];
      if (key && !blobProbes[key]) {
        void execute({ action: "probeReplayBlob", params: { storageKey: key } });
      }
    }
  }, [expandedVisitor, visitors, blobProbes, execute]);

  function currentFilter(): {
    q?: string;
    from?: string;
    to?: string;
    hasChunks?: boolean;
  } {
    const filter: { q?: string; from?: string; to?: string; hasChunks?: boolean } = {};
    // `<input type="date">` is a **local** calendar day, so the bounds are local-day instants converted to UTC. Using a `Z`
    // suffix read the operator's "today" as UTC midnight and dropped/added hours at the edges.
    if (fromDate) filter.from = new Date(`${fromDate}T00:00:00`).toISOString();
    if (toDate) filter.to = new Date(`${toDate}T23:59:59.999`).toISOString();
    if (hasChunks) filter.hasChunks = true;
    return filter;
  }

  function reload(filter: { q?: string; from?: string; to?: string; hasChunks?: boolean }) {
    void execute({ action: "listReplaySessions", params: filter });
  }

  function playSession(session: ReplaySessionSummary) {
    void execute({
      action: "playReplaySession",
      params: { sessionId: session.sessionId, storageKeys: session.storageKeys },
    });
  }

  function probe(session: ReplaySessionSummary) {
    const key = session.storageKeys[0];
    if (!key) return;
    void execute({ action: "probeReplayBlob", params: { storageKey: key } });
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

  const columns: DataTableColumn<ReplayVisitorSummary>[] = [
    {
      key: "user",
      header: labels.userColumnHeader,
      cell: (row) => {
        const identity = visitorIdentity(row, labels.anonymousVisitorLabel);
        return (
          <div className="space-y-0.5 text-xs">
            <div className="font-medium">{identity.primary}</div>
            {identity.secondary ? (
              <div className="font-mono text-muted-foreground">{identity.secondary}</div>
            ) : null}
          </div>
        );
      },
    },
    {
      key: "sessions",
      header: labels.sessionColumnHeader,
      cell: (row) => (
        <div className="flex items-center gap-2 text-xs">
          <span>{row.sessionCount}</span>
          <button
            type="button"
            className="underline"
            onClick={() => {
              setExpandedVisitor((current) => (current === row.visitorKey ? null : row.visitorKey));
            }}
          >
            {expandedVisitor === row.visitorKey
              ? labels.collapseSessionsLabel
              : labels.expandSessionsLabel}
          </button>
        </div>
      ),
    },
    {
      key: "chunks",
      header: labels.chunksColumnHeader,
      cell: (row) => row.chunkCount,
    },
    {
      key: "lastSeen",
      header: labels.lastSeenColumnHeader,
      cell: (row) => new Date(row.lastTimestamp).toLocaleString(),
    },
    {
      key: "storage",
      header: labels.storageColumnHeader,
      cell: (row) => {
        const first = row.sessions.flatMap((session) => session.storageKeys)[0];
        return (
          <div className="flex flex-col gap-1 text-xs">
            {row.retentionExpired ? (
              <span className="rounded bg-amber-100 px-1.5 py-0.5 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200">
                {labels.expiredLabel}
              </span>
            ) : null}
            {first ? (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  className="underline"
                  onClick={() => {
                    void execute({ action: "probeReplayBlob", params: { storageKey: first } });
                  }}
                >
                  {labels.checkStorageLabel}
                </button>
                <ProbeBadge
                  probe={blobProbes[first]}
                  labels={{
                    stored: labels.storedLabel,
                    missing: labels.missingBlobLabel,
                    unavailable: labels.storageUnavailableLabel,
                  }}
                />
              </div>
            ) : (
              <span className="text-muted-foreground">{labels.noChunksLabel}</span>
            )}
          </div>
        );
      },
    },
  ];

  // Rows whose blobs are gone cannot play; hide them by default so the console never offers a dead recording.
  const visibleVisitors = showUnavailable
    ? visitors
    : visitors
        .map((visitor) => ({
          ...visitor,
          sessions: visitor.sessions.filter((session) => session.available),
        }))
        .filter((visitor) => visitor.sessions.length > 0);
  const expanded =
    visibleVisitors.find((visitor) => visitor.visitorKey === expandedVisitor) ?? null;

  // No route-level gate: the panel is in the document because the edge projected it for this session. The session read
  // above exists only for the retention write affordance below (tenant:manage), which is narrower than the panel.

  return (
    <div className="space-y-6">
      {loadError ? (
        <Alert variant="destructive">
          <AlertDescription>{loadError}</AlertDescription>
        </Alert>
      ) : null}

      {storage && !storage.configured ? (
        <Alert variant="destructive">
          <AlertDescription>{labels.storageNotConfiguredLabel}</AlertDescription>
        </Alert>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>{labels.title}</CardTitle>
          {labels.description ? <CardDescription>{labels.description}</CardDescription> : null}
        </CardHeader>
        <CardContent className="space-y-4">
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              const q = searchQuery.trim();
              setActiveSearch(q || undefined);
              reload({ ...currentFilter(), ...(q ? { q } : {}) });
            }}
          >
            <div className="min-w-[14rem] flex-1">
              <Input
                type="search"
                value={searchQuery}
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
            <label className="flex items-center gap-2 pb-2 text-xs">
              <input
                type="checkbox"
                checked={hasChunks}
                onChange={(event) => setHasChunks(event.target.checked)}
              />
              {labels.hasChunksLabel}
            </label>
            <label className="flex items-center gap-2 pb-2 text-xs">
              <input
                type="checkbox"
                checked={showUnavailable}
                onChange={(event) => setShowUnavailable(event.target.checked)}
              />
              {labels.showUnavailableLabel}
            </label>
            <Button type="submit" size="sm" disabled={loading}>
              {labels.searchLabel}
            </Button>
            {activeSearch || fromDate || toDate || hasChunks ? (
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
                  setHasChunks(false);
                  reload({});
                }}
              >
                {labels.clearSearchLabel}
              </Button>
            ) : null}
          </form>

          {loading ? (
            <p className="text-sm text-muted-foreground">{labels.loadingLabel}</p>
          ) : visibleVisitors.length === 0 ? (
            <div className="space-y-1 rounded-md border bg-muted/20 p-4 text-sm text-muted-foreground">
              <p className="font-medium">{labels.empty}</p>
              <p className="text-xs">
                {activeSearch || fromDate || toDate || hasChunks
                  ? labels.noFilterMatchMessage
                  : labels.noRecordingsHint}
              </p>
            </div>
          ) : (
            <div className="max-h-[28rem] overflow-y-auto">
              <DataTable
                columns={columns}
                rows={visibleVisitors}
                rowKey={(row) => row.visitorKey}
                emptyMessage={labels.empty}
              />
            </div>
          )}

          {expanded ? (
            <div className="space-y-2 rounded-md border p-3">
              <p className="text-sm font-medium">
                {visitorIdentity(expanded, labels.anonymousVisitorLabel).primary} ·{" "}
                {expanded.sessionCount} {labels.sessionColumnHeader.toLowerCase()}
              </p>
              <ul className="space-y-3 text-sm">
                {expanded.sessions.map((session) => (
                  <li key={session.sessionId} className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <code className="rounded bg-muted px-2 py-1 text-xs">
                        {session.sessionId}
                      </code>
                      <span className="text-xs text-muted-foreground">
                        {session.chunkCount} {labels.chunksColumnHeader.toLowerCase()} ·{" "}
                        {new Date(session.lastTimestamp).toLocaleString()}
                      </span>
                      {session.identifiedMidSession ? (
                        <span className="text-xs text-muted-foreground">
                          {labels.identifiedMidSessionLabel}
                        </span>
                      ) : null}
                      {session.retentionExpired ? (
                        <span className="text-xs text-amber-700">{labels.expiredLabel}</span>
                      ) : null}
                      {session.storageKeys.length > 0 ? (
                        blobProbes[session.storageKeys[0] ?? ""] === "missing" ? (
                          <span className="text-xs text-destructive" role="status">
                            {labels.recordingUnavailableLabel}
                          </span>
                        ) : (
                          <Button
                            type="button"
                            size="sm"
                            disabled={blobProbes[session.storageKeys[0] ?? ""] === "checking"}
                            onClick={() => playSession(session)}
                          >
                            {labels.playSessionLabel}
                          </Button>
                        )
                      ) : (
                        <span className="text-xs text-muted-foreground">
                          {labels.noChunksLabel}
                        </span>
                      )}
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => probe(session)}
                      >
                        {labels.checkStorageLabel}
                      </Button>
                    </div>
                    {session.storageKeys.length > 0 ? (
                      <ul className="space-y-1">
                        {session.storageKeys.map((key) => (
                          <li key={key} className="flex flex-wrap items-center gap-2">
                            <code className="rounded bg-muted px-2 py-1 text-[11px]">{key}</code>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={chunkLoading && selectedSessionId === session.sessionId}
                              onClick={() =>
                                void execute({
                                  action: "loadReplayChunk",
                                  params: { storageKey: key, sessionId: session.sessionId },
                                })
                              }
                            >
                              {labels.loadChunkLabel}
                            </Button>
                            <ProbeBadge
                              probe={blobProbes[key]}
                              labels={{
                                stored: labels.storedLabel,
                                missing: labels.missingBlobLabel,
                                unavailable: labels.storageUnavailableLabel,
                              }}
                            />
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{labels.previewTitle}</CardTitle>
          <CardDescription className="font-mono text-xs">
            {selectedSessionId ?? "—"}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {chunkLoading ? (
            <p className="text-sm text-muted-foreground">{labels.previewLoadingLabel}</p>
          ) : null}
          {chunkPreview ? (
            <ChunkOutcome
              chunk={chunkPreview}
              labels={{
                eventCount: playerLabels.eventCount,
                empty: playerLabels.empty,
                missing: playerLabels.missing,
                unavailable: playerLabels.unavailable,
                error: playerLabels.error,
              }}
            />
          ) : null}
          {playback ? (
            <ReplayPlayer
              state={playback}
              labels={playerLabels}
              onRetry={selectedSession ? () => playSession(selectedSession) : undefined}
            />
          ) : (
            // Loading a single chunk sets `selectedSessionId` but no playback; showing "Loading replay…" for that left the card
            // stuck on a spinner that never resolved.
            <p className="text-sm text-muted-foreground">{labels.selectSessionHint}</p>
          )}
        </CardContent>
      </Card>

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
                  {labels.retentionUsageChunksLabel} · {formatBytes(retention.usage.bytes)}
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
                    bytes: formatBytes(retention.policy.maxBytes),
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
                        bytes: formatBytes(retentionApplied.removedBytes),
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
    </div>
  );
}
