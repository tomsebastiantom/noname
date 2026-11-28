import { afterEach, describe, expect, it } from "vitest";
import { getRedisCacheConnection, getRedisConnection } from "./redis";

/**
 * S9: this helper used to read only host, port and password from `REDIS_URL`, so `rediss://`, an ACL
 * username and a database index were all silently discarded. Each case below is one of those, plus
 * the deliberate `maxRetriesPerRequest: null` that BullMQ requires.
 */

const originalUrl = process.env.REDIS_URL;
const originalCacheUrl = process.env.CACHE_REDIS_URL;

afterEach(() => {
  if (originalUrl === undefined) delete process.env.REDIS_URL;
  else process.env.REDIS_URL = originalUrl;
  if (originalCacheUrl === undefined) delete process.env.CACHE_REDIS_URL;
  else process.env.CACHE_REDIS_URL = originalCacheUrl;
});

function withUrl(url: string) {
  delete process.env.CACHE_REDIS_URL;
  process.env.REDIS_URL = url;
  return getRedisConnection();
}

function withCacheUrl(url: string) {
  delete process.env.CACHE_REDIS_URL;
  process.env.REDIS_URL = url;
  return getRedisCacheConnection();
}

describe("redis connection from REDIS_URL", () => {
  it("defaults to localhost when REDIS_URL is unset", () => {
    delete process.env.REDIS_URL;
    expect(getRedisConnection()).toEqual({
      host: "localhost",
      port: 6379,
      maxRetriesPerRequest: null,
    });
  });

  it("enables TLS for rediss:// so a managed Redis is not dialled in the clear", () => {
    expect(withUrl("rediss://redis.example.com:6380").tls).toEqual({});
    expect(withUrl("rediss://redis.example.com:6380").port).toBe(6380);
  });

  it("does not enable TLS for plain redis://", () => {
    expect(withUrl("redis://redis.example.com:6379").tls).toBeUndefined();
  });

  it("honours ?tls=true even on a redis:// URL", () => {
    expect(withUrl("redis://redis.example.com:6379?tls=true").tls).toEqual({});
  });

  it("keeps an ACL username, percent-decoded", () => {
    const options = withUrl("redis://app%2Duser:s3cr3t@redis.example.com:6379");
    expect(options.username).toBe("app-user");
    expect(options.password).toBe("s3cr3t");
  });

  it("keeps the database index from the path (previously always db 0)", () => {
    expect(withUrl("redis://redis.example.com:6379/2").db).toBe(2);
    expect(withUrl("redis://redis.example.com:6379/0").db).toBe(0);
  });

  it("accepts the database index as a query parameter too", () => {
    expect(withUrl("redis://redis.example.com:6379?db=3").db).toBe(3);
  });

  it("omits db when the URL does not specify one", () => {
    expect(withUrl("redis://redis.example.com:6379").db).toBeUndefined();
  });

  it("combines scheme, credentials and database the way a managed instance needs", () => {
    expect(withUrl("rediss://app:pw@redis.example.com:6380/4")).toEqual({
      host: "redis.example.com",
      port: 6380,
      username: "app",
      password: "pw",
      db: 4,
      tls: {},
      maxRetriesPerRequest: null,
    });
  });

  it("keeps maxRetriesPerRequest null, which BullMQ requires", () => {
    expect(withUrl("redis://redis.example.com:6379").maxRetriesPerRequest).toBeNull();
  });

  it("does not put enableOfflineQueue on a BullMQ connection", () => {
    expect(withUrl("redis://redis.example.com:6379")).not.toHaveProperty("enableOfflineQueue");
  });

  it("offers a fail-fast cache connection that is not BullMQ-capable", () => {
    const cache = withCacheUrl("redis://redis.example.com:6379/2");
    expect(cache).toEqual({
      host: "redis.example.com",
      port: 6379,
      db: 2,
      maxRetriesPerRequest: 1,
    });
  });

  it("keeps the offline queue enabled on the cache connection (cold-start race)", () => {
    // Measured: with enableOfflineQueue false, the first command after a cold start is rejected
    // before the socket is ready. The retry cap, not the queue flag, bounds a real outage.
    expect(withCacheUrl("redis://redis.example.com:6379")).not.toHaveProperty("enableOfflineQueue");
  });

  it("parses the cache connection from the same URL, including TLS and credentials", () => {
    expect(withCacheUrl("rediss://app:pw@redis.example.com:6380/4")).toEqual({
      host: "redis.example.com",
      port: 6380,
      username: "app",
      password: "pw",
      db: 4,
      tls: {},
      maxRetriesPerRequest: 1,
    });
  });

  it("defaults the cache connection to localhost too", () => {
    delete process.env.REDIS_URL;
    expect(getRedisCacheConnection()).toEqual({
      host: "localhost",
      port: 6379,
      maxRetriesPerRequest: 1,
    });
  });

  it("refuses a malformed URL instead of silently using localhost", () => {
    expect(() => withUrl("not a url")).toThrow(/not a valid URL/);
  });

  it("refuses a non-redis scheme instead of treating it as redis", () => {
    expect(() => withUrl("http://redis.example.com:6379")).toThrow(/redis:\/\/ or rediss:\/\//);
  });

  it("refuses an invalid database index", () => {
    expect(() => withUrl("redis://redis.example.com:6379/abc")).toThrow(/invalid database index/);
  });
});

/**
 * R2: queue and cache may be separate servers. The split is opt-in via `CACHE_REDIS_URL`, so the
 * first property to protect is the fallback — an unset value must leave today's single instance
 * untouched — and the second is that BullMQ can never be redirected to the evicting cache.
 */
describe("cache instance split (CACHE_REDIS_URL)", () => {
  it("uses CACHE_REDIS_URL for the cache connection when set", () => {
    process.env.REDIS_URL = "redis://queue.example.com:6379";
    process.env.CACHE_REDIS_URL = "redis://cache.example.com:6380/2";
    expect(getRedisCacheConnection()).toEqual({
      host: "cache.example.com",
      port: 6380,
      db: 2,
      maxRetriesPerRequest: 1,
    });
  });

  it("falls back to the REDIS_URL host/port when CACHE_REDIS_URL is unset", () => {
    process.env.REDIS_URL = "redis://queue.example.com:6390";
    delete process.env.CACHE_REDIS_URL;
    expect(getRedisCacheConnection()).toEqual({
      host: "queue.example.com",
      port: 6390,
      maxRetriesPerRequest: 1,
    });
  });

  it("treats an empty CACHE_REDIS_URL as unset", () => {
    process.env.REDIS_URL = "redis://queue.example.com:6390";
    process.env.CACHE_REDIS_URL = "";
    expect(getRedisCacheConnection()).toMatchObject({ host: "queue.example.com", port: 6390 });
  });

  it("falls back to the same localhost default when neither variable is set", () => {
    delete process.env.REDIS_URL;
    delete process.env.CACHE_REDIS_URL;
    expect(getRedisCacheConnection()).toEqual({
      host: "localhost",
      port: 6379,
      maxRetriesPerRequest: 1,
    });
  });

  it("never routes the BullMQ connection to CACHE_REDIS_URL", () => {
    process.env.REDIS_URL = "redis://queue.example.com:6379";
    process.env.CACHE_REDIS_URL = "redis://cache.example.com:6380";
    expect(getRedisConnection()).toEqual({
      host: "queue.example.com",
      port: 6379,
      maxRetriesPerRequest: null,
    });
  });

  it("names CACHE_REDIS_URL, not REDIS_URL, when the cache URL is malformed", () => {
    process.env.CACHE_REDIS_URL = "not a url";
    expect(() => getRedisCacheConnection()).toThrow(/CACHE_REDIS_URL is not a valid URL/);
  });
});
