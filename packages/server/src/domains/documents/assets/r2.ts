import { HeadBucketCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { ServiceUnavailableError } from "../../../shared/domain-error";
import type { AssetBinaryStorage } from "./binary";

// Cloudflare R2 is S3-compatible, so this adapter talks the S3 API. Point it
// at real R2 by setting R2_ACCOUNT_ID + the R2 creds. For LOCAL dev, point
// it at an s3rver container (same S3 API) — no code change, just env:
//
//   R2_ENDPOINT=http://localhost:9000   # s3rver, not R2
//   R2_BUCKET=noname-assets
//   R2_ACCESS_KEY_ID=dummy
//   R2_SECRET_ACCESS_KEY=dummy
//   R2_PUBLIC_URL=http://localhost:9000/noname-assets
//   R2_REGION=us-east-1
//
// The adapter auto-detects "localhost/127.0.0.1" endpoints and switches to
// path-style addressing (what s3rver expects) — exactly what R2's real endpoint
// does not need.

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
 * S3 client for the asset bucket.
 *
 * Path-style addressing: **the default for anything that is not Cloudflare R2.**
 *
 * The old rule was "path style only when the endpoint says localhost", which broke the moment the
 * stack moved into Kubernetes: the endpoint became `http://s3:9000` (a Service name), the regex
 * missed, and the SDK switched to virtual-hosted style — `noname-assets.s3` — which cannot resolve.
 * Every asset upload then failed with `getaddrinfo ENOTFOUND noname-assets.s3`, reported as a bare
 * 500 (observed on `Upload google.svg` during seeding).
 *
 * Inverting the rule is the robust direction: s3rver, MinIO and AWS S3 all accept path style, while
 * Cloudflare R2 is the one endpoint that wants virtual-hosted style. `R2_FORCE_PATH_STYLE` overrides
 * both if a deployment needs to be explicit.
 */
function createAssetS3Client(cfg: R2Config): S3Client {
  const isLocal = /localhost|127\.0\.0\.1/.test(cfg.endpoint);

  const explicitlySet = process.env.R2_FORCE_PATH_STYLE?.trim().toLowerCase();
  const isCloudflareR2 = /\.r2\.cloudflarestorage\.com$/i.test(
    (() => {
      try {
        return new URL(cfg.endpoint).hostname;
      } catch {
        return "";
      }
    })(),
  );
  const forcePathStyle =
    explicitlySet === "true" ? true : explicitlySet === "false" ? false : !isCloudflareR2;

  let region = cfg.region;
  if (region == null) {
    region = isLocal ? "us-east-1" : "auto";
  }

  return new S3Client({
    region,
    endpoint: cfg.endpoint,
    credentials: {
      accessKeyId: cfg.accessKeyId,
      secretAccessKey: cfg.secretAccessKey,
    },
    forcePathStyle,
  });
}

export type R2ProbeResult =
  | { status: "ok"; endpoint: string; bucket: string }
  | { status: "unconfigured" }
  | { status: "unreachable"; endpoint: string; bucket: string; error: string };

/**
 * One `HeadBucket` at boot.
 *
 * Object storage is the S3 API in every environment — there is no filesystem fallback — so an endpoint
 * that cannot be reached is a boot problem, not a per-request surprise. Without this probe, a stale
 * `R2_ENDPOINT` (a leftover compose port) surfaced hours later as the editor's websocket closing with
 * `4500 join failed`, and nothing in the logs said why.
 */
export async function probeR2(
  options: { config?: R2Config | null; client?: Pick<S3Client, "send">; timeoutMs?: number } = {},
): Promise<R2ProbeResult> {
  const cfg = options.config === undefined ? r2ConfigFromEnv() : options.config;
  if (!cfg) return { status: "unconfigured" };

  const client = options.client ?? createAssetS3Client(cfg);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 2000);

  try {
    await client.send(new HeadBucketCommand({ Bucket: cfg.bucket }), {
      abortSignal: controller.signal,
    });
    return { status: "ok", endpoint: cfg.endpoint, bucket: cfg.bucket };
  } catch (error) {
    return {
      status: "unreachable",
      endpoint: cfg.endpoint,
      bucket: cfg.bucket,
      error: error instanceof Error ? error.message : String(error),
    };
  } finally {
    clearTimeout(timer);
  }
}

export function createR2AssetStorage(config?: R2Config): AssetBinaryStorage {
  const cfg = config ?? r2ConfigFromEnv();
  if (!cfg)
    throw new ServiceUnavailableError(
      "R2 asset storage requires R2_BUCKET, R2_ENDPOINT, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY",
    );
  const store = cfg;

  const client = createAssetS3Client(cfg);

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
