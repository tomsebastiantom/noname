import { afterEach, describe, expect, it, vi } from "vitest";
import { createZitadelReadinessProbe } from "./issuer-readiness";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("ZITADEL issuer readiness probe", () => {
  it("reports ready from the discovery endpoint and caches the answer for the TTL", async () => {
    let now = 0;
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) => new Response("{}", { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const probe = createZitadelReadinessProbe({
      issuer: "https://idp.test/",
      now: () => now,
      ttlMs: 5_000,
    });

    await expect(probe()).resolves.toBe(true);
    await expect(probe()).resolves.toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe("https://idp.test/.well-known/openid-configuration");

    now = 5_001;
    await expect(probe()).resolves.toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("reports not ready on a non-OK discovery response", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("down", { status: 503 })),
    );

    const probe = createZitadelReadinessProbe({ issuer: "https://idp.test" });

    await expect(probe()).resolves.toBe(false);
  });

  it("reports not ready when the issuer cannot be reached", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("fetch failed");
      }),
    );

    const probe = createZitadelReadinessProbe({ issuer: "https://idp.test" });

    await expect(probe()).resolves.toBe(false);
  });

  it("shares one in-flight check between concurrent readiness requests", async () => {
    let release: (response: Response) => void = () => {};
    const fetchMock = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const probe = createZitadelReadinessProbe({ issuer: "https://idp.test" });
    const first = probe();
    const second = probe();
    release(new Response("{}", { status: 200 }));

    await expect(Promise.all([first, second])).resolves.toEqual([true, true]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
