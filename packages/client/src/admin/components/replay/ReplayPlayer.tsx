import { useCallback, useEffect, useRef, useState } from "react";
import type Player from "rrweb-player";
import type { ReplayPlaybackState } from "../../../data/session-replay";
import { buildReplayTimeline } from "./replay-timeline";

export interface ReplayPlayerProps {
  state: ReplayPlaybackState;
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
  playerEmptyDetailTemplate: string;
  playerMissingDetailTemplate: string;
  playerPartialCountTemplate: string;
  playerEventCountTemplate: string;
  timelineTitle: string;
  timelineHint: string;
  timelineNavigationLabel: string;
  timelineClickLabel: string;
  timelineInputLabel: string;
  timelineCustomLabel: string;
  /**
   * Absolute timestamp (epoch ms) to seek to, e.g. an error or request moment from the session
   * timeline. rrweb's `goto` takes an offset from the recording start, so the player computes the
   * offset from the first stored event's timestamp.
   */
  seekToTimestampMs?: number | null;
  /** Parent-owned refetch for `unavailable`/`error`; without it those states carry no dead button. */
  onRetry?: () => void;
}

/** The recording start (first stored rrweb event timestamp), or null when no event carries one. */
export function replayRecordingStartMs(events: readonly unknown[]): number | null {
  for (const event of events) {
    if (typeof event !== "object" || event === null) continue;
    const timestamp = (event as { timestamp?: unknown }).timestamp;
    if (typeof timestamp === "number" && Number.isFinite(timestamp) && timestamp >= 0) {
      return timestamp;
    }
  }
  return null;
}

/** Offset passed to rrweb `goto` for an absolute timeline moment, clamped at the recording start. */
export function replaySeekOffsetMs(
  events: readonly unknown[],
  seekToTimestampMs: number,
): number | null {
  const start = replayRecordingStartMs(events);
  if (start === null || !Number.isFinite(seekToTimestampMs)) return null;
  return Math.max(0, Math.round(seekToTimestampMs - start));
}

function formatOffset(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const pad = (value: number) => String(value).padStart(2, "0");
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${minutes}:${pad(seconds)}`;
}

function fillTemplate(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in values ? String(values[key]) : match,
  );
}

function StateNote({
  tone,
  title,
  detail,
  action,
}: {
  tone: "muted" | "destructive";
  title: string;
  detail?: string;
  action?: { label: string; onClick: () => void };
}) {
  return (
    <div
      className={
        tone === "destructive"
          ? "space-y-1 rounded-md border border-destructive/40 bg-destructive/5 p-4 text-sm"
          : "space-y-1 rounded-md border bg-muted/20 p-4 text-sm text-muted-foreground"
      }
    >
      <p className="font-medium">{title}</p>
      {detail ? <p className="text-xs">{detail}</p> : null}
      {action ? (
        <button type="button" className="text-xs underline" onClick={action.onClick}>
          {action.label}
        </button>
      ) : null}
    </div>
  );
}

/**
 * Mount rrweb-player for a merged session event list — and say what happened when it cannot.
 *
 * The parent had no state at all: it dynamic-imported `rrweb-player` inside a `void (async () => …)()` with no `catch`, mounted
 * only when the merged list was non-empty, and never destroyed the player. So a 404, a 403, an empty recording and a failed
 * import all rendered as the same blank card, and a replayed session leaked its Svelte instance on every re-render.
 *
 * The container is rendered in **every** state (hidden when there is nothing to mount) because the retry path needs it: a
 * container that only exists for a successful import leaves "Try again" with nowhere to mount, and the retry became a no-op
 * that just cleared the message.
 */
export function ReplayPlayer({
  state,
  playerLoadingLabel,
  playerEmptyLabel,
  playerMissingLabel,
  playerUnavailableLabel,
  playerErrorLabel,
  playerImportFailedLabel,
  playerFailedLabel,
  playerRetryLabel,
  playerPartialLabel,
  playerEventCountLabel,
  playerEmptyDetailTemplate,
  playerMissingDetailTemplate,
  playerPartialCountTemplate,
  playerEventCountTemplate,
  timelineTitle,
  timelineHint,
  timelineNavigationLabel,
  timelineClickLabel,
  timelineInputLabel,
  timelineCustomLabel,
  seekToTimestampMs = null,
  onRetry,
}: ReplayPlayerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const playerRef = useRef<Player | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [playerError, setPlayerError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const pendingSeekRef = useRef<number | null>(null);

  const disposePlayer = useCallback(() => {
    const player = playerRef.current as (Player & { $destroy?: () => void }) | null;
    playerRef.current = null;
    try {
      player?.$destroy?.();
    } catch {
      // A destroyed Svelte component can throw on a second destroy; the DOM clear below is the fallback.
    }
    containerRef.current?.replaceChildren();
  }, []);

  const readyEvents = state.status === "ready" && state.events.length > 0 ? state.events : null;
  const timeline = readyEvents
    ? buildReplayTimeline(readyEvents, {
        timelineNavigationLabel,
        timelineClickLabel,
        timelineInputLabel,
        timelineCustomLabel,
      })
    : null;

  const applySeek = useCallback(() => {
    const target = pendingSeekRef.current;
    if (target === null || !readyEvents || !playerRef.current) return;
    const offset = replaySeekOffsetMs(readyEvents, target);
    if (offset === null) return;
    const player = playerRef.current as Player & {
      goto?: (timeOffset: number, play?: boolean) => void;
    };
    player.goto?.(offset, true);
  }, [readyEvents]);

  useEffect(() => {
    pendingSeekRef.current = seekToTimestampMs;
    applySeek();
  }, [seekToTimestampMs, applySeek]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` is the retry trigger, read only to force a re-run.
  useEffect(() => {
    setImportError(null);
    setPlayerError(null);
    disposePlayer();
    if (!readyEvents) return;

    let cancelled = false;
    const target = containerRef.current;
    if (!target) return;

    void (async () => {
      let PlayerConstructor: typeof Player;
      try {
        const [{ default: rrwebPlayer }] = await Promise.all([
          import("rrweb-player"),
          import("rrweb-player/dist/style.css"),
        ]);
        PlayerConstructor = rrwebPlayer;
      } catch (error) {
        // A lazy chunk fetch (stale build, blocked CDN) — distinct from a player that loaded but could not start.
        if (!cancelled) {
          setImportError(error instanceof Error ? error.message : String(error));
        }
        return;
      }
      if (cancelled || !containerRef.current) return;

      try {
        containerRef.current.replaceChildren();
        playerRef.current = new PlayerConstructor({
          target: containerRef.current,
          props: {
            events: readyEvents as never,
            width: Math.min(1024, containerRef.current.clientWidth || 1024),
            height: 576,
            autoPlay: false,
            showController: true,
          },
        });
        applySeek();
      } catch (error) {
        if (!cancelled) {
          setPlayerError(error instanceof Error ? error.message : String(error));
        }
      }
    })();

    return () => {
      cancelled = true;
      disposePlayer();
    };
  }, [readyEvents, attempt, disposePlayer, applySeek]);

  const retryAction = {
    label: playerRetryLabel,
    onClick: () => setAttempt((value) => value + 1),
  };

  if (state.status === "loading") {
    return <StateNote tone="muted" title={playerLoadingLabel} />;
  }

  if (state.status === "empty") {
    return (
      <StateNote
        tone="muted"
        title={playerEmptyLabel}
        detail={fillTemplate(playerEmptyDetailTemplate, {
          eventCount: playerEventCountLabel,
          chunks: state.totalChunks,
        })}
      />
    );
  }

  if (state.status === "missing") {
    return (
      <StateNote
        tone="destructive"
        title={playerMissingLabel}
        detail={fillTemplate(playerMissingDetailTemplate, {
          missing: state.missingChunks,
          total: state.totalChunks,
        })}
      />
    );
  }

  if (state.status === "unavailable") {
    return (
      <StateNote
        tone="destructive"
        title={playerUnavailableLabel}
        detail={state.message}
        action={onRetry ? { label: playerRetryLabel, onClick: onRetry } : undefined}
      />
    );
  }

  if (state.status === "error") {
    return (
      <StateNote
        tone="destructive"
        title={playerErrorLabel}
        detail={state.message}
        action={onRetry ? { label: playerRetryLabel, onClick: onRetry } : undefined}
      />
    );
  }

  const eventCount = state.events.length;
  const failure = importError
    ? { title: playerImportFailedLabel, detail: importError }
    : playerError
      ? { title: playerFailedLabel, detail: playerError }
      : null;

  return (
    <div className="space-y-2">
      {failure ? (
        <StateNote
          tone="destructive"
          title={failure.title}
          detail={failure.detail}
          action={retryAction}
        />
      ) : null}
      {state.missingChunks > 0 ? (
        <p className="text-xs text-muted-foreground">
          {playerPartialLabel}{" "}
          {fillTemplate(playerPartialCountTemplate, {
            missing: state.missingChunks,
            total: state.totalChunks,
          })}
        </p>
      ) : null}
      <p className="text-xs text-muted-foreground">
        {fillTemplate(playerEventCountTemplate, {
          count: eventCount,
          eventCount: playerEventCountLabel,
          chunks: state.totalChunks - state.missingChunks,
        })}
      </p>
      {/* Always mounted: the retry path needs a target, and a hidden container costs nothing. */}
      <div
        ref={containerRef}
        className={`overflow-hidden rounded-md border bg-muted/20 [&_.rr-player]:mx-auto ${
          failure ? "hidden" : ""
        }`}
      />
      {timeline && timeline.length > 0 ? (
        <div className="space-y-1 rounded-md border p-3">
          <p className="text-xs font-medium">{timelineTitle}</p>
          <p className="text-xs text-muted-foreground">{timelineHint}</p>
          <ul className="max-h-48 divide-y overflow-y-auto rounded border">
            {timeline.map((marker) => (
              <li key={marker.id}>
                <button
                  type="button"
                  className="flex w-full items-center gap-2 px-2 py-1.5 text-left text-xs hover:bg-muted/40"
                  onClick={() => playerRef.current?.goto?.(marker.offsetMs, true)}
                >
                  <span className="font-mono text-muted-foreground">
                    {formatOffset(marker.offsetMs)}
                  </span>
                  <span>{marker.label}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
