import { gunzipSync } from "node:zlib";
import {
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  PutObjectCommand,
} from "@aws-sdk/client-s3";
import { createS3Client, type R2Config, r2ConfigFromEnv } from "../../kernel/runtime/r2";
import { noteSwallowed, noteSwallowedUnreachable } from "../../platform/swallowed";
import { isGzipBuffer, replayChunkExtension, replayStorageKeyPrefix } from "./replay-ingest";
import type { ReplayStoredPolicy } from "./replay-retention";

/**
 * The one S3/R2 surface replay uses: chunks, their sizes, and the tenant's retention policy object.
 *
 * The policy lives here rather than in Postgres because nothing in the repo owns per-org replay configuration and a new column
 * would need a migration this lane does not own. The trade-off (a dev bucket with no PVC forgets the policy on restart) is
 * recorded in `docs/2026-12-05/REPLAY-RETENTION-BUDGET.md`; production R2 is durable.
 */
/** A chunk read has three outcomes; collapsing "unavailable" into "missing" reported an outage as an expired recording. */
export type ReplayChunkRead =
  | { state: "found"; body: string }
  | { state: "missing" }
  | { state: "unavailable"; message: string };

export type ReplayChunkExistence = "present" | "missing" | "unavailable";

/** A partial `DeleteObjects` answer: only the confirmed keys may have their rows deleted, the rest stay retryable. */
export interface ReplayChunkDeletion {
  removedKeys: string[];
  failedKeys: string[];
}

export interface ReplayBlobStorage {
  putChunk(
    orgId: string,
    sessionId: string,
    chunkId: string,
    body: Buffer,
    gzip: boolean,
  ): Promise<string>;
  getChunk(storageKey: string): Promise<ReplayChunkRead>;
  /** Cheap existence probe for the "missing blob" badge — no body is transferred. */
  headChunk(storageKey: string): Promise<ReplayChunkExistence>;
  /** Stored bytes, for the retention cap on rows that predate size recording. */
  sizeOf(storageKey: string): Promise<number | null>;
  /** Delete blobs by key; a key S3 refused is reported as failed, never counted as removed. */
  deleteChunks(storageKeys: string[]): Promise<ReplayChunkDeletion>;
  readPolicy(orgId: string): Promise<unknown | null>;
  writePolicy(orgId: string, policy: ReplayStoredPolicy): Promise<void>;
  /**
   * Diagnostics, optional on purpose: an adapter that cannot report its endpoint or probe a bucket must not make playback fail.
   * The real S3 adapter implements both; a test double need not.
   */
  describe?(): ReplayStorageDescription;
  /** HeadBucket with a short deadline: the boot message and the console both need a yes/no, never a hang. */
  probe?(timeoutMs?: number): Promise<boolean>;
}

export interface ReplayStorageDescription {
  configured: boolean;
  endpoint: string | null;
}

/** The policy object sits beside the session directories, under the org prefix the read guard already enforces. */
export function replayPolicyKey(orgId: string): string {
  return `${replayStorageKeyPrefix(orgId)}retention.json`;
}

/** The one message the boot log and the 503 chunk response share, so the port in it is the contract's port. */
export function replayStorageUnavailableMessage(endpoint: string | null): string {
  const where = endpoint ?? "the configured R2_ENDPOINT";
  return `Replay storage is unavailable at ${where} — chunks cannot be written or read until the object store is reachable.`;
}

const DELETE_BATCH = 1000;

function isNotFound(error: unknown): boolean {
  const candidate = error as { name?: string; $metadata?: { httpStatusCode?: number } } | null;
  return (
    candidate?.name === "NoSuchKey" ||
    candidate?.name === "NotFound" ||
    candidate?.$metadata?.httpStatusCode === 404
  );
}

/** S3/R2 blob store for rrweb chunks — same docker s3rver / prod R2 as assets. */
export function createReplayBlobStorage(config?: R2Config | null): ReplayBlobStorage | null {
  const cfg = config ?? r2ConfigFromEnv();
  if (!cfg) return null;

  const client = createS3Client(cfg);

  return {
    async putChunk(orgId, sessionId, chunkId, body, gzip) {
      const ext = replayChunkExtension(gzip);
      const key = `${replayStorageKeyPrefix(orgId)}${sessionId}/${chunkId}${ext}`;
      const mimeType = gzip ? "application/gzip" : "application/json";
      // Replay chunks are not assets: their keys are session-scoped and never leave the server, so they write
      // through the client directly. (EXT-02 moved the asset adapter to digest-addressed keys the caller cannot
      // choose; borrowing it here was the reason this module used to pass its own key.)
      await client.send(
        new PutObjectCommand({
          Bucket: cfg.bucket,
          Key: key,
          Body: body,
          ContentType: mimeType,
        }),
      );
      return key;
    },

    async getChunk(storageKey) {
      try {
        const res = await client.send(
          new GetObjectCommand({
            Bucket: cfg.bucket,
            Key: storageKey,
          }),
        );
        if (!res.Body) return { state: "missing" as const };
        const raw = Buffer.from(await res.Body.transformToByteArray());
        const body =
          storageKey.endsWith(".json.gz") || isGzipBuffer(raw)
            ? gunzipSync(raw).toString("utf8")
            : raw.toString("utf8");
        return { state: "found" as const, body };
      } catch (cause) {
        if (isNotFound(cause)) return { state: "missing" as const };
        // A configured-but-down bucket is an outage, not an expired recording: the route answers 503 and the console shows
        // "storage is unavailable" instead of "these chunks expired".
        noteSwallowed("analytics.replay-storage", cause);
        return {
          state: "unavailable" as const,
          message: replayStorageUnavailableMessage(cfg.endpoint),
        };
      }
    },

    async headChunk(storageKey) {
      try {
        await client.send(new HeadObjectCommand({ Bucket: cfg.bucket, Key: storageKey }));
        return "present" as const;
      } catch (cause) {
        if (isNotFound(cause)) return "missing" as const;
        noteSwallowed("analytics.replay-storage-head", cause);
        return "unavailable" as const;
      }
    },

    async sizeOf(storageKey) {
      try {
        const res = await client.send(
          new HeadObjectCommand({ Bucket: cfg.bucket, Key: storageKey }),
        );
        const bytes = res.ContentLength;
        return typeof bytes === "number" && bytes >= 0 ? bytes : null;
      } catch (cause) {
        if (!isNotFound(cause)) noteSwallowed("analytics.replay-storage-size", cause);
        return null;
      }
    },

    async deleteChunks(storageKeys) {
      const removedKeys: string[] = [];
      const failedKeys: string[] = [];
      for (let start = 0; start < storageKeys.length; start += DELETE_BATCH) {
        const batch = storageKeys.slice(start, start + DELETE_BATCH);
        try {
          const res = await client.send(
            new DeleteObjectsCommand({
              Bucket: cfg.bucket,
              Delete: { Objects: batch.map((Key) => ({ Key })) },
            }),
          );
          const deleted = new Set((res.Deleted ?? []).map((entry) => entry.Key ?? ""));
          for (const key of batch) {
            if (deleted.has(key)) removedKeys.push(key);
            else failedKeys.push(key);
          }
          // `Errors` is per-key and does not make the request fail: ignoring it would delete the rows of blobs that were never
          // removed — orphaned blobs, the exact outcome the blobs-first order exists to prevent.
          for (const error of res.Errors ?? []) {
            const key = error.Key ?? "";
            if (key && !removedKeys.includes(key)) failedKeys.push(key);
          }
        } catch (cause) {
          noteSwallowed("analytics.replay-storage-delete", cause);
          failedKeys.push(...batch);
        }
      }
      return { removedKeys, failedKeys: [...new Set(failedKeys)] };
    },

    async readPolicy(orgId) {
      const key = replayPolicyKey(orgId);
      try {
        const res = await client.send(new GetObjectCommand({ Bucket: cfg.bucket, Key: key }));
        if (!res.Body) return null;
        const raw = Buffer.from(await res.Body.transformToByteArray()).toString("utf8");
        return JSON.parse(raw) as unknown;
      } catch (cause) {
        if (isNotFound(cause)) return null;
        // A read failure is not "no policy": let the store decide (it falls back to the default and reports the gap on save).
        throw cause;
      }
    },

    async writePolicy(orgId, policy) {
      await client.send(
        new PutObjectCommand({
          Bucket: cfg.bucket,
          Key: replayPolicyKey(orgId),
          Body: Buffer.from(JSON.stringify(policy), "utf8"),
          ContentType: "application/json",
        }),
      );
    },

    describe() {
      return { configured: true, endpoint: cfg.endpoint };
    },

    /**
     * One `HeadBucket`, budgeted for a **cold** signed request.
     *
     * 1.5 s was the old budget and it reported a healthy object store as unavailable: the first signed call through a
     * port-forward pays DNS + TCP + a full round trip, and the SDK's own retries burn the signal before the store
     * answers (`attempts: 3, totalRetryDelay: 162`, then `TimeoutError`). A false "unavailable" is worse than a slow
     * probe — this one is off the boot path.
     */
    async probe(timeoutMs = 5000) {
      try {
        await client.send(new HeadBucketCommand({ Bucket: cfg.bucket }), {
          abortSignal: AbortSignal.timeout(timeoutMs),
        });
        return true;
      } catch (cause) {
        // "Not answering yet" is a state; a signed 403 or a malformed response keeps its cause.
        if (!noteSwallowedUnreachable("analytics.replay-storage-probe", cause)) {
          noteSwallowed("analytics.replay-storage-probe", cause);
        }
        return false;
      }
    },
  };
}

/** The description of "no storage configured" — one shape for the route, the console and the boot message. */
export function unconfiguredReplayStorage(): ReplayStorageDescription {
  return { configured: false, endpoint: process.env.R2_ENDPOINT ?? null };
}

/** One description rule: configured means the adapter exists, even when it cannot name its endpoint (a test double). */
export function describeReplayStorage(storage: ReplayBlobStorage | null): ReplayStorageDescription {
  if (!storage) return unconfiguredReplayStorage();
  return storage.describe?.() ?? { configured: true, endpoint: process.env.R2_ENDPOINT ?? null };
}
