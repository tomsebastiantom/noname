import { gunzipSync } from "node:zlib";
import {
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  PutObjectCommand,
} from "@aws-sdk/client-s3";
import { createS3Client, type R2Config, r2ConfigFromEnv } from "../../kernel/runtime/r2";
import { noteSwallowed } from "../../platform/swallowed";
import { isGzipBuffer, replayChunkExtension, replayStorageKeyPrefix } from "./replay-ingest";
import type { ReplayStoredPolicy } from "./replay-retention";

/**
 * The one S3/R2 surface replay uses: chunks, their sizes, and the tenant's retention policy object.
 *
 * The policy lives here rather than in Postgres because nothing in the repo owns per-org replay configuration and a new column
 * would need a migration this lane does not own. The trade-off (a dev bucket with no PVC forgets the policy on restart) is
 * recorded in `docs/2026-12-05/REPLAY-RETENTION-BUDGET.md`; production R2 is durable.
 */
export interface ReplayBlobStorage {
  putChunk(
    orgId: string,
    sessionId: string,
    chunkId: string,
    body: Buffer,
    gzip: boolean,
  ): Promise<string>;
  getChunk(storageKey: string): Promise<string | null>;
  /** Cheap existence probe for the "missing blob" badge — no body is transferred. */
  headChunk(storageKey: string): Promise<boolean>;
  /** Stored bytes, for the retention cap on rows that predate size recording. */
  sizeOf(storageKey: string): Promise<number | null>;
  /** Delete blobs by key; returns how many were reported deleted. */
  deleteChunks(storageKeys: string[]): Promise<number>;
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
        if (!res.Body) return null;
        const raw = Buffer.from(await res.Body.transformToByteArray());
        if (storageKey.endsWith(".json.gz") || isGzipBuffer(raw)) {
          return gunzipSync(raw).toString("utf8");
        }
        return raw.toString("utf8");
      } catch (cause) {
        noteSwallowed("analytics.replay-storage", cause);
        return null;
      }
    },

    async headChunk(storageKey) {
      try {
        await client.send(new HeadObjectCommand({ Bucket: cfg.bucket, Key: storageKey }));
        return true;
      } catch (cause) {
        if (!isNotFound(cause)) noteSwallowed("analytics.replay-storage-head", cause);
        return false;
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
      let deleted = 0;
      for (let start = 0; start < storageKeys.length; start += DELETE_BATCH) {
        const batch = storageKeys.slice(start, start + DELETE_BATCH);
        const res = await client.send(
          new DeleteObjectsCommand({
            Bucket: cfg.bucket,
            Delete: { Objects: batch.map((Key) => ({ Key })) },
          }),
        );
        deleted += res.Deleted?.length ?? 0;
      }
      return deleted;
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

    async probe(timeoutMs = 1500) {
      try {
        await client.send(new HeadBucketCommand({ Bucket: cfg.bucket }), {
          abortSignal: AbortSignal.timeout(timeoutMs),
        });
        return true;
      } catch (cause) {
        noteSwallowed("analytics.replay-storage-probe", cause);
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
