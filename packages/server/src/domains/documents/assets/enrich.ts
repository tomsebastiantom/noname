import type { AssetDTO, AssetReadGrant, AssetVariant } from "../../../kernel/documents/ports";
import { ValidationError } from "../../../kernel/errors/domain-error";
import { signedUrlTtlSeconds } from "../../../platform/s3-presign";
import type { AssetBinaryStorage } from "./binary";

export function validateAssetMime(mimeType: string): void {
  if (!/^(image|video|application)\//.test(mimeType)) {
    throw new ValidationError("mimeType", `unsupported asset mime type '${mimeType}'`);
  }
}

/** One object a stored asset row addresses: the digest-addressed key plus the presentation metadata. */
export interface StoredVariantEntry {
  key: string;
  width: number | null;
  height: number | null;
  format?: string;
}

/**
 * The keys a stored row points at.
 *
 * Rows written after `EXT-02` carry `variants[name].key`. Rows written before it carry a URL and a top-level
 * `storageKey`; the legacy key convention was `<storageKey>__<variant>` (original = `storageKey` exactly), so
 * those objects stay readable **without** rewriting the row — no destructive migration, and the pre-change
 * shape remains a supported read path.
 */
export function storedVariantEntries(
  data: Record<string, unknown>,
): Record<string, StoredVariantEntry> {
  const storageKey = typeof data.storageKey === "string" ? data.storageKey.trim() : "";
  const rawVariants = data.variants;
  const source =
    typeof rawVariants === "object" && rawVariants !== null && !Array.isArray(rawVariants)
      ? (rawVariants as Record<string, unknown>)
      : {};

  const out: Record<string, StoredVariantEntry> = {};
  for (const [name, value] of Object.entries(source)) {
    if (typeof value !== "object" || value === null) continue;
    const entry = value as Record<string, unknown>;
    const explicitKey = typeof entry.key === "string" ? entry.key.trim() : "";
    const key = explicitKey || legacyKeyFor(storageKey, name);
    if (!key) continue;
    out[name] = {
      key,
      width: typeof entry.width === "number" ? entry.width : null,
      height: typeof entry.height === "number" ? entry.height : null,
      ...(typeof entry.format === "string" ? { format: entry.format } : {}),
    };
  }

  if (Object.keys(out).length === 0 && storageKey) {
    const original = data.original as { width?: unknown; height?: unknown } | undefined;
    out.original = {
      key: storageKey,
      width: typeof original?.width === "number" ? original.width : null,
      height: typeof original?.height === "number" ? original.height : null,
    };
  }

  return out;
}

function legacyKeyFor(storageKey: string, variant: string): string {
  if (!storageKey) return "";
  return variant === "original" ? storageKey : `${storageKey}__${variant}`;
}

export interface AssetUrlProjection {
  /**
   * Present only when the caller already passed a permission check. Absent means "public reads only": a
   * draft asset projects to no URL at all rather than to an unauthorised one.
   */
  grant?: AssetReadGrant;
  /** Defaults to the short configured TTL; the tests pass a value to prove expiry. */
  ttlSeconds?: number;
}

/**
 * Turn a stored asset row into the wire shape: `url` is minted here and nowhere else.
 *
 * - `published` rows read from the public delivery bucket (unsigned, CDN-cacheable).
 * - every other row needs a grant and gets a short-TTL presigned URL.
 * - without a grant, a draft row carries **no** URL: the response cannot become a capability by accident.
 *
 * Storage keys are stripped from the result, so the wire never exposes an addressable object key.
 */
export function projectAssetUrls(
  dto: AssetDTO,
  binary: AssetBinaryStorage,
  projection: AssetUrlProjection = {},
): AssetDTO {
  const entries = storedVariantEntries(dto.data);
  const ttlSeconds = projection.ttlSeconds ?? signedUrlTtlSeconds();
  const published = dto.status === "published";

  const urlFor = (key: string): string | null => {
    if (published) return binary.deliveryUrl(key);
    if (projection.grant) return binary.signedUrl(key, projection.grant, ttlSeconds);
    return null;
  };

  const variants: Record<string, AssetVariant> = {};
  for (const [name, entry] of Object.entries(entries)) {
    const url = urlFor(entry.key);
    if (!url) continue;
    variants[name] = {
      url,
      width: entry.width,
      height: entry.height,
      ...(entry.format ? { format: entry.format } : {}),
    };
  }

  // Never echo the stored internals: `storageKey` is an object address and the pre-change `original.url` is
  // the public URL this task removes from existence.
  const {
    storageKey: _storageKey,
    original: _original,
    variants: _variants,
    _resolved: _r,
    ...rest
  } = dto.data;

  return {
    ...dto,
    data: {
      ...rest,
      variants,
      ...(variants.original ? { original: variants.original } : {}),
    },
  };
}
