import { afterEach, describe, expect, it, vi } from "vitest";
import { mustVerifyWebhooks } from "./webhook-verification";

afterEach(() => vi.unstubAllEnvs());

describe("mustVerifyWebhooks", () => {
  it("is false outside production", () => {
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("COMMS_ALLOW_UNVERIFIED_WEBHOOKS", "");
    expect(mustVerifyWebhooks()).toBe(false);
  });

  it("is true in production", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("COMMS_ALLOW_UNVERIFIED_WEBHOOKS", "");
    expect(mustVerifyWebhooks()).toBe(true);
  });

  it("honours the explicit local escape hatch", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("COMMS_ALLOW_UNVERIFIED_WEBHOOKS", "true");
    expect(mustVerifyWebhooks()).toBe(false);
  });
});
