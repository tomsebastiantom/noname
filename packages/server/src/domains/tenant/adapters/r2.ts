import { PutObjectCommand } from "@aws-sdk/client-s3";
import { ServiceUnavailableError } from "../../../kernel/errors/domain-error";
import { createS3Client, type R2Config, r2ConfigFromEnv } from "../../../kernel/runtime/r2";
import { presignS3Get, signedUrlTtlSeconds } from "../../../platform/s3-presign";

/**
 * Extension packs (EXT-02, §M).
 *
 * A pack is bytes plus a key. There is no public URL: the key is what gets persisted, and a short-lived presigned GET is minted **after** the caller has established that
 * the requesting tenant may have this pack. The client's pinned-key signature check is the layer that survives URL leakage, so this is defence in depth, not secrecy.
 */
export interface CatalogBundleStorage {
  /** Writes the bundle and returns its key. Nothing public is produced here — that is the point. */
  put(key: string, bytes: Buffer, contentType: string): Promise<string>;
  /** A short-lived presigned GET for one key, minted only by a caller that has already checked entitlement. */
  signedUrl(key: string, ttlSeconds?: number): Promise<string>;
}

export function createCatalogBundleStorage(config?: R2Config): CatalogBundleStorage {
  const cfg = config ?? r2ConfigFromEnv();
  if (!cfg) {
    throw new ServiceUnavailableError(
      "Catalog bundle storage requires R2 config. Set R2_BUCKET, R2_ENDPOINT, " +
        "R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY.",
    );
  }

  const client = createS3Client(cfg);

  return {
    async put(key, bytes, contentType) {
      await client.send(
        new PutObjectCommand({
          Bucket: cfg.bucket,
          Key: key,
          Body: bytes,
          ContentType: contentType,
        }),
      );
      // The key, not a URL: persisting a fetchable address for a private object is the defect this replaced.
      return key;
    },

    async signedUrl(key, ttlSeconds) {
      return presignS3Get({
        config: cfg,
        bucket: cfg.bucket,
        key,
        ttlSeconds: ttlSeconds ?? signedUrlTtlSeconds(process.env.PACK_URL_TTL_SECONDS),
      }).url;
    },
  };
}
