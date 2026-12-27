import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConflictError, ServiceUnavailableError } from "../../errors/domain-error";

/**
 * BUG-ADMIN-1, server half: the management token must be warmable at boot.
 *
 * `getManagementToken` cached the RFC 7523 exchange per process, but nothing warmed it, so the first admin
 * mutation of a process paid the exchange inside the request the edge gives 10 s
 * (`DEFAULT_FETCH_TIMEOUT_MS`). A cold deactivate crossed that budget, the edge answered 503
 * `origin_timeout`, and the origin committed the write anyway — a successful mutation reported as a failure.
 *
 * These cases are the contract of the fix: warming fills the cache (so the mutation reuses it), a cache hit
 * costs no second exchange, and a failed warm is an outcome rather than an exception — the API must boot
 * through a ZITADEL outage and the lazy path must still serve the first request.
 */

const exchange = vi.hoisted(() => ({
  calls: [] as Array<{ issuer: string; scopes: string }>,
  /** Queued answers; an empty queue answers with a fresh token, so a test only scripts the failures it needs. */
  next: [] as Array<
    | { ok: true; accessToken: string; expiresIn: number; tokenType: string }
    | {
        ok: false;
        status: number;
        errorCode: string | null;
        description: string | null;
        bodyDecoded: boolean;
        message: string;
      }
  >,
}));

vi.mock("@noname/auth/service-account", () => ({
  requestServiceAccountToken: async (input: { issuer: string; scopes: string }) => {
    exchange.calls.push(input);
    return (
      exchange.next.shift() ?? {
        ok: true,
        accessToken: "warm-token",
        expiresIn: 3600,
        tokenType: "Bearer",
      }
    );
  },
}));

import { registry } from "../../runtime/metrics";
import {
  connectRequest,
  getManagementToken,
  resetManagementTokenCache,
  v2Request,
  warmManagementToken,
} from "./management";

const DOWN = {
  ok: false as const,
  status: 503,
  errorCode: "unavailable",
  description: "ZITADEL is restarting",
  bodyDecoded: true,
  message: "HTTP 503",
};

beforeEach(() => {
  // A key must exist before `loadServiceAccountKey` runs; the exchange itself is mocked, so the bytes are irrelevant.
  process.env.ZITADEL_MACHINE_KEY_JSON = JSON.stringify({
    keyId: "kid-1",
    userId: "sa-user-1",
    key: "not-used-by-the-mock",
  });
  resetManagementTokenCache();
  exchange.calls.length = 0;
  exchange.next = [];
});

afterEach(() => {
  process.env.ZITADEL_MACHINE_KEY_JSON = undefined;
  vi.unstubAllGlobals();
});

describe("warmManagementToken (BUG-ADMIN-1)", () => {
  it("fills the cache, so the mutation that follows pays no exchange", async () => {
    const warm = await warmManagementToken();

    expect(warm.ok).toBe(true);
    // The mutation path reads the same cache the warm wrote.
    await expect(getManagementToken()).resolves.toBe("warm-token");
    expect(exchange.calls).toHaveLength(1);
  });

  it("a cache hit makes no second network call, on the token or on the ZITADEL v2 request", async () => {
    let v2Init: RequestInit | undefined;
    const fetchMock = vi.fn(async (_url: string, init: RequestInit = {}) => {
      v2Init = init;
      return new Response("{}", { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    await getManagementToken();
    await getManagementToken();
    await v2Request("org-1", "POST", "/users/user-1/deactivate");

    // One exchange for the token, however many callers; the v2 call itself is the only fetch.
    expect(exchange.calls).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(v2Init?.headers).toMatchObject({ Authorization: "Bearer warm-token" });
  });

  it("never throws: a failed exchange is an outcome and the lazy path still works", async () => {
    exchange.next = [DOWN];

    const warm = await warmManagementToken();

    expect(warm.ok).toBe(false);
    if (warm.ok) throw new Error("unreachable");
    expect(warm.error).toBeInstanceOf(Error);
    expect((warm.error as Error).message).toContain("ZITADEL management token failed");

    // Nothing was cached by the failed warm: the first request still pays (and succeeds) exactly as before.
    await expect(getManagementToken()).resolves.toBe("warm-token");
    expect(exchange.calls).toHaveLength(2);
  });

  it("records the exchange latency with its outcome", async () => {
    const okTicks = [1_000, 1_240];
    const okWarm = await warmManagementToken(() => okTicks.shift() ?? 1_240);
    expect(okWarm).toEqual({ ok: true, latencyMs: 240 });
    // The first warm filled the cache; the error case is a cold process again.
    resetManagementTokenCache();
    const errorTicks = [5_000, 8_500];
    exchange.next = [DOWN];
    const failedWarm = await warmManagementToken(() => errorTicks.shift() ?? 8_500);

    expect(okWarm).toEqual({ ok: true, latencyMs: 240 });
    expect(failedWarm).toMatchObject({ ok: false, latencyMs: 3_500 });

    const exposition = await registry.metrics();
    expect(exposition).toContain("noname_zitadel_management_token_warm_seconds");
    expect(exposition).toContain('outcome="ok"');
    expect(exposition).toContain('outcome="error"');
  });
});

/**
 * P2 review F1 (L90): human-create requests carry a one-time secret (the generated bootstrap password, or the
 * user's registration password). An echoing upstream/proxy response must not put that secret into the thrown
 * error message or details — the route serialises the error and callers may log/persist it (RFC §9.1).
 */
describe("v2Request redactResponseBody (one-time secrets)", () => {
  const SECRET = "Bootstrap-Pass-32-bytes-SECRET-0001";

  it("omits an echoing JSON error body and the secret, keeping HTTP status + numeric ZITADEL code", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({ code: 7, message: `invalid password: ${SECRET} in request` }),
            { status: 400, headers: { "content-type": "application/json" } },
          ),
      ),
    );

    const error = await v2Request(
      "org-1",
      "POST",
      "/users/human",
      { password: { password: SECRET, changeRequired: false } },
      { redactResponseBody: true },
    ).catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(ServiceUnavailableError);
    const thrown = error as ServiceUnavailableError;
    expect(thrown.message).not.toContain(SECRET);
    expect(thrown.message).toContain("response body redacted");
    expect(thrown.details).toEqual({ status: 400, code: 7 });
  });

  it("omits an echoing plain-text body too (non-JSON upstream/proxy response)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(`proxy echo: ${SECRET}`, { status: 502 })),
    );

    const error = await v2Request(
      "org-1",
      "POST",
      "/users/human",
      { password: { password: SECRET, changeRequired: false } },
      { redactResponseBody: true },
    ).catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(ServiceUnavailableError);
    expect((error as ServiceUnavailableError).message).not.toContain(SECRET);
    expect((error as ServiceUnavailableError).details).toEqual({ status: 502 });
  });

  it("redacts an echoing already-exists response and keeps it a typed Conflict (no secret)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ code: 6, message: `user already exists; saw ${SECRET}` }), {
            status: 409,
            headers: { "content-type": "application/json" },
          }),
      ),
    );

    const error = await v2Request(
      "org-1",
      "POST",
      "/users/human",
      { password: { password: SECRET, changeRequired: false } },
      { redactResponseBody: true },
    ).catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(ConflictError);
    const thrown = error as ConflictError;
    expect(thrown.message).toBe("Resource already exists");
    expect(thrown.message).not.toContain(SECRET);
    expect(thrown.details).toEqual({ status: 409, code: 6 });
  });

  it("keeps the existing body text for calls that do not opt in (no behaviour change elsewhere)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ code: 7, message: "invalid request payload" }), {
            status: 400,
            headers: { "content-type": "application/json" },
          }),
      ),
    );

    await expect(
      v2Request("org-1", "POST", "/users/human", { email: "x@example.test" }),
    ).rejects.toThrow(/invalid request payload/);
  });
});

describe("v2Request upstream rejection status", () => {
  it.each([
    [400, 7],
    [403, 7],
    [404, 5],
    [412, 9],
  ])(
    "a ZITADEL %i response stays a typed provider error carrying that status",
    async (status, code) => {
      vi.stubGlobal(
        "fetch",
        vi.fn(
          async () =>
            new Response(JSON.stringify({ code, message: "provider rejected the write" }), {
              status,
              headers: { "content-type": "application/json" },
            }),
        ),
      );

      const error = await v2Request("org-1", "POST", "/users/user-1/deactivate").catch(
        (cause: unknown) => cause,
      );

      expect(error).toBeInstanceOf(ServiceUnavailableError);
      // The HTTP wrapper is 503, but the upstream status is preserved so lifecycle classification can retire
      // a definitive 4xx instead of treating it as an ambiguous outage (D-021 P2).
      expect((error as ServiceUnavailableError).details).toEqual({ status, code });
    },
  );
});

describe("connectRequest upstream rejection status", () => {
  it.each([
    [400, 7],
    [403, 7],
    [404, 5],
    [412, 9],
  ])(
    "a ZITADEL Connect %i response keeps its upstream status on the typed error",
    async (status, code) => {
      vi.stubGlobal(
        "fetch",
        vi.fn(
          async () =>
            new Response(JSON.stringify({ code, message: "connect rejected the write" }), {
              status,
              headers: { "content-type": "application/json" },
            }),
        ),
      );

      const error = await connectRequest(
        "org-1",
        "/zitadel.authorization.v2.AuthorizationService/UpdateAuthorization",
        { id: "auth-1", roleKeys: ["editor"] },
      ).catch((cause: unknown) => cause);

      expect(error).toBeInstanceOf(ServiceUnavailableError);
      expect((error as ServiceUnavailableError).details).toEqual({ status, code });
    },
  );
});
