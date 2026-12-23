import { logInfrastructure } from "./request-context";
import type { Env } from "./types";

/** Positive cache lifetime, in seconds. A miss is cached for the same window: one policy, not two constants. */
const DEFAULT_CACHE_TTL = 60;
/** Isolate memory is small and long-lived; an unbounded Map is a slow leak on a busy edge (W8). */
const MAX_MEM_ENTRIES = 500;

const memCache = new Map<string, { value: unknown; expiresAt: number }>();

function normalizeSlug(slug: string): string {
  return slug
    .trim()
    .toLowerCase()
    .replace(/^\/+|\/+$/g, "");
}

function withJitter(ttl: number): number {
  const jitter = Math.floor(Math.random() * Math.min(30, Math.max(5, ttl * 0.1)));
  return ttl + jitter;
}

function rememberInMemory(key: string, value: unknown, ttlSeconds: number): void {
  memCache.set(key, { value, expiresAt: Date.now() + ttlSeconds * 1000 });
  while (memCache.size > MAX_MEM_ENTRIES) {
    const oldest = memCache.keys().next().value;
    if (oldest === undefined) break;
    memCache.delete(oldest);
  }
}

export async function getCached<T>(env: Env, key: string): Promise<T | null> {
  const mem = memCache.get(key);
  if (mem && mem.expiresAt > Date.now()) return mem.value as T | null;
  if (mem) memCache.delete(key);
  try {
    const cached = await env.KV.get(key, "json");
    return cached as T | null;
  } catch (err) {
    logInfrastructure("cache", "warn", `KV.get ${key} failed`, err);
    return null;
  }
}

export async function setCache(
  env: Env,
  key: string,
  value: unknown,
  ttl: number = DEFAULT_CACHE_TTL,
): Promise<void> {
  rememberInMemory(key, value, withJitter(ttl));
  try {
    await env.KV.put(key, JSON.stringify(value), { expirationTtl: withJitter(ttl) });
  } catch (err) {
    logInfrastructure("cache", "warn", `KV.put ${key} failed`, err);
  }
}

export async function setMissCache(env: Env, key: string): Promise<void> {
  await setCache(env, key, { __miss: true }, DEFAULT_CACHE_TTL);
}

export function isMiss<T>(value: T | null): boolean {
  return !!value && typeof value === "object" && (value as Record<string, unknown>).__miss === true;
}

export function slugCacheKey(slug: string): string {
  return `slug:${normalizeSlug(slug)}`;
}

/**
 * Per-site redirect map key (F4 D7 / L44).
 *
 * Site-scoped, not path-scoped: one map answers every path, so one origin fetch per site per TTL serves the whole
 * storefront. The value is a fixed-length-bounded slug, not request text (WRK-03), so no digest is needed here — the
 * key alphabet is the one `normalizeSlug` produces.
 */
export function redirectsCacheKey(siteId: string): string {
  return `redirects:${normalizeSlug(siteId)}`;
}

/**
 * Drop one entry from the isolate's memory cache.
 *
 * Deleting the KV entry alone is not an invalidation: `getCached` answers from this Map first, so an
 * isolate that resolved the old slug would keep serving it for the rest of the memory TTL. Every
 * invalidation path has to forget the same key it deletes.
 */
export function forgetCached(key: string): void {
  memCache.delete(key);
}

/** Test seam for the memory bound. */
export function memCacheSize(): number {
  return memCache.size;
}

/**
 * Bot-schema cache key.
 *
 * It used to be `bot-schema:${siteId}:${pathname}` — request text straight into a KV key (WRK-03), so a crawler
 * could mint unbounded keys and any odd character in a path travelled into storage. The key is now two short
 * digests of normalized inputs: fixed length, no request text, and identical URLs share an entry.
 */
export async function botSchemaCacheKey(siteId: string, pathname: string): Promise<string> {
  const site = normalizeSlug(siteId);
  const path = normalizePath(pathname);
  const [siteHash, pathHash] = await Promise.all([digest16(site), digest16(path)]);
  return `bot-schema:${siteHash}:${pathHash}`;
}

/**
 * Query-free, duplicate-slash-free, trailing-slash-free — the same page keeps one entry.
 *
 * The path is deliberately not lower-cased: locale prefixes are lowercase, but route paths are
 * case-sensitive (`/Products/SKU-1` is not `/products/sku-1`). Lower-casing both the cache key and
 * its misses made differently-cased URLs share one answer.
 */
export function normalizePath(pathname: string): string {
  const withoutQuery = pathname.split("?")[0]?.split("#")[0] ?? "/";
  const collapsed = withoutQuery.replace(/\/{2,}/g, "/") || "/";
  return collapsed.length > 1 && collapsed.endsWith("/") ? collapsed.slice(0, -1) : collapsed;
}

async function digest16(value: string): Promise<string> {
  const data = new TextEncoder().encode(value);
  const hash = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(hash).slice(0, 8))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}
