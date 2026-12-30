import type { AdminComponentProps } from "@noname/catalog";
import type { SessionReplay } from "@noname/contracts";
import type { ReplayPlaybackState } from "../../../data/session-replay";
import { ReplayPlayer } from "../replay/ReplayPlayer";

type SessionsLabels = AdminComponentProps<"SessionsAdmin">;

export function SessionReplayPanel({
  labels,
  playback,
  replay,
  seekToTimestampMs,
  onRetry,
}: Readonly<{
  labels: SessionsLabels;
  playback: ReplayPlaybackState | null;
  replay: SessionReplay | undefined;
  seekToTimestampMs: number | null;
  onRetry: () => void;
}>) {
  if (!replay || replay.chunks.length === 0) {
    return <p className="text-sm text-muted-foreground">{labels.sessionReplayNoRecordingLabel}</p>;
  }
  return (
    <div className="space-y-3">
      <p className="text-sm font-medium">{labels.sessionReplayTitle}</p>
      <p className="text-xs text-muted-foreground">{labels.sessionReplayHint}</p>
      <ReplayPlayer
        state={playback ?? { status: "loading" }}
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
        seekToTimestampMs={seekToTimestampMs}
        onRetry={onRetry}
      />
      <details className="rounded-md border p-3 text-xs">
        <summary className="cursor-pointer font-medium">
          {labels.replayChunksLabel}: {replay.chunkCount}
        </summary>
        <div className="mt-2 space-y-1 text-muted-foreground">
          {replay.expiredChunkCount > 0 ? (
            <p>
              {labels.replayExpiredChunksLabel}: {replay.expiredChunkCount}
            </p>
          ) : null}
          <p>{labels.storageKeysLabel}:</p>
          <ul className="space-y-1">
            {replay.chunks.map((chunk) => (
              <li key={chunk.eventId}>
                <code className="select-all rounded bg-muted px-2 py-1 text-[11px] text-foreground">
                  {chunk.storageKey ?? labels.noChunksLabel}
                </code>
              </li>
            ))}
          </ul>
        </div>
      </details>
    </div>
  );
}
