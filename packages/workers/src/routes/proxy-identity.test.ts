import { EDGE_ASSERTION_HEADER } from "@noname/auth";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseToken } from "../auth";
import { createApiProxyRoutes } from "./proxy";

/**
 * Pins the three identity contracts at the edge. They used to be one boolean plus an inline regex exception,
 * which let the schema route forward a credential while being classified as "optional auth".
 */
vi.mock("../auth", () => ({
  parseToken: vi.fn(),
  unauthenticatedResponse: vi.fn(() => Response.json({ error: "Unauthorized" }, { status: 401 })),
  validateJwt: vi.fn(),
}));
vi.mock("../assertion", () => ({
  mintEdgeAssertion: vi.fn(async () => null),
}));
vi.mock("./resolve-proxy-org", () => ({
  resolveProxyOrg: vi.fn(async () => ({ kind: "resolved", orgId: "org-1" })),
}));

import { mintEdgeAssertion } from "../assertion";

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
    vi.mocked(parseToken).mockResolvedValue({
      kind: "ok",
      context: {
        orgId: "org-1",
        userId: "account-1",
        role: "shopper",
      },
    });
  });

  it("strips the credential on the projected schema read, which is now assertion-only", async () => {
    const headers = await forwardedHeaders("GET", "/api/edge/schema/site-1", "schema-token");

    // Stage 2 removed the exception: the origin projects from the signed assertion instead of re-reading a token.
    expect(headers.has("Authorization")).toBe(false);
    expect(headers.get("x-user-id")).toBe("account-1");
    expect(headers.get("x-auth-hmac")).toBeTruthy();
  });

  it("forwards the credential on the checkout lane, which the origin authorizes by it", async () => {
    const headers = await forwardedHeaders(
      "POST",
      "/api/capabilities/commerce.checkout",
      "checkout-token",
    );

    // E-06: the checkout lane accepts a guest's publishable key *or* the owner's token, so it validates a presented
    // credential at the edge and still forwards it — the origin's capability gate re-verifies that token and cannot
    // authorize an actor from the (optional, and in dev often unconfigured) identity assertion.
    expect(headers.get("Authorization")).toBe("Bearer checkout-token");
    // Identity still crosses as the signed edge headers, so a denial is attributed either way.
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

describe("edge identity assertion forwarding", () => {
  beforeEach(() => {
    vi.mocked(parseToken).mockResolvedValue({
      kind: "ok",
      context: {
        orgId: "org-1",
        userId: "account-1",
        role: "shopper",
        roles: ["shopper"],
      },
    });
  });

  async function forwarded(headers: Record<string, string>): Promise<Headers> {
    const fetchMock = mockOrigin();
    const app = createApiProxyRoutes();
    await app.request("http://store.test/api/documents/page", { headers }, env);
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    return new Headers(init.headers);
  }

  it("attaches the edge-minted assertion", async () => {
    vi.mocked(mintEdgeAssertion).mockResolvedValue("edge.minted.token");

    const sent = await forwarded({ Authorization: "Bearer user-token" });

    expect(sent.get(EDGE_ASSERTION_HEADER)).toBe("edge.minted.token");
  });

  it("replaces a client-supplied assertion instead of forwarding it", async () => {
    vi.mocked(mintEdgeAssertion).mockResolvedValue("edge.minted.token");

    const sent = await forwarded({
      Authorization: "Bearer user-token",
      [EDGE_ASSERTION_HEADER]: "forged.by.client",
    });

    expect(sent.get(EDGE_ASSERTION_HEADER)).toBe("edge.minted.token");
  });

  it("forwards no assertion at all when the deployment is not configured", async () => {
    vi.mocked(mintEdgeAssertion).mockResolvedValue(null);

    const sent = await forwarded({
      Authorization: "Bearer user-token",
      [EDGE_ASSERTION_HEADER]: "forged.by.client",
    });

    // The forged value must not survive either: an unconfigured edge has no identity to assert.
    expect(sent.has(EDGE_ASSERTION_HEADER)).toBe(false);
  });

  /**
   * D-001c: the assertion is the origin's whole identity fact. A vertical role key used to be dropped
   * here (only `EdgeContext.roles` was minted), so the origin projected `OrdersAdmin` away for an
   * operator whose token carried `commerce:operator`.
   */
  it("asserts a declared vertical role key alongside the platform roles", async () => {
    vi.mocked(parseToken).mockResolvedValue({
      kind: "ok",
      context: {
        orgId: "org-1",
        userId: "account-1",
        role: "admin",
        roles: ["admin"],
        verticalRoles: ["commerce:operator"],
      },
    });
    const mint = vi.mocked(mintEdgeAssertion);
    mint.mockClear();
    mint.mockResolvedValue("edge.minted.token");

    await forwarded({ Authorization: "Bearer user-token" });

    expect(mint.mock.calls[0]?.[1]?.roles).toEqual(["admin", "commerce:operator"]);
  });

  it("asserts exactly the platform roles for a token that carries no vertical role", async () => {
    vi.mocked(parseToken).mockResolvedValue({
      kind: "ok",
      context: {
        orgId: "org-1",
        userId: "account-1",
        role: "admin",
        roles: ["admin"],
      },
    });
    const mint = vi.mocked(mintEdgeAssertion);
    mint.mockClear();
    mint.mockResolvedValue("edge.minted.token");

    await forwarded({ Authorization: "Bearer user-token" });

    // Unchanged behaviour: no empty entry, no reordering, no widened vocabulary.
    expect(mint.mock.calls[0]?.[1]?.roles).toEqual(["admin"]);
  });

  it("keeps the primary-role fallback for a context with no role list", async () => {
    vi.mocked(parseToken).mockResolvedValue({
      kind: "ok",
      context: { orgId: "org-1", userId: "account-1", role: "shopper" },
    });
    const mint = vi.mocked(mintEdgeAssertion);
    mint.mockClear();
    mint.mockResolvedValue("edge.minted.token");

    await forwarded({ Authorization: "Bearer user-token" });

    expect(mint.mock.calls[0]?.[1]?.roles).toEqual(["shopper"]);
  });
});
