import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSecretsService } from "./service";

/**
 * `SRV-CM-10`: a send resolved up to five secrets every time, because only the LLM path had a cache.
 *
 * These pin the two properties that matter — repeated resolves of the same org do one round trip, and a *missing* key is cached as well, since "no comms
 * credential" is the case that made every broadcast recipient re-read the store.
 */
const getOrgSecret = vi.fn();
const getPlatformSecret = vi.fn();

function service() {
  return createSecretsService({
    store: {
      getOrgSecret,
      getPlatformSecret,
      putOrgSecret: vi.fn(),
      hasOrgSecret: vi.fn(),
    } as never,
    createProvider: () => ({}) as never,
    createProviderForApiKey: () => ({}) as never,
  });
}

describe("comms credential cache", () => {
  beforeEach(() => {
    getOrgSecret.mockReset();
    getPlatformSecret.mockReset();
    process.env.SECRETS_COMMS_CACHE_TTL_SEC = "30";
  });

  afterEach(() => {
    delete process.env.SECRETS_COMMS_CACHE_TTL_SEC;
  });

  it("resolves the same org once and then serves from cache", async () => {
    getOrgSecret.mockResolvedValue({ apiKey: "re_123", secretKey: null, region: null });
    const secrets = service();

    const first = await secrets.resolveCommsCredentials("org-1");
    const second = await secrets.resolveCommsCredentials("org-1");

    expect(first?.apiKey).toBe("re_123");
    expect(second).toEqual(first);
    expect(getOrgSecret).toHaveBeenCalledTimes(1);
  });

  it("caches the absence of a credential", async () => {
    getOrgSecret.mockResolvedValue(null);
    getPlatformSecret.mockResolvedValue(null);
    const secrets = service();

    await expect(secrets.resolveCommsCredentials("org-2")).resolves.toBeNull();
    await expect(secrets.resolveCommsCredentials("org-2")).resolves.toBeNull();

    // One org lookup and one platform key read for the first call (the resolver returns early when the key is absent); the second call reads nothing.
    expect(getOrgSecret).toHaveBeenCalledTimes(1);
    expect(getPlatformSecret).toHaveBeenCalledTimes(1);
  });

  it("does not cache when the TTL is disabled", async () => {
    process.env.SECRETS_COMMS_CACHE_TTL_SEC = "0";
    getOrgSecret.mockResolvedValue({ apiKey: "re_123", secretKey: null, region: null });
    const secrets = service();

    await secrets.resolveCommsCredentials("org-3");
    await secrets.resolveCommsCredentials("org-3");

    expect(getOrgSecret).toHaveBeenCalledTimes(2);
  });
});
