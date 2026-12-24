import { createHash, randomBytes } from "node:crypto";
import { assertValidStoreSlug, InvalidStoreSlugError, normalizeStoreSlug } from "@noname/shared";
import type {
  TenantSettingsService,
  TenantSettingsStore,
  TenantSettingsView,
} from "../../../kernel/documents/ports";
import { ConflictError, ValidationError } from "../../../kernel/errors/domain-error";
import { eventBus } from "../../../kernel/runtime/event-bus";
import { TenantSettingsEvents } from "../events";
import { publishDocumentEvent } from "../publish-document-event";
import { defaultTenantSettings } from "./tenant-defaults";

/** Publishable key (`pk_test_*` / `pk_live_*`) — public by design. */
export function generatePublishableKey(): string {
  const env = process.env.NODE_ENV === "production" ? "live" : "test";
  return `pk_${env}_${randomBytes(24).toString("base64url")}`;
}

/** Fingerprint for logs (never log the key itself). */
export function publishableKeyFingerprint(key: string): string {
  return createHash("sha256").update(key).digest("hex").slice(0, 12);
}

/**
 * Tenant settings are read on nearly every storefront request — directly (site resolution,
 * publishable-key checks, locale/SEO defaults) and indirectly all over `documents`, `auth`,
 * `integrations` and `notifications`. Every one of those reads hit Postgres, and a miss did not
 * merely read: it *wrote* a default row, so a read path performed an insert per request.
 *
 * Cache shape and why:
 * - **TTL as well as invalidation.** `upsert` evicts in-process and publishes
 *   `tenant_settings.updated`, which other replicas subscribe to below. The TTL is the backstop for
 *   when that publish is lost — Redis fan-out is best-effort (see `redis-fanout.ts`), so relying on
 *   invalidation alone would let a rotated `publishableKey` stay cached on a replica that never saw
 *   the event. It is short because `publishableKey` authenticates public actors, where staleness is a
 *   correctness issue rather than a cosmetic one.
 * - **Process-wide, not per service instance.** The service factory is called in tests and once per
 *   process in production; a per-instance cache would multiply entries and subscriptions.
 * - **`get()` returns defaults without storing them.** Nothing looks up the row that a read used to
 *   create: `findOrgIdByStoreSlug` needs a real `slug`, and the defaults have `slug: null`, so the
 *   row it wrote was unreachable through that lookup and existed only to be read back.
 */
const CACHE_TTL_MS = 30_000;

type CacheEntry = { settings: TenantSettingsView; expiresAt: number };

const cache = new Map<string, CacheEntry>();

/**
 * Per-org fill fence, incremented by every invalidation.
 *
 * `get()` on a miss awaits a database read and then stores the result. An invalidation arriving inside
 * that await used to be undone: the read had already observed the old row, and the write-back put it
 * back, so the stale value survived the full 30s TTL despite the eviction that had just happened. The
 * fix is the standard one — capture the generation before the read and only store if it is unchanged,
 * discarding an in-flight fill that raced a write. It is the same fencing idea as Go's `singleflight`
 * plus a generation counter, Caffeine's refresh generation, and Facebook's cache leases.
 */
const generation = new Map<string, number>();

/** One in-flight load per org, so concurrent misses share a read instead of stampeding. */
const inFlight = new Map<string, Promise<TenantSettingsView>>();

/** The module's process-wide mutable state, in one named object rather than a loose binding. */
const moduleState: { invalidationWired: boolean } = { invalidationWired: false };

function currentGeneration(orgId: string): number {
  return generation.get(orgId) ?? 0;
}

/** Evict and fence: any fill that started before this call can no longer store its value. */
function invalidate(orgId: string): void {
  generation.set(orgId, currentGeneration(orgId) + 1);
  cache.delete(orgId);
}

function readCache(orgId: string, now: number): TenantSettingsView | null {
  const entry = cache.get(orgId);
  if (!entry) return null;
  if (entry.expiresAt <= now) {
    cache.delete(orgId);
    return null;
  }
  return entry.settings;
}

function writeCache(orgId: string, settings: TenantSettingsView, now: number): void {
  cache.set(orgId, { settings, expiresAt: now + CACHE_TTL_MS });
}

/** Evict on other replicas. Registered once per process; the payload carries only an orgId. */
function wireInvalidation(): void {
  if (moduleState.invalidationWired) return;
  moduleState.invalidationWired = true;
  eventBus.subscribe(TenantSettingsEvents.UPDATED, async (payload) => {
    const orgId = (payload as { orgId?: unknown } | null)?.orgId;
    if (typeof orgId === "string" && orgId) invalidate(orgId);
  });
}

/** Test-only: drop cached settings, fences and in-flight loads between test files. */
export function resetTenantSettingsCacheForTests(): void {
  cache.clear();
  generation.clear();
  inFlight.clear();
  moduleState.invalidationWired = false;
}

/**
 * Tenant settings, typed against `TenantSettingsStore` alone (SRV-CX-02 increment 2).
 *
 * This service reads exactly those four methods and nothing else, so it is the first consumer to stop depending on the 34-method composite. The composite still
 * satisfies the store, which is why no call site changed: narrowing is additive until a fake or a test wants to supply only what it uses.
 */
export function createTenantSettingsService(storage: TenantSettingsStore): TenantSettingsService {
  wireInvalidation();

  return {
    async get(orgId) {
      const now = Date.now();
      const cached = readCache(orgId, now);
      if (cached) return cached;

      // Single-flight: another request for this org is already loading, so share its result.
      const pending = inFlight.get(orgId);
      if (pending) return pending;

      const fillGeneration = currentGeneration(orgId);
      const load = (async () => {
        const existing = await storage.getTenantSettings(orgId);
        // No row is created here. Repeat reads are served from cache, and the first miss costs one
        // read instead of a read plus a write.
        const settings: TenantSettingsView = existing ?? {
          id: null,
          orgId,
          ...defaultTenantSettings(),
        };
        // Only store if no write invalidated this org while the read was in flight. The value is still
        // returned — it is what the database said — but caching it would re-stale a fresh eviction.
        if (currentGeneration(orgId) === fillGeneration) {
          writeCache(orgId, settings, Date.now());
        }
        return settings;
      })();

      inFlight.set(orgId, load);
      try {
        return await load;
      } finally {
        inFlight.delete(orgId);
      }
    },
    async getFresh(orgId) {
      // Deliberately does not populate the cache: a reader that asked for freshness must not make a
      // value that a concurrent invalidation just dropped visible to everyone else.
      const existing = await storage.getTenantSettings(orgId);
      return existing ?? { id: null, orgId, ...defaultTenantSettings() };
    },
    async upsert(orgId, data, audit) {
      /**
       * `slug` is the tenant's public identity: renames have one owner (the site-domain service) and
       * locale initial-set claims an absent slug through that same chain. This method owns the
       * *validation* of a change but never the decision to make one, and the
       * difference between "not mine" and "clear it" is the whole integrity of the field:
       *
       * - **omitted** (`undefined`): not this writer's field. It must stay absent from the payload so
       *   the store's preserve rule runs (`mergeTenantSettingsData`: `data.slug === undefined` keeps
       *   the stored slug). The store is the one merger — re-reading and merging here would be a
       *   second merger and could lose a concurrent write.
       * - **explicit null**: a request to release the hostname. That is a site-domain change (audit +
       *   edge-cache purge + directory projection) and not a settings edit; releasing a hostname with
       *   no replacement to purge is refused by that surface on purpose (G1). Refuse it here too, so
       *   no caller can clear the slug by spelling it `null`.
       * - **a string**: a deliberate rename/claim; normalize and validate it here, once.
       *
       * The parent collapsed the first two with `data.slug == null ? null : …` and then wrote
       * `{ ...data, slug: nextSlug }`, so an *omitted* slug became an explicit `null`: every unrelated
       * writer (settings save, branding, auth config, publishable-key rotation, `init:nango:connect`)
       * released the tenant's hostname and host resolution answered "org id required" (L47, ISSUES
       * E-05). The store's preserve rule was unreachable through the only write path.
       */
      const { slug: requestedSlug, ...settings } = data;
      let nextSlug: string | undefined;
      if (requestedSlug === undefined) {
        nextSlug = undefined;
      } else if (requestedSlug === null) {
        throw new ValidationError(
          "slug",
          "the site slug cannot be cleared through tenant settings; a site-domain change owns that (PUT /api/tenants/domain)",
        );
      } else {
        nextSlug = normalizeStoreSlug(requestedSlug);
        // Validation and the uniqueness claim live here, once, because this is the only write path for
        // the document: a route that delegates its slug change to the tenant service must not re-derive
        // them with a second status code. An empty string is checked here too — it used to skip the
        // `if (nextSlug)` guard and write a blank identity. `ConflictError` (409) is the same answer the
        // kernel gives a database unique violation, so the pre-check and the index cannot disagree.
        try {
          assertValidStoreSlug(nextSlug);
        } catch (cause) {
          // The shared validator throws a typed error; anything else is a bug and must not become a 400.
          if (cause instanceof InvalidStoreSlugError) {
            throw new ValidationError("slug", cause.message);
          }
          throw cause;
        }
        const owner = await storage.findOrgIdByStoreSlug(nextSlug);
        if (owner && owner !== orgId) {
          throw new ConflictError(`Store slug "${nextSlug}" is already in use`, { slug: nextSlug });
        }
      }
      // A named pass-through, not `{ ...data }`: `slug` is stripped by construction (it is the one
      // field this service owns), every other field is forwarded for the store to merge, and the slug
      // appears in the payload only when a caller deliberately set it. That absence is what lets the
      // store's `data.slug === undefined` preserve branch run.
      const saved = await storage.upsertTenantSettings(
        orgId,
        nextSlug === undefined ? settings : { ...settings, slug: nextSlug },
        audit,
      );
      // Evict and fence rather than pre-warm, and deliberately so: `eventBus.publish` below is
      // delivered back to this process's own subscriber, so anything written here is dropped again a
      // moment later. Pre-warming would therefore require awaiting the publish, which would stall this
      // write for up to the fan-out timeout whenever Redis is degraded. The fence is what makes
      // evicting safe: a read that started before this write can no longer store its stale result.
      invalidate(orgId);
      publishDocumentEvent(TenantSettingsEvents.UPDATED, { orgId });
      return saved;
    },
    resolveStoreSlug: (slug) => storage.findOrgIdByStoreSlug(normalizeStoreSlug(slug)),
    findOrgIdByOAuthConnectionId: (connectionId) =>
      storage.findOrgIdByOAuthConnectionId(connectionId),
  };
}
