import { describe, expect, it, vi } from "vitest";
import {
  AVATAR_UPLOAD_WINDOW_MS,
  AVATAR_UPLOADS_PER_WINDOW,
  createAvatarUploadRateLimit,
} from "./avatar-rate-limit"; /** * Upload admission (RFC Ã‚Â§7). A fixed-window counter, keyed per person, and it fails **open**: the limiter exists to bound * storage abuse, not to turn a Redis hiccup into "nobody can change their photo". */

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
