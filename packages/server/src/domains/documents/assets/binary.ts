import { createHash } from "node:crypto";
import type { AssetReadGrant, AssetVariantInput } from "../../../kernel/documents/ports";
import { ServiceUnavailableError, ValidationError } from "../../../kernel/errors/domain-error";
import { type R2Config, r2ConfigFromEnv } from "../../../kernel/runtime/r2";
import { signedUrlTtlSeconds } from "../../../platform/s3-presign";
import { noteSwallowed } from "../../../platform/swallowed";
import { createR2AssetStorage } from "./r2";

/**
 * The documents domain's binary port (`EXT-02`).
 *
 * Two things changed here and both are security properties:
 *
 * 1. **There is no URL on the write side.** `put` answers with a content-addressed key, never a URL, so a
 *    write can no longer hand a caller a fetchable address. The old adapter returned
 *    a signed URL minted on read (the write path returns a key and no URL at all), which is how a draft asset ended up world-readable in `data.variants`.
 * 2. **Reads are explicit about which kind they are.** `signedUrl` is the only way to address a *private*
 *    object and it demands an `AssetReadGrant`; `deliveryUrl` addresses the *public delivery* bucket and is
 *    only valid for an object that was promoted there (i.e. an asset row that is `published`). There is no
 *    constructor that turns an arbitrary key into an unsigned URL for private bytes.
 */
export const ASSET_KEY_PREFIX = "assets/v1";

/** A written object. The key is its content address, so writing the same bytes twice is the same key. */
export interface StoredAssetObject {
  key: string;
  digest: string;
}

export interface AssetPutInput {
  orgId: string;
  /** `original`, `thumbnail`, `small_webp`, … — part of the key and the only caller-supplied segment. */
  variant: string;
  bytes: Buffer;
  contentType: string;
}

export interface AssetBinaryStorage {
  put(input: AssetPutInput): Promise<StoredAssetObject>;
  /** Presigned, short-TTL GET of a **private** object. Throws unless `grant` was minted by `grantAssetRead`. */
  signedUrl(key: string, grant: AssetReadGrant, ttlSeconds?: number): string;
  /** Stable unsigned URL of a **published** object in the public delivery bucket. */
  deliveryUrl(key: string): string;
  /** Copy private objects into the public delivery bucket — the publication step. Idempotent. */
  promote(keys: string[]): Promise<void>;
}

// staging/prod point at Cloudflare R2. The domain only depends on the AssetBinaryStorage port — there is
// no on-disk fallback anymore.
export function createAssetStorage(config?: R2Config | null): AssetBinaryStorage {
  const cfg = config ?? r2ConfigFromEnv();
  if (!cfg) {
    throw new ServiceUnavailableError(
      "Asset storage requires R2/S3 config. For local dev run s3rver " +
        "(podman compose up) and set R2_BUCKET, R2_ENDPOINT, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY. " +
        "For prod use Cloudflare R2 values.",
    );
  }
  return createR2AssetStorage(cfg);
}

/**
 * `assets/v1/<orgId>/<sha256>/<variant>` — the digest is the address, so a re-upload of the same bytes
 * cannot change an object a page already references, and different bytes cannot collide onto a live key.
 * The org segment keeps tenants in disjoint namespaces; neither segment may carry path separators.
 */
export function assetObjectKey(orgId: string, digest: string, variant: string): string {
  if (!/^[A-Za-z0-9_-]+$/.test(orgId)) {
    throw new ValidationError("orgId", "asset keys require an identifier-shaped organisation id");
  }
  if (!/^[a-z0-9_]+$/.test(variant)) {
    throw new ValidationError("variant", "asset variants are lowercase snake_case");
  }
  if (!/^[0-9a-f]{64}$/.test(digest)) {
    throw new ValidationError("digest", "asset keys require a lowercase hex sha256 digest");
  }
  return `${ASSET_KEY_PREFIX}/${orgId}/${digest}/${variant}`;
}

/**
 * Optional sharp-based image variant generation. Sharp is loaded lazily so the domain builds and runs
 * without it; when installed, real responsive variants (thumbnail/small/medium/large) are produced. Every
 * variant — the original included — is written through the same content-addressed `put`.
 */
const IMAGE_SIZES = [
  { name: "thumbnail", width: 150 },
  { name: "small", width: 480 },
  { name: "medium", width: 960 },
  { name: "large", width: 1920 },
] as const;

export interface ProcessedImage {
  variants: Record<string, AssetVariantInput>;
  width: number | null;
  height: number | null;
}

export async function processImage(
  storage: AssetBinaryStorage,
  input: {
    orgId: string;
    bytes: Buffer;
    mimeType: string;
    focalPoint?: { x: number; y: number } | null;
  },
): Promise<ProcessedImage> {
  const { orgId, bytes, mimeType, focalPoint } = input;
  const original = await storage.put({ orgId, variant: "original", bytes, contentType: mimeType });
  const variants: Record<string, AssetVariantInput> = {
    original: { key: original.key, width: null, height: null },
  };

  const sharpMod = await loadSharp();
  if (!sharpMod) {
    for (const s of IMAGE_SIZES) {
      variants[s.name] = { key: original.key, width: null, height: null };
    }
    return { variants, width: null, height: null };
  }

  try {
    const image = sharpMod.default(bytes);
    const meta = await image.metadata();
    const width = meta.width ?? null;
    const height = meta.height ?? null;

    const sharpModRef = sharpMod;

    for (const s of IMAGE_SIZES) {
      const resized = await resizeWithSharp(sharpModRef, bytes, s.width, focalPoint);
      const stored = await storage.put({
        orgId,
        variant: s.name,
        bytes: resized,
        contentType: mimeType,
      });
      variants[s.name] = { key: stored.key, width: s.width, height: null };
    }

    const srcMime = mimeType || "image/png";
    if (srcMime !== "image/svg+xml" && srcMime !== "image/gif") {
      for (const s of IMAGE_SIZES) {
        const buf = await resizeWithSharp(sharpModRef, bytes, s.width, focalPoint);

        const webpBuf = await sharpModRef.default(buf).webp().toBuffer();
        const webp = await storage.put({
          orgId,
          variant: `${s.name}_webp`,
          bytes: webpBuf,
          contentType: "image/webp",
        });
        variants[`${s.name}_webp`] = {
          key: webp.key,
          width: s.width,
          height: null,
          format: "webp",
        };

        const avifBuf = await sharpModRef.default(buf).avif().toBuffer();
        const avif = await storage.put({
          orgId,
          variant: `${s.name}_avif`,
          bytes: avifBuf,
          contentType: "image/avif",
        });
        variants[`${s.name}_avif`] = {
          key: avif.key,
          width: s.width,
          height: null,
          format: "avif",
        };
      }
    }

    return { variants, width, height };
  } catch (cause) {
    noteSwallowed("documents.asset-dimensions", cause);
    for (const s of IMAGE_SIZES) {
      variants[s.name] = { key: original.key, width: null, height: null };
    }
    return { variants, width: null, height: null };
  }
}

async function resizeWithSharp(
  sharpMod: { default: (input: Buffer) => any },
  bytes: Buffer,
  width: number,
  focalPoint?: { x: number; y: number } | null,
): Promise<Buffer> {
  const pipeline = sharpMod.default(bytes).resize({ width });
  if (focalPoint) {
    pipeline.resize({ width, fit: "cover", position: "entropy" });
  }
  return pipeline.toBuffer();
}

async function loadSharp(): Promise<{ default: (input: Buffer) => any } | null> {
  try {
    const mod = await import("sharp");
    return mod as unknown as { default: (input: Buffer) => any };
  } catch (cause) {
    noteSwallowed("documents.binary", cause);
    return null;
  }
}

export function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Re-exported so the route layer signs with the one TTL policy owner. */
export { signedUrlTtlSeconds };

/**
 * A binary port that refuses every operation. Used by compositions that do not configure object storage (unit
 * tests, deployments without R2): assets still record metadata, but no URL can be minted — rather than a
 * placeholder URL that looks like a link and is not one.
 */
export function unconfiguredAssetBinary(): AssetBinaryStorage {
  const refuse = (operation: string): never => {
    throw new ServiceUnavailableError(
      `asset binary storage is not configured in this composition ('${operation}' refused)`,
    );
  };
  return {
    put: async () => refuse("put"),
    signedUrl: () => refuse("signedUrl"),
    deliveryUrl: () => refuse("deliveryUrl"),
    promote: async () => refuse("promote"),
  };
}
