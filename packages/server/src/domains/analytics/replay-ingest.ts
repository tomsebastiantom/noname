import { gunzipSync } from "node:zlib";
import { replayIngestBodySchema } from "@noname/contracts";
import { ValidationError } from "../../kernel/errors/domain-error";

export type ReplayChunk = {
  sessionId: string;
  timestamp: number;
  events: unknown[];
};

export function isGzipBuffer(buf: Buffer): boolean {
  return buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b;
}

/** Parse replay ingest body — supports legacy JSON and gzip (O3). */
export function parseReplayIngestBody(raw: Buffer, contentType: string | undefined): ReplayChunk {
  const gzip =
    contentType?.includes("application/gzip") === true ||
    contentType?.includes("application/x-gzip") === true ||
    isGzipBuffer(raw);

  const jsonText = gzip ? gunzipSync(raw).toString("utf8") : raw.toString("utf8");
  const rawBody: unknown = JSON.parse(jsonText);
  const parsed = replayIngestBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    throw new ValidationError("body", "invalid replay payload");
  }
  const body = parsed.data;

  return {
    sessionId: body.sessionId ?? "",
    timestamp: body.timestamp ?? Date.now(),
    events: Array.isArray(body.events) ? body.events : [],
  };
}

export function replayChunkExtension(gzip: boolean): string {
  return gzip ? ".json.gz" : ".json";
}

/** Replay blob keys are org-prefixed: one layout, used by the writer and the read guard. */
export function replayStorageKeyPrefix(orgId: string): string {
  return `replays/${orgId}/`;
}

/**
 * The tenant's retention policy shares the org prefix but is not a recording.
 *
 * The chunk route must not serve it: that would publish configuration through the playback path, and the player would try to
 * play a policy object.
 */
export function isReplayPolicyKey(storageKey: string): boolean {
  return /(^|\/)retention\.json(\.gz)?$/.test(storageKey);
}

/** Reject traversal, cross-org access and non-replay extensions. A domain invariant, not an HTTP rule. */
export function assertReplayStorageKey(orgId: string, storageKey: string): boolean {
  if (!storageKey.startsWith(replayStorageKeyPrefix(orgId))) return false;
  if (storageKey.includes("..")) return false;
  return /\.json(\.gz)?$/.test(storageKey);
}
