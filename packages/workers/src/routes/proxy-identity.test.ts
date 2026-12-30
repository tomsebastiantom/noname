import { EDGE_ASSERTION_HEADER } from "@noname/auth";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseToken } from "../auth";
import { registerEdgeVerticalManifests } from "../vertical-manifests";
import { createApiProxyRoutes } from "./proxy";
import { resolveProxyOrg } from "./resolve-proxy-org";

registerEdgeVerticalManifests();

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

function adminContext(orgId: string, grantOrgIds: string[]) {
  return {
    orgId,
    userId: "account-1",
    roleGrants: [{ roleKey: "admin", grantOrgIds }],
  };
}

describe("proxy identity contract", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(parseToken).mockResolvedValue({
      kind: "ok",
      context: {
        orgId: "org-1",
        userId: "account-1",
        roleGrants: [{ roleKey: "customer", grantOrgIds: ["org-1"] }],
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

  it("asserts the verified actor on browser ingest while keeping anonymous ingest anonymous", async () => {
    for (const path of [
      "/api/analytics/track",
      "/api/analytics/error",
      "/api/analytics/replay",
      "/api/analytics/spans",
    ]) {
      const signedIn = await forwardedHeaders("POST", path, "user-token");
      expect(signedIn.get("x-user-id"), path).toBe("account-1");
      expect(signedIn.has("Authorization"), path).toBe(false);
      expect(signedIn.get("x-auth-hmac"), path).toBeTruthy();

      const anonymous = await forwardedHeaders("POST", path, null);
      expect(anonymous.get("x-user-id"), path).toBe("");
    }
  });

  it("treats an invalid bearer as anonymous on SDK ingest without weakening other optional reads", async () => {
    vi.mocked(parseToken).mockResolvedValue({
      kind: "invalid",
      reason: "invalid_token",
      detail: "expired",
    });
    for (const path of [
      "/api/analytics/track",
      "/api/analytics/error",
      "/api/analytics/replay",
      "/api/analytics/spans",
    ]) {
      const headers = await forwardedHeaders("POST", path, "expired-token");
      expect(headers.get("x-user-id"), path).toBe("");
      expect(headers.has("Authorization"), path).toBe(false);
    }

    const fetchMock = mockOrigin();
    const response = await createApiProxyRoutes().request(
      "http://store.test/api/edge/schema/site-1",
      { headers: { Authorization: "Bearer expired-token" } },
      env,
    );
    expect(response.status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("edge identity assertion forwarding", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(parseToken).mockResolvedValue({
      kind: "ok",
      context: {
        orgId: "org-1",
        userId: "account-1",
        roleGrants: [{ roleKey: "customer", grantOrgIds: ["org-1"] }],
      },
    });
  });

  async function forwarded(headers: Record<string, string>, path = "/api/documents/page") {
    const fetchMock = mockOrigin();
    const app = createApiProxyRoutes();
    await app.request(`http://store.test${path}`, { headers }, env);
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit | undefined;
    return {
      sent: init ? new Headers(init.headers) : new Headers(),
      fetchMock,
    };
  }

  it("attaches the edge-minted assertion", async () => {
    vi.mocked(mintEdgeAssertion).mockResolvedValue("edge.minted.token");

    const { sent } = await forwarded({ Authorization: "Bearer user-token" });

    expect(sent.get(EDGE_ASSERTION_HEADER)).toBe("edge.minted.token");
  });

  it("replaces a client-supplied assertion instead of forwarding it", async () => {
    vi.mocked(mintEdgeAssertion).mockResolvedValue("edge.minted.token");

    const { sent } = await forwarded({
      Authorization: "Bearer user-token",
      [EDGE_ASSERTION_HEADER]: "forged.by.client",
    });

    expect(sent.get(EDGE_ASSERTION_HEADER)).toBe("edge.minted.token");
  });

  it("forwards no assertion at all when the deployment is not configured", async () => {
    vi.mocked(mintEdgeAssertion).mockResolvedValue(null);

    const { sent } = await forwarded({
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
        roleGrants: [
          { roleKey: "admin", grantOrgIds: ["org-1"] },
          { roleKey: "commerce:operator", grantOrgIds: ["org-1"] },
        ],
      },
    });
    const mint = vi.mocked(mintEdgeAssertion);
    mint.mockClear();
    mint.mockResolvedValue("edge.minted.token");

    await forwarded({ Authorization: "Bearer user-token" });

    expect(mint.mock.calls[0]?.[1]?.roles).toEqual(["admin", "commerce:operator"]);
  });

  it("asserts exactly the staff and declared vertical roles, never service roles (D-004)", async () => {
    // A token (or a mis-scoped edge) carrying service keys must not turn them into an asserted grant:
    // the origin resolves service roles from ZITADEL's authorizations, keyed by acting org/subject/project.
    vi.mocked(parseToken).mockResolvedValue({
      kind: "ok",
      context: {
        orgId: "org-1",
        userId: "account-1",
        roleGrants: [
          { roleKey: "admin", grantOrgIds: ["org-1"] },
          { roleKey: "platform_operator", grantOrgIds: ["org-1"] },
          { roleKey: "eval_operator", grantOrgIds: ["org-1"] },
          { roleKey: "eval_reader", grantOrgIds: ["org-1"] },
        ],
      },
    });
    const mint = vi.mocked(mintEdgeAssertion);
    mint.mockClear();
    mint.mockResolvedValue("edge.minted.token");

    await forwarded({ Authorization: "Bearer user-token" });

    expect(mint.mock.calls[0]?.[1]?.roles).toEqual(["admin"]);
  });
});

/**
 * D-005 — the acting org is resolved from host/path, but the token's grants belong to the token's
 * own org map. A role granted for org A may never be asserted (or counted) for org B.
 */
describe("acting-org role filtering at the edge (D-005)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(mintEdgeAssertion).mockResolvedValue("edge.minted.token");
    vi.mocked(parseToken).mockResolvedValue({
      kind: "ok",
      context: adminContext("org-a", ["org-a"]),
    });
  });

  it("fails a private request closed when the token's org-A admin has no org-B grant", async () => {
    vi.mocked(resolveProxyOrg).mockResolvedValueOnce({ kind: "resolved", orgId: "org-b" });
    const fetchMock = mockOrigin();
    const response = await createApiProxyRoutes().request(
      "http://store.test/api/documents/page",
      { headers: { Authorization: "Bearer user-token" } },
      env,
    );

    expect(response.status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not refuse a public optional-auth write (checkout) whose token home differs", async () => {
    // The origin is the authority on public lanes and an anonymous guest may call checkout. A
    // signed-in caller from org A on org B's storefront must still reach the origin with the token
    // forwarded; the origin filters its grants and decides. Refusing here would make the public
    // write succeed anonymously and fail for a signed-in customer.
    vi.mocked(resolveProxyOrg).mockResolvedValueOnce({ kind: "resolved", orgId: "org-b" });
    const fetchMock = mockOrigin();
    const response = await createApiProxyRoutes().request(
      "http://store.test/api/capabilities/commerce.checkout",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          Authorization: "Bearer user-token",
          "Idempotency-Key": "checkout-cross-org",
        },
        body: JSON.stringify({ input: {} }),
      },
      env,
    );

    expect(response.status).toBe(200);
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(new Headers(init.headers).get("Authorization")).toBe("Bearer user-token");
    // The org-A admin grant was filtered out of the asserted role set for org B.
    expect(vi.mocked(mintEdgeAssertion).mock.calls[0]?.[1]?.roles).toEqual([]);
  });

  it("asserts no org-A role for a public schema read on org B, but still serves the storefront", async () => {
    vi.mocked(resolveProxyOrg).mockResolvedValueOnce({ kind: "resolved", orgId: "org-b" });
    const fetchMock = mockOrigin();
    const mint = vi.mocked(mintEdgeAssertion);
    mint.mockClear();
    const response = await createApiProxyRoutes().request(
      "http://store.test/api/edge/schema/site-1",
      { headers: { Authorization: "Bearer user-token" } },
      env,
    );

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(mint.mock.calls[0]?.[1]?.roles).toEqual([]);
    expect(mint.mock.calls[0]?.[1]?.orgId).toBe("org-b");
  });

  it("keeps a genuine org-B grant for a token whose home org is A (shared multi-domain flow)", async () => {
    vi.mocked(parseToken).mockResolvedValue({
      kind: "ok",
      context: adminContext("org-a", ["org-b"]),
    });
    vi.mocked(resolveProxyOrg).mockResolvedValueOnce({ kind: "resolved", orgId: "org-b" });
    const fetchMock = mockOrigin();
    const response = await createApiProxyRoutes().request(
      "http://store.test/api/documents/page",
      { headers: { Authorization: "Bearer user-token" } },
      env,
    );

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(vi.mocked(mintEdgeAssertion).mock.calls[0]?.[1]?.roles).toEqual(["admin"]);
  });

  it("lets a role-less service token without an org claim reach the origin resolver", async () => {
    // ZITADEL service-account tokens can omit the standalone org claim and carry no project roles;
    // the origin resolves their grants for the acting org. Treating "home === ''" as cross-org
    // blocked every private route before that resolver could run.
    vi.mocked(parseToken).mockResolvedValue({
      kind: "ok",
      context: { orgId: "", userId: "service-1", roleGrants: [] },
    });
    const fetchMock = mockOrigin();
    const response = await createApiProxyRoutes().request(
      "http://store.test/api/documents/page",
      { headers: { Authorization: "Bearer user-token" } },
      env,
    );

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(vi.mocked(mintEdgeAssertion).mock.calls[0]?.[1]?.roles).toEqual([]);
  });

  it("lets a role-less agent token without an org claim reach the origin resolver", async () => {
    vi.mocked(parseToken).mockResolvedValue({
      kind: "ok",
      context: { orgId: "", userId: "agent-user-1", roleGrants: [] },
    });
    const fetchMock = mockOrigin();
    const response = await createApiProxyRoutes().request(
      "http://store.test/api/documents/page",
      { headers: { Authorization: "Bearer user-token" } },
      env,
    );

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
