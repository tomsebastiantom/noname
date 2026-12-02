import { S3Client } from "@aws-sdk/client-s3";
import { noteSwallowed } from "./swallowed";

/**
 * One owner for the S3-compatible bucket configuration (Cloudflare R2 in production, s3rver in
 * local dev). The composition root reads it once and injects it; adapters never read these env vars
 * themselves. Auto-detects localhost endpoints and switches to path-style addressing, which s3rver
 * expects and R2 does not.
 */
export interface R2Config {
  bucket: string;
  endpoint: string;
  accessKeyId: string;
  secretAccessKey: string;
  publicUrl?: string;
  region?: string;
}

export function r2ConfigFromEnv(): R2Config | null {
  const bucket = process.env.R2_BUCKET;
  if (!bucket) return null;

  const endpoint =
    process.env.R2_ENDPOINT ||
    (process.env.R2_ACCOUNT_ID
      ? `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`
      : null);
  if (!endpoint) return null;

  const accessKeyId = process.env.R2_ACCESS_KEY_ID;
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY;
  if (!accessKeyId || !secretAccessKey) return null;

  return {
    bucket,
    endpoint,
    accessKeyId,
    secretAccessKey,
    publicUrl: process.env.R2_PUBLIC_URL,
    region: process.env.R2_REGION,
  };
}

/**
 * S3 client for an R2/S3-compatible bucket.
 *
 * Path-style addressing is the default for anything that is not Cloudflare R2. The older rule —
 * "path style only when the endpoint says localhost" — broke the moment the stack moved into
 * Kubernetes: the endpoint became `http://s3:9000` (a Service name), the regex missed, the SDK
 * switched to virtual-hosted style (`noname-assets.s3`) and every asset upload failed with
 * `getaddrinfo ENOTFOUND`. Inverting the rule is robust: s3rver, MinIO and AWS S3 all accept path
 * style, while Cloudflare R2 is the one endpoint that wants virtual-hosted style.
 * `R2_FORCE_PATH_STYLE=true|false` overrides both directions.
 */
export function createS3Client(cfg: R2Config): S3Client {
  const explicitlySet = process.env.R2_FORCE_PATH_STYLE?.trim().toLowerCase();
  const isCloudflareR2 = /\.r2\.cloudflarestorage\.com$/i.test(
    (() => {
      try {
        return new URL(cfg.endpoint).hostname;
      } catch (cause) {
        noteSwallowed("platform.r2-key", cause);
        return "";
      }
    })(),
  );
  const forcePathStyle =
    explicitlySet === "true" ? true : explicitlySet === "false" ? false : !isCloudflareR2;
  const isLocal = /localhost|127\.0\.0\.1/.test(cfg.endpoint);
  const region = cfg.region ?? (isLocal ? "us-east-1" : "auto");

  return new S3Client({
    region,
    endpoint: cfg.endpoint,
    credentials: { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey },
    forcePathStyle,
  });
}
