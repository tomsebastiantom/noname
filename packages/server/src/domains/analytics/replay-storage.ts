import { gunzipSync } from "node:zlib";
import { GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { createS3Client, type R2Config, r2ConfigFromEnv } from "../../kernel/runtime/r2";
import { noteSwallowed } from "../../platform/swallowed";
import { isGzipBuffer, replayChunkExtension, replayStorageKeyPrefix } from "./replay-ingest";

export interface ReplayBlobStorage {
  putChunk(
    orgId: string,
    sessionId: string,
    chunkId: string,
    body: Buffer,
    gzip: boolean,
  ): Promise<string>;
  getChunk(storageKey: string): Promise<string | null>;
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
  };
}
