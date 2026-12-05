import {
  CopyObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  type S3Client,
} from "@aws-sdk/client-s3";
import { ServiceUnavailableError } from "../../../kernel/errors/domain-error";
import { createS3Client, type R2Config, r2ConfigFromEnv } from "../../../kernel/runtime/r2";
import { presignS3Get, presignS3Put } from "../../../platform/s3-presign";
import type { FormUploadStorage, ObjectHead } from "../uploads";

/**
 * The upload port over an S3-compatible bucket (Cloudflare R2 in production, s3rver locally).
 *
 * Everything writes and reads the **private** bucket: a form upload is never promoted to the public delivery bucket
 * (that is the documents asset publication step, and an uploaded file is a respondent's data, not a site asset).
 * Downloads are presigned GETs minted only after the forms domain proved the caller is an operator of that org.
 */
export function createR2FormUploadStorage(
  config?: R2Config | null,
  options: { client?: S3Client } = {},
): FormUploadStorage {
  const cfg = config ?? r2ConfigFromEnv();
  if (!cfg) {
    throw new ServiceUnavailableError(
      "form uploads require object storage: set R2_BUCKET, R2_ENDPOINT, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY " +
        "(s3rver locally via `podman compose up`)",
    );
  }
  const bucket = cfg.bucket;
  const client = options.client ?? createS3Client(cfg);

  return {
    presignPut(input) {
      const presigned = presignS3Put({
        config: cfg,
        bucket,
        key: input.key,
        contentType: input.contentType,
        contentLength: input.contentLength,
        declaredSha256: input.declaredSha256,
        ttlSeconds: input.ttlSeconds,
        ...(input.now === undefined ? {} : { now: input.now }),
      });
      return {
        url: presigned.url,
        expiresAt: presigned.expiresAt,
        ttlSeconds: presigned.ttlSeconds,
      };
    },

    async head(key): Promise<ObjectHead | null> {
      try {
        const result = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
        return {
          bytes: result.ContentLength ?? null,
          contentType: result.ContentType ?? null,
          declaredSha256: result.Metadata?.sha256 ?? null,
        };
      } catch (cause) {
        // A missing object is `null`, not an error: finalize answers "the file did not finish uploading". A real
        // infrastructure failure propagates so it is not reported to the visitor as their mistake.
        if (isNotFound(cause)) return null;
        throw cause;
      }
    },

    async readPrefix(key, bytes) {
      try {
        const result = await client.send(
          new GetObjectCommand({
            Bucket: bucket,
            Key: key,
            Range: `bytes=0-${Math.max(0, bytes - 1)}`,
          }),
        );
        const transform = (
          result.Body as { transformToByteArray?: () => Promise<Uint8Array> } | undefined
        )?.transformToByteArray;
        if (typeof transform !== "function") return null;
        return Buffer.from(await transform.call(result.Body));
      } catch (cause) {
        if (isNotFound(cause)) return null;
        throw cause;
      }
    },

    signedGet(key, ttlSeconds) {
      return presignS3Get({
        config: cfg,
        bucket,
        key,
        ttlSeconds: ttlSeconds ?? 300,
      }).url;
    },

    async copy(sourceKey, destinationKey) {
      // A server-side copy, not a download/upload: the bytes never pass through the API. The destination key is the
      // immutable one the submission references, so a later PUT to the staging key cannot change what a reader sees.
      await client.send(
        new CopyObjectCommand({
          Bucket: bucket,
          Key: destinationKey,
          CopySource: `${bucket}/${sourceKey}`,
          MetadataDirective: "COPY",
        }),
      );
    },

    async delete(key) {
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
    },
  };
}

function isNotFound(cause: unknown): boolean {
  const name = (cause as { name?: string } | null)?.name;
  const status = (cause as { $metadata?: { httpStatusCode?: number } } | null)?.$metadata
    ?.httpStatusCode;
  return name === "NotFound" || name === "NoSuchKey" || status === 404;
}

/** The port refuses every operation when no bucket is configured (unit tests, deployments without R2). */
export function unconfiguredFormUploadStorage(): FormUploadStorage {
  const refuse = (operation: string): never => {
    throw new ServiceUnavailableError(
      `form upload storage is not configured in this composition ('${operation}' refused)`,
    );
  };
  return {
    presignPut: () => refuse("presignPut"),
    copy: async () => refuse("copy"),
    head: async () => refuse("head"),
    readPrefix: async () => refuse("readPrefix"),
    signedGet: () => refuse("signedGet"),
    delete: async () => refuse("delete"),
  };
}
