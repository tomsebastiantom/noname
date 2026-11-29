import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetZitadelJwksCache, resolveZitadelJwk } from "./jwks";

const ISSUER = "https://idp.test";
const JWKS_URI = `${ISSUER}/oauth/v2/keys`;

function stubFetch(keys: Array<{ kid: string }> = [{ kid: "k1" }]) {
  const fetchMock = vi.fn(async (url: string | URL) => {
    const href = String(url);
    if (href.endsWith("/.well-known/openid-configuration")) {
      return new Response(JSON.stringify({ jwks_uri: JWKS_URI }), { status: 200 });
    }
    return new Response(
      JSON.stringify({
        keys: keys.map((key) => ({ kty: "RSA", kid: key.kid, n: "x", e: "AQAB" })),
      }),
      { status: 200 },
    );
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

beforeEach(() => {
  process.env.ZITADEL_ISSUER = ISSUER;
  process.env.ZITADEL_CLIENT_ID = "client";
  resetZitadelJwksCache();
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-29T12:00:00Z"));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  resetZitadelJwksCache();
});

describe("unknown kid refresh floor", () => {
  it("does not refetch for every unknown kid", async () => {
    const fetchMock = stubFetch();

    expect(await resolveZitadelJwk({ alg: "RS256", kid: "unknown" })).toBeNull();
    const callsAfterFirst = fetchMock.mock.calls.length;
    expect(callsAfterFirst).toBeGreaterThan(0);

    // Same unknown kid again, inside the floor: no upstream traffic.
    expect(await resolveZitadelJwk({ alg: "RS256", kid: "unknown" })).toBeNull();
    expect(fetchMock.mock.calls.length).toBe(callsAfterFirst);
  });

  it("refetches after the floor so key rotation still lands", async () => {
    const fetchMock = stubFetch();

    await resolveZitadelJwk({ alg: "RS256", kid: "unknown" });
    const callsAfterFirst = fetchMock.mock.calls.length;

    vi.advanceTimersByTime(31_000);
    await resolveZitadelJwk({ alg: "RS256", kid: "unknown" });

    expect(fetchMock.mock.calls.length).toBeGreaterThan(callsAfterFirst);
  });

  it("resolves a published kid from the cached set", async () => {
    stubFetch([{ kid: "k1" }]);

    const key = await resolveZitadelJwk({ alg: "RS256", kid: "k1" });

    expect(key).toMatchObject({ kid: "k1" });
  });
});
