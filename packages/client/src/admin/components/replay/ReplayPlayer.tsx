import { useCallback, useEffect, useRef, useState } from "react";
import type Player from "rrweb-player";
import type { ReplayPlaybackState } from "../../../data/session-replay";

export interface ReplayPlayerLabels {
  loading: string;
  empty: string;
  missing: string;
  unavailable: string;
  error: string;
  importFailed: string;
  retry: string;
  partial: string;
  eventCount: string;
}

export const DEFAULT_REPLAY_PLAYER_LABELS: ReplayPlayerLabels = {
  loading: "Loading replay…",
  empty: "These chunks contain no rrweb events.",
  missing: "Replay storage no longer has these chunks.",
  unavailable: "Replay storage is unavailable.",
  error: "The replay could not be loaded.",
  importFailed: "The replay player bundle failed to load.",
  retry: "Try again",
  partial: "Some chunks are missing from this recording.",
  eventCount: "rrweb events",
};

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
 */
export function ReplayPlayer({
  state,
  labels = DEFAULT_REPLAY_PLAYER_LABELS,
}: {
  state: ReplayPlaybackState;
  labels?: ReplayPlayerLabels;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const playerRef = useRef<Player | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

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

  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` is the retry trigger, read only to force a re-run.
  useEffect(() => {
    setImportError(null);
    disposePlayer();
    if (!readyEvents) return;

    let cancelled = false;
    const target = containerRef.current;
    if (!target) return;

    void (async () => {
      try {
        const [{ default: rrwebPlayer }, _css] = await Promise.all([
          import("rrweb-player"),
          import("rrweb-player/dist/style.css"),
        ]);
        if (cancelled || !containerRef.current) return;

        containerRef.current.replaceChildren();
        playerRef.current = new rrwebPlayer({
          target: containerRef.current,
          props: {
            events: readyEvents as never,
            width: Math.min(1024, containerRef.current.clientWidth || 1024),
            height: 576,
            autoPlay: false,
            showController: true,
          },
        });
      } catch (error) {
        // The import is a network request for a lazy chunk: a stale build or a blocked CDN used to leave a blank card with no
        // message and no way to notice. It is a stated failure now, with a retry that re-runs the import.
        if (cancelled) return;
        setImportError(error instanceof Error ? error.message : String(error));
      }
    })();

    return () => {
      cancelled = true;
      disposePlayer();
    };
  }, [readyEvents, attempt, disposePlayer]);

  if (state.status === "loading") {
    return <StateNote tone="muted" title={labels.loading} />;
  }

  if (state.status === "empty") {
    return (
      <StateNote
        tone="muted"
        title={labels.empty}
        detail={`0 ${labels.eventCount} across ${state.totalChunks} chunk(s). The chunks are stored, but they carry no playable events.`}
      />
    );
  }

  if (state.status === "missing") {
    return (
      <StateNote
        tone="destructive"
        title={labels.missing}
        detail={`${state.missingChunks} of ${state.totalChunks} chunk(s) answered 404/403. They may have expired or been purged by the retention policy.`}
      />
    );
  }

  if (state.status === "unavailable") {
    return <StateNote tone="destructive" title={labels.unavailable} detail={state.message} />;
  }

  if (state.status === "error") {
    return <StateNote tone="destructive" title={labels.error} detail={state.message} />;
  }

  const eventCount = state.events.length;

  if (importError) {
    return (
      <StateNote
        tone="destructive"
        title={labels.importFailed}
        detail={importError}
        action={{ label: labels.retry, onClick: () => setAttempt((value) => value + 1) }}
      />
    );
  }

  return (
    <div className="space-y-2">
      {state.missingChunks > 0 ? (
        <p className="text-xs text-muted-foreground">
          {labels.partial} {state.missingChunks} of {state.totalChunks} chunk(s) missing.
        </p>
      ) : null}
      <p className="text-xs text-muted-foreground">
        <span className="font-medium">{eventCount}</span> {labels.eventCount} across{" "}
        {state.totalChunks - state.missingChunks} chunk(s).
      </p>
      <div
        ref={containerRef}
        className="overflow-hidden rounded-md border bg-muted/20 [&_.rr-player]:mx-auto"
      />
    </div>
  );
}
