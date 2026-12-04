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
 * The addressing a request for one object must use. Both the SDK client and the presigner read this
 * one rule: a presigned URL signed for a different host/path than the client requests would be a
 * signature mismatch, and two copies of the rule is how that drifts.
 */
export interface S3Addressing {
  /** True when the bucket is part of the path (`/bucket/key`), false for virtual-hosted (`bucket.host/key`). */
  pathStyle: boolean;
  region: string;
  /** The `Host` header the request carries (already includes a non-default port). */
  host: string;
  /** The path prefix the key is appended to: `/bucket/` (path style) or `/` (virtual-hosted). */
  basePath: string;
}

/**
 * Path-style addressing is the default for anything that is not Cloudflare R2. The older rule —
 * "path style only when the endpoint says localhost" — broke the moment the stack moved into
 * Kubernetes: the endpoint became `http://s3:9000` (a Service name), the regex missed, the SDK
 * switched to virtual-hosted style (`noname-assets.s3`) and every asset upload failed with
 * `getaddrinfo ENOTFOUND`. Inverting the rule is robust: s3rver, MinIO and AWS S3 all accept path
 * style, while Cloudflare R2 is the one endpoint that wants virtual-hosted style.
 * `R2_FORCE_PATH_STYLE=true|false` overrides both directions.
 */
export function s3Addressing(cfg: R2Config): S3Addressing {
  const explicitlySet = process.env.R2_FORCE_PATH_STYLE?.trim().toLowerCase();
  const endpoint = new URL(cfg.endpoint);
  const isCloudflareR2 = /\.r2\.cloudflarestorage\.com$/i.test(endpoint.hostname);
  const pathStyle =
    explicitlySet === "true" ? true : explicitlySet === "false" ? false : !isCloudflareR2;
  const isLocal = /localhost|127\.0\.0\.1/.test(cfg.endpoint);
  const region = cfg.region ?? (isLocal ? "us-east-1" : "auto");

  return {
    pathStyle,
    region,
    host: pathStyle ? endpoint.host : `${cfg.bucket}.${endpoint.host}`,
    basePath: pathStyle ? `/${cfg.bucket}/` : "/",
  };
}

/** S3 client for an R2/S3-compatible bucket (addressing from `s3Addressing`). */
export function createS3Client(cfg: R2Config): S3Client {
  const addressing = s3Addressing(cfg);
  return new S3Client({
    region: addressing.region,
    endpoint: cfg.endpoint,
    credentials: { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey },
    forcePathStyle: addressing.pathStyle,
  });
}
