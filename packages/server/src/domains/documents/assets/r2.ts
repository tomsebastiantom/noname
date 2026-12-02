import { PutObjectCommand } from "@aws-sdk/client-s3";
import { ServiceUnavailableError } from "../../../kernel/errors/domain-error";
import { createS3Client, type R2Config, r2ConfigFromEnv } from "../../../platform/r2";
import type { AssetBinaryStorage } from "./binary";

// One R2/S3 configuration owner lives in `shared/r2.ts`; this module keeps only the asset-specific
// storage behaviour and reuses the shared client policy.

export function createR2AssetStorage(config?: R2Config): AssetBinaryStorage {
  const cfg = config ?? r2ConfigFromEnv();
  if (!cfg)
    throw new ServiceUnavailableError(
      "R2 asset storage requires R2_BUCKET, R2_ENDPOINT, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY",
    );
  const store = cfg;

  const client = createS3Client(cfg);

  const publicBase = store.publicUrl || `${store.endpoint.replace(/\/$/, "")}/${store.bucket}`;

  async function putObject(key: string, bytes: Buffer, contentType: string): Promise<string> {
    await client.send(
      new PutObjectCommand({
        Bucket: store.bucket,
        Key: key,
        Body: bytes,
        ContentType: contentType,
      }),
    );
    return `${publicBase.replace(/\/$/, "")}/${key}`;
  }

  return {
    put(storageKey, bytes, mimeType) {
      return putObject(storageKey, bytes, mimeType);
    },
    putVariant(storageKey, bytes, mimeType) {
      return putObject(storageKey, bytes, mimeType);
    },
  };
}
