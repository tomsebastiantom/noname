import { describe, expect, it, vi } from "vitest";
import { hashClientAddress } from "../../platform/client-address";
import {
  AVATAR_ANON_READ_WINDOW_MS,
  AVATAR_ANON_READS_PER_WINDOW,
  AVATAR_UPLOAD_WINDOW_MS,
  AVATAR_UPLOADS_PER_WINDOW,
  clientAddressFromHeaders,
  createAvatarAnonymousReadRateLimit,
  createAvatarUploadRateLimit,
} from "./avatar-rate-limit";

/**
 * Avatar admission (RFC §7; the anonymous read bucket is H1).
 *
 * Upload admission is per person; the public read bucket is per client address **and tenant**, keyed by a per-tenant
 * address hash so the raw address is never written. Both are fixed-window counters and both fail **open**: the limiter
 * exists to bound abuse, not to turn a Redis hiccup into "nobody can change or see their photo".
 */

describe("createAvatarUploadRateLimit", () => {
  it("is absent when the composition has no counter", () => {
    expect(createAvatarUploadRateLimit(undefined)).toBeUndefined();
  });
  it("allows uploads up to the window's limit and refuses the next one", async () => {
    let count = 0;
    const counter = { increment: vi.fn(async () => (count += 1)) };
    const allow = createAvatarUploadRateLimit(counter, () => 0);
    expect(allow).toBeDefined();
    for (let index = 0; index < AVATAR_UPLOADS_PER_WINDOW; index += 1) {
      await expect(allow?.("org-1", "user-1")).resolves.toBe(true);
    }
    await expect(allow?.("org-1", "user-1")).resolves.toBe(false);
  });
  it("keys the bucket by org, person and fixed window", async () => {
    const counter = { increment: vi.fn(async () => 1) };
    const allow = createAvatarUploadRateLimit(counter, () => AVATAR_UPLOAD_WINDOW_MS * 3 + 5);
    await allow?.("org-1", "user-1");
    await allow?.("org-2", "user-2");
    expect(counter.increment).toHaveBeenNthCalledWith(
      1,
      "auth:avatar-upload:org-1:user-1:3",
      AVATAR_UPLOAD_WINDOW_MS * 2,
    );
    expect(counter.increment).toHaveBeenNthCalledWith(
      2,
      "auth:avatar-upload:org-2:user-2:3",
      AVATAR_UPLOAD_WINDOW_MS * 2,
    );
  });
  it("fails open when the counter is unavailable", async () => {
    const counter = {
      increment: vi.fn(async () => {
        throw new Error("redis down");
      }),
    };
    const allow = createAvatarUploadRateLimit(counter);
    await expect(allow?.("org-1", "user-1")).resolves.toBe(true);
  });
});

describe("createAvatarAnonymousReadRateLimit (H1)", () => {
  it("is absent when the composition has no counter", () => {
    expect(createAvatarAnonymousReadRateLimit(undefined)).toBeUndefined();
  });

  it("allows reads up to the window and refuses the next with a Retry-After", async () => {
    let count = 0;
    const counter = { increment: vi.fn(async () => (count += 1)) };
    // Halfway through a window: the retry advice is the remaining half, rounded up.
    const now = () => Math.floor(AVATAR_ANON_READ_WINDOW_MS / 2);
    const admit = createAvatarAnonymousReadRateLimit(counter, now);

    for (let index = 0; index < AVATAR_ANON_READS_PER_WINDOW; index += 1) {
      await expect(admit?.("org-1", "203.0.113.7")).resolves.toEqual({
        allowed: true,
        retryAfterSeconds: 0,
      });
    }
    await expect(admit?.("org-1", "203.0.113.7")).resolves.toEqual({
      allowed: false,
      retryAfterSeconds: 30,
    });
  });

  it("keys the bucket by tenant and a per-tenant hash of the address, never the raw address", async () => {
    const counter = { increment: vi.fn(async () => 1) };
    const admit = createAvatarAnonymousReadRateLimit(
      counter,
      () => AVATAR_ANON_READ_WINDOW_MS * 2 + 5,
    );
    await admit?.("org-1", "203.0.113.7");
    await admit?.("org-2", "203.0.113.7");
    const firstHash = hashClientAddress("203.0.113.7", "org-1");
    const secondHash = hashClientAddress("203.0.113.7", "org-2");

    expect(firstHash).toBeDefined();
    expect(secondHash).toBeDefined();
    expect(firstHash).not.toBe(secondHash);
    expect(counter.increment).toHaveBeenNthCalledWith(
      1,
      `auth:avatar-read:org-1:${firstHash}:2`,
      AVATAR_ANON_READ_WINDOW_MS * 2,
    );
    expect(counter.increment).toHaveBeenNthCalledWith(
      2,
      `auth:avatar-read:org-2:${secondHash}:2`,
      AVATAR_ANON_READ_WINDOW_MS * 2,
    );
    // The bucket key does not contain the address in clear text.
    for (const [key] of counter.increment.mock.calls) {
      expect(key).not.toContain("203.0.113.7");
    }
  });

  it("fails open when the counter is unavailable", async () => {
    const counter = {
      increment: vi.fn(async () => {
        throw new Error("redis down");
      }),
    };
    const admit = createAvatarAnonymousReadRateLimit(counter);
    await expect(admit?.("org-1", "203.0.113.7")).resolves.toEqual({
      allowed: true,
      retryAfterSeconds: 0,
    });
  });
});

describe("clientAddressFromHeaders", () => {
  const headers = (values: Record<string, string>) => ({
    get: (name: string) => values[name.toLowerCase()] ?? null,
  });

  it("prefers the address the edge observed", () => {
    expect(
      clientAddressFromHeaders(
        headers({ "x-client-address": "203.0.113.7", "x-forwarded-for": "198.51.100.9" }),
      ),
    ).toBe("203.0.113.7");
  });

  it("reads cf-connecting-ip directly when the edge header is absent", () => {
    expect(
      clientAddressFromHeaders(
        headers({ "cf-connecting-ip": "192.0.2.44", "x-forwarded-for": "198.51.100.9" }),
      ),
    ).toBe("192.0.2.44");
  });

  it("falls back to the first forwarded hop", () => {
    expect(clientAddressFromHeaders(headers({ "x-forwarded-for": "198.51.100.9, 10.0.0.1" }))).toBe(
      "198.51.100.9",
    );
  });

  it("answers null when the request carries no address", () => {
    expect(clientAddressFromHeaders(headers({}))).toBeNull();
    expect(clientAddressFromHeaders(headers({ "x-client-address": "   " }))).toBeNull();
  });
});
