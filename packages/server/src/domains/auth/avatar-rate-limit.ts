import { hashClientAddress } from "../../platform/client-address";
import { noteSwallowed } from "../../platform/swallowed";

/**
 * Per-person admission for avatar uploads (RFC-AVATAR-STORAGE-AND-DELIVERY §7 "abuse / storage DoS").
 *
 * A fixed-window counter, structurally the notifications/forms counter, so the composition can pass the one Redis
 * implementation without auth importing Redis. The bucket is keyed by org **and** user: one person re-uploading cannot
 * exhaust another person's allowance, and a shared per-tenant bucket would let any staff member block their colleagues.
 *
 * It **fails open**, exactly like the forms limiter: a counter outage must not become an upload outage, and the upload
 * path already has the cheap controls (staff-only, 5 MB, one decode) that bound a single request.
 */
export interface AvatarRateCounter {
  increment(key: string, ttlMs: number): Promise<number>;
}

/** 20 uploads (each ≤5 MB) in ten minutes is well above a person's needs and well below a storage-abuse budget. */
export const AVATAR_UPLOADS_PER_WINDOW = 20;
export const AVATAR_UPLOAD_WINDOW_MS = 10 * 60 * 1000;

export type AvatarUploadRateLimit = (orgId: string, userId: string) => Promise<boolean>;

export function createAvatarUploadRateLimit(
  counter: AvatarRateCounter | undefined,
  now: () => number = () => Date.now(),
): AvatarUploadRateLimit | undefined {
  if (!counter) return undefined;

  return async (orgId, userId) => {
    try {
      const windowIndex = Math.floor(now() / AVATAR_UPLOAD_WINDOW_MS);
      const count = await counter.increment(
        `auth:avatar-upload:${orgId}:${userId}:${windowIndex}`,
        AVATAR_UPLOAD_WINDOW_MS * 2,
      );
      return count <= AVATAR_UPLOADS_PER_WINDOW;
    } catch (cause) {
      noteSwallowed("auth.avatar-upload-rate-limit", cause);
      return true;
    }
  };
}

/**
 * Per-client-address admission for **anonymous** avatar reads (H1, RFC-AVATAR §7 "enumeration / abuse").
 *
 * The upload limiter is keyed by person; a public-tenant read has no person to key on, so the address the edge forwards
 * is the only stable subject. The bucket is deliberately generous: a real page renders a handful of small avatars and a
 * shared CDN/cache can serve most of them, while an enumerating client issuing thousands of distinct `?v=`/user probes
 * is the shape this exists to bound.
 *
 * It **fails open**, like the upload limiter and the forms counter: a Redis outage must not make public avatars
 * unreadable. The edge overwrites `x-client-address` with the address it observed (a client-supplied value is not
 * copied), so a direct-to-origin caller can only spoof their own bucket.
 */
export interface AvatarReadAdmission {
  allowed: boolean;
  /** Seconds until the current fixed window ends; 0 when allowed. */
  retryAfterSeconds: number;
}

export type AvatarAnonymousReadRateLimit = (
  orgId: string,
  clientAddress: string,
) => Promise<AvatarReadAdmission>;

/** 120 anonymous reads per client address per tenant per minute. A page renders a few; enumeration needs orders more. */
export const AVATAR_ANON_READS_PER_WINDOW = 120;
export const AVATAR_ANON_READ_WINDOW_MS = 60 * 1000;

export function createAvatarAnonymousReadRateLimit(
  counter: AvatarRateCounter | undefined,
  now: () => number = () => Date.now(),
): AvatarAnonymousReadRateLimit | undefined {
  if (!counter) return undefined;

  return async (orgId, clientAddress) => {
    try {
      const nowMs = now();
      const windowIndex = Math.floor(nowMs / AVATAR_ANON_READ_WINDOW_MS);
      // The bucket is scoped by tenant and keyed by a per-tenant hash: one tenant's addresses cannot exhaust another's
      // allowance, and the raw client address is never written to Redis.
      const addressHash = hashClientAddress(clientAddress, orgId) ?? "unknown";
      const count = await counter.increment(
        `auth:avatar-read:${orgId}:${addressHash}:${windowIndex}`,
        AVATAR_ANON_READ_WINDOW_MS * 2,
      );
      if (count <= AVATAR_ANON_READS_PER_WINDOW) {
        return { allowed: true, retryAfterSeconds: 0 };
      }
      const windowEndsAt = (windowIndex + 1) * AVATAR_ANON_READ_WINDOW_MS;
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((windowEndsAt - nowMs) / 1000)),
      };
    } catch (cause) {
      noteSwallowed("auth.avatar-read-rate-limit", cause);
      return { allowed: true, retryAfterSeconds: 0 };
    }
  };
}

/**
 * The client address the edge forwarded, or `null` when the request carries none.
 *
 * `x-client-address` is the edge's own observation (it overwrites any client-supplied value and maps
 * `cf-connecting-ip`/`x-real-ip` into it); `cf-connecting-ip` is read directly for a deployment whose origin sits
 * behind Cloudflare without the edge. The `x-forwarded-for` first hop is the last fallback. A missing address is not an
 * error: the read simply has no bucket to charge and proceeds, which keeps the limiter from becoming an availability
 * dependency.
 */
export function clientAddressFromHeaders(headers: {
  get(name: string): string | null | undefined;
}): string | null {
  const edgeAddress = headers.get("x-client-address")?.trim();
  if (edgeAddress) return edgeAddress;
  const cloudflareAddress = headers.get("cf-connecting-ip")?.trim();
  if (cloudflareAddress) return cloudflareAddress;
  const forwarded = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || null;
}
