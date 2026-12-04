import {
  GetObjectCommand,
  type GetObjectCommandOutput,
  PutObjectCommand,
  type S3Client,
} from "@aws-sdk/client-s3";
import { assetPublicBaseUrl } from "@noname/documents";
import { ServiceUnavailableError } from "../../../kernel/errors/domain-error";
import { createS3Client, type R2Config, r2ConfigFromEnv } from "../../../kernel/runtime/r2";
import { presignS3Get, signedUrlTtlSeconds } from "../../../platform/s3-presign";
import { noteSwallowed } from "../../../platform/swallowed";
import { requireAssetReadGrant } from "./access";
import {
  type AssetBinaryStorage,
  type AssetPutInput,
  assetObjectKey,
  type StoredAssetObject,
  sha256,
} from "./binary";

/**
 * Asset storage over an S3-compatible bucket (`EXT-02`).
 *
 * **Two buckets, not two prefixes.** s3rver happily hosts several buckets (the dev deployment's `s3-init`
 * job creates `noname-assets`), so the separation is real rather than conventional: an anonymous reader
 * against the public bucket can reach published bytes and *nothing else*. A prefix split inside one bucket
 * would make the access decision a bucket policy on a key prefix, which is exactly the kind of rule that
 * drifts from the code; two buckets make "is this object publicly readable" a property of the bucket name.
 *
 * - private:  `${bucket}`        — every upload lands here. Reads are presigned, short-TTL, granted.
 * - public:   `${bucket}-public` — a copy is written here only when the asset row is published.
 *
 * The public bucket's URL base is `ASSET_PUBLIC_BASE_URL` (the CDN/custom domain in front of it); the bucket
 * itself has no public *write* path from the app — `promote` is the only producer.
 */
export const PUBLIC_BUCKET_SUFFIX = "-public";

export function publicBucketName(privateBucket: string): string {
  return `${privateBucket}${PUBLIC_BUCKET_SUFFIX}`;
}

/** The immutable cache policy a content-addressed public object deserves: the key cannot change. */
const PUBLIC_CACHE_CONTROL = "public, max-age=31536000, immutable";
/** Presigned reads are per-viewer capabilities; a shared cache must never keep one. */
const PRIVATE_CACHE_CONTROL = "private, max-age=300";

export interface R2AssetStorageOptions {
  /** Injected in tests; the composition root leaves it out. */
  client?: S3Client;
  publicBucket?: string;
}

export function createR2AssetStorage(
  config?: R2Config,
  options: R2AssetStorageOptions = {},
): AssetBinaryStorage {
  const cfg = config ?? r2ConfigFromEnv();
  if (!cfg)
    throw new ServiceUnavailableError(
      "R2 asset storage requires R2_BUCKET, R2_ENDPOINT, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY",
    );

  const privateBucket = cfg.bucket;
  const publicBucket = options.publicBucket ?? publicBucketName(privateBucket);
  const client = options.client ?? createS3Client(cfg);

  async function putObject(input: AssetPutInput): Promise<StoredAssetObject> {
    const digest = sha256(input.bytes);
    const key = assetObjectKey(input.orgId, digest, input.variant);
    await client.send(
      new PutObjectCommand({
        Bucket: privateBucket,
        Key: key,
        Body: input.bytes,
        ContentType: input.contentType,
        CacheControl: PRIVATE_CACHE_CONTROL,
        Metadata: { digest },
      }),
    );
    // The write answers with an address, never a URL: a caller cannot turn a write into a fetchable link.
    return { key, digest };
  }

  async function promote(keys: string[]): Promise<void> {
    const unique = [...new Set(keys.filter((key) => key.trim() !== ""))];
    for (const key of unique) {
      let source: GetObjectCommandOutput;
      try {
        source = await client.send(new GetObjectCommand({ Bucket: privateBucket, Key: key }));
      } catch (cause) {
        // A published row whose bytes are missing is a data problem, not a publish failure: the row still
        // describes the asset. Recorded rather than swallowed silently so it can be found and repaired.
        noteSwallowed("documents.asset-promote-missing-object", cause);
        continue;
      }
      const bytes = await bodyToBuffer(source.Body);
      if (!bytes) {
        noteSwallowed("documents.asset-promote-empty-body", { key });
        continue;
      }
      const contentType = source.ContentType ?? "application/octet-stream";
      await client.send(
        new PutObjectCommand({
          Bucket: publicBucket,
          Key: key,
          Body: bytes,
          ContentType: contentType,
          CacheControl: PUBLIC_CACHE_CONTROL,
        }),
      );
    }
  }

  return {
    put: putObject,
    signedUrl(key, grant, ttlSeconds) {
      // A grant that did not come from an authorisation check cannot mint a capability URL.
      requireAssetReadGrant(grant);
      const presigned = presignS3Get({
        config: cfg,
        bucket: privateBucket,
        key,
        ttlSeconds: ttlSeconds ?? signedUrlTtlSeconds(),
      });
      return presigned.url;
    },
    deliveryUrl(key) {
      return `${assetPublicBaseUrl().replace(/\/$/, "")}/${key}`;
    },
    promote(keys) {
      return promote(keys);
    },
  };
}

async function bodyToBuffer(body: unknown): Promise<Buffer | null> {
  const transform = (body as { transformToByteArray?: () => Promise<Uint8Array> } | undefined)
    ?.transformToByteArray;
  if (typeof transform !== "function") return null;
  const bytes = await transform.call(body);
  return Buffer.from(bytes);
}
