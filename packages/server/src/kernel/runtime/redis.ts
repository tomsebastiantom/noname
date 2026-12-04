import { noteSwallowed } from "../../platform/swallowed";
import { ServiceUnavailableError } from "../errors/domain-error";

/**
 * Connection options derived from `REDIS_URL`.
 *
 * This previously read only `hostname`, `port` and `password`, silently discarding the rest of the
 * URL. Three of those omissions are not cosmetic:
 *
 * - **`rediss://` was treated as plaintext.** A managed Redis that requires TLS would be dialled
 *   without it — failing to connect at best, and carrying credentials and traffic in the clear at
 *   worst.
 * - **An ACL `username` was dropped.** Redis 6+ authenticates `user:password`, so an ACL user would
 *   authenticate as `default` or fail outright.
 * - **A database index in the path was dropped.** `redis://host/2` silently became db 0. With more
 *   than one application on one Redis instance that is cross-talk between datasets, not a slow
 *   query — and it is invisible, because every client looks connected.
 *
 * `maxRetriesPerRequest` is `null` **deliberately**, not by omission: BullMQ refuses to construct a
 * queue or worker unless it is null for the connection it owns, and most callers here are queues and
 * workers. The consequence is that ioredis queues commands while the connection is down rather than
 * failing them — which is exactly why the socket-level fan-out publishes in `redis-fanout.ts` are
 * bounded by a timeout instead of being awaited indefinitely.
 *
 * That policy is right for a queue and wrong for a command or cache: a counter whose `INCR` queues
 * while Redis is down never resolves, so a rate limiter stalls forever instead of failing and being
 * handled. There are therefore two entry points. `getRedisConnection()` keeps the BullMQ contract
 * untouched; `getRedisCacheConnection()` is the same server but fails fast, and the plain-command
 * clients (counters, admission, eval results — anything whose loss is recoverable) use it. Durable
 * values (the tenant manifest has no other copy) stay on the queue connection.
 *
 * The two entry points can also point at different servers (R2): `CACHE_REDIS_URL` selects a
 * cache-only instance that evicts under pressure, while BullMQ queue state stays on `REDIS_URL`,
 * which must never evict. `CACHE_REDIS_URL` is optional and falls back to `REDIS_URL`, so the
 * single-instance setup keeps working with zero configuration; only the cache entry point reads it.
 */

/** Connection fields that do not depend on how the client is used. */
type RedisConnectionBase = {
  host: string;
  port: number;
  username?: string;
  password?: string;
  db?: number;
  /** Present only for `rediss://` (or `?tls=true`); its presence enables TLS in ioredis. */
  tls?: Record<string, never>;
};

/**
 * A connection BullMQ owns. The type pins `maxRetriesPerRequest` to `null`: BullMQ refuses to
 * construct a queue or worker otherwise, so widening this would let a caller break that guarantee.
 */
export type RedisQueueConnectionOptions = RedisConnectionBase & {
  maxRetriesPerRequest: null;
};

/**
 * A connection for plain Redis commands and caches. It is deliberately not BullMQ-capable: commands
 * retry once and then reject instead of queueing indefinitely while Redis is down.
 *
 * `enableOfflineQueue` stays at its default (`true`) on purpose. Turning it off was measured to
 * reject the very first command after a cold start — "Stream isn't writeable and enableOfflineQueue
 * options is false" — because a freshly constructed client is not `ready` yet. The queue is what
 * carries a command across that handshake. What bounds the wait during a real outage is the retry
 * cap: against a dead port, `maxRetriesPerRequest: 1` rejects in ~0.5 s.
 */
export type RedisCommandConnectionOptions = RedisConnectionBase & {
  maxRetriesPerRequest: number;
};

/** Either flavour. `getRedisConnection()` returns the queue one, `getRedisCacheConnection()` the cache one. */
export type RedisConnectionOptions = RedisQueueConnectionOptions | RedisCommandConnectionOptions;

const DEFAULT_PORT = 6379;
const DEFAULT_REDIS_URL = `redis://localhost:${DEFAULT_PORT}`;
/** One retry, then a rejection reaches the caller instead of hanging the request. */
const CACHE_MAX_RETRIES_PER_REQUEST = 1;

/** Percent-decoded, or `undefined` when the component is absent (an empty user is "not set"). */
function decodeComponent(value: string): string | undefined {
  if (!value) return undefined;
  try {
    return decodeURIComponent(value);
  } catch (cause) {
    noteSwallowed("platform.redis-credential-escape", cause);
    // A malformed escape is still a usable literal; refusing to start would be worse than a
    // credential that fails to authenticate loudly.
    return value;
  }
}

function parseDatabase(
  pathname: string,
  searchParams: URLSearchParams,
  variable: string,
): number | undefined {
  const fromPath = pathname.replace(/^\//, "").trim();
  const raw = fromPath !== "" ? fromPath : (searchParams.get("db") ?? "");
  if (raw === "") return undefined;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new ServiceUnavailableError(`${variable} has an invalid database index: "${raw}"`);
  }
  return parsed;
}

function isTlsRequested(protocol: string, searchParams: URLSearchParams): boolean {
  if (protocol === "rediss:") return true;
  const flag = searchParams.get("tls")?.toLowerCase();
  return flag === "true" || flag === "1";
}

/**
 * Parses the URL it is given. `variable` names the environment variable the URL came from, so an
 * error points at the knob that is actually wrong when both `REDIS_URL` and `CACHE_REDIS_URL` exist.
 */
function parseRedisUrl(redisUrl: string, variable = "REDIS_URL"): RedisConnectionBase {
  let parsed: URL;
  try {
    parsed = new URL(redisUrl);
  } catch {
    // Never fall back to a default host here: silently connecting to localhost in production because
    // REDIS_URL was mistyped would look healthy while talking to the wrong server.
    throw new ServiceUnavailableError(`${variable} is not a valid URL`);
  }

  if (parsed.protocol !== "redis:" && parsed.protocol !== "rediss:") {
    throw new ServiceUnavailableError(
      `${variable} must use the redis:// or rediss:// scheme, received "${parsed.protocol}"`,
    );
  }

  const options: RedisConnectionBase = {
    host: parsed.hostname || "localhost",
    port: Number(parsed.port) || DEFAULT_PORT,
  };

  const username = decodeComponent(parsed.username);
  if (username !== undefined) options.username = username;

  const password = decodeComponent(parsed.password);
  if (password !== undefined) options.password = password;

  const db = parseDatabase(parsed.pathname, parsed.searchParams, variable);
  if (db !== undefined) options.db = db;

  if (isTlsRequested(parsed.protocol, parsed.searchParams)) options.tls = {};

  return options;
}

/** The cache instance when `CACHE_REDIS_URL` is set, otherwise the shared queue instance. */
function cacheRedisUrl(): { url: string; variable: string } {
  const cacheUrl = process.env.CACHE_REDIS_URL;
  if (cacheUrl) return { url: cacheUrl, variable: "CACHE_REDIS_URL" };
  return { url: process.env.REDIS_URL || DEFAULT_REDIS_URL, variable: "REDIS_URL" };
}

/**
 * BullMQ's connection. `maxRetriesPerRequest: null` is required by BullMQ and must stay that way for
 * every queue and worker; do not use this for commands, counters or caches — use
 * `getRedisCacheConnection()` so a Redis outage surfaces as an error rather than an infinite wait.
 *
 * It deliberately reads only `REDIS_URL`: queue state must never move to the disposable cache
 * instance, so a stray or typo'd `CACHE_REDIS_URL` cannot redirect BullMQ.
 */
export function getRedisConnection(): RedisQueueConnectionOptions {
  return {
    ...parseRedisUrl(process.env.REDIS_URL || DEFAULT_REDIS_URL),
    maxRetriesPerRequest: null,
  };
}

/**
 * A plain-command/cache connection: a command rejects instead of waiting forever. When
 * `CACHE_REDIS_URL` is set it targets the cache-only instance; otherwise it falls back to the same
 * server as `REDIS_URL`, which is what keeps the pre-split single-instance setup working unchanged.
 */
export function getRedisCacheConnection(): RedisCommandConnectionOptions {
  const { url, variable } = cacheRedisUrl();
  return {
    ...parseRedisUrl(url, variable),
    maxRetriesPerRequest: CACHE_MAX_RETRIES_PER_REQUEST,
  };
}
