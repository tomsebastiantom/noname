import { beforeEach, describe, expect, it, vi } from "vitest";
import { tryParseJwt } from "../auth";
import { createApiProxyRoutes } from "./proxy";

/**
 * Pins the three identity contracts at the edge. They used to be one boolean plus an inline regex exception,
 * which let the schema route forward a credential while being classified as "optional auth".
 */
vi.mock("../auth", () => ({
  tryParseJwt: vi.fn(),
  validateJwt: vi.fn(),
}));
vi.mock("./resolve-proxy-org", () => ({
  resolveProxyOrgId: vi.fn(async () => "org-1"),
}));

const env = {
  API_ORIGIN: "http://origin.test",
  WORKER_SERVER_SECRET: "worker-secret",
  ZITADEL_ISSUER: "https://issuer.test",
  ZITADEL_CLIENT_ID: "client-id",
} as never;

function mockOrigin() {
  const fetchMock = vi.fn(async (..._args: [RequestInfo | URL, RequestInit?]) =>
    Response.json({ data: { ok: true } }),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

async function forwardedHeaders(
  method: string,
  path: string,
  token: string | null,
): Promise<Headers> {
  const fetchMock = mockOrigin();
  const app = createApiProxyRoutes();
  await app.request(
    `http://store.test${path}`,
    {
      method,
      ...(token ? { headers: { Authorization: `Bearer ${token}` } } : {}),
    },
    env,
  );
  const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
  return new Headers(init.headers);
}

describe("proxy identity contract", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(tryParseJwt).mockResolvedValue({
      orgId: "org-1",
      userId: "account-1",
      role: "shopper",
    });
  });

  it("forwards the credential on the projected schema read, because the origin re-verifies it", async () => {
    const headers = await forwardedHeaders("GET", "/api/edge/schema/site-1", "schema-token");

    expect(headers.get("Authorization")).toBe("Bearer schema-token");
    expect(headers.get("x-user-id")).toBe("account-1");
    expect(headers.get("x-auth-hmac")).toBeTruthy();
  });

  it("strips the credential on the checkout lane, which is attributed by HMAC only", async () => {
    const headers = await forwardedHeaders(
      "POST",
      "/api/capabilities/commerce.checkout",
      "checkout-token",
    );

    expect(headers.has("Authorization")).toBe(false);
    // Identity still crosses, so an optional signed-in checkout stays attributed.
    expect(headers.get("x-user-id")).toBe("account-1");
  });

  it("forwards the credential on an ordinary authenticated route", async () => {
    const headers = await forwardedHeaders("GET", "/api/documents/page", "user-token");

    expect(headers.get("Authorization")).toBe("Bearer user-token");
  });

  it("keeps an anonymous schema read anonymous", async () => {
    const headers = await forwardedHeaders("GET", "/api/edge/schema/site-1", null);

    expect(headers.has("Authorization")).toBe(false);
    expect(headers.get("x-user-id")).toBe("");
  });
});
