import { PutObjectCommand } from "@aws-sdk/client-s3";
import { ServiceUnavailableError } from "../../../kernel/errors/domain-error";
import { createS3Client, type R2Config, r2ConfigFromEnv } from "../../../platform/r2";

export interface CatalogBundleStorage {
  put(key: string, bytes: Buffer, contentType: string): Promise<string>;
  publicUrl(key: string): string;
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

  const publicBase = cfg.publicUrl || `${cfg.endpoint.replace(/\/$/, "")}/${cfg.bucket}`;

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
      return `${publicBase.replace(/\/$/, "")}/${key}`;
    },
    publicUrl(key) {
      return `${publicBase.replace(/\/$/, "")}/${key}`;
    },
  };
}
