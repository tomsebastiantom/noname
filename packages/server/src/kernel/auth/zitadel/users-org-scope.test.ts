import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetManagementTokenCache } from "./management";
import { createZitadelUserDirectory } from "./user-directory";
import { findZitadelUserIdByEmail } from "./users";

/**
 * Org-scoped email → user lookup (RFC §6.5/§9.3/§12; coordinator live probe 2026-12-24).
 *
 * The v2 `POST /users` search is **not org-scoped** in this ZITADEL build: with `x-zitadel-orgid: walk-fr`, an
 * email owned by `walk-fr3` returned the `walk-fr3` user id. Management v1 `POST /management/v1/users/_search`
 * with the org header returned only that org's users. This guard pins the scoped endpoint and the truthful
 * "absent here" answer for another org's email.
 *
 * The ZITADEL HTTP boundary (`fetch`) and the service-account exchange are mocked; the lookup path, headers,
 * body and org-scoping outcome are the logic under test.
 */
vi.mock("@noname/auth/service-account", () => ({
  requestServiceAccountToken: vi.fn(async () => ({
    ok: true,
    accessToken: "kernel-token",
    expiresIn: 3600,
    tokenType: "Bearer",
  })),
}));

const V1_SEARCH = "/management/v1/users/_search";
const V2_SEARCH = "/v2/users";

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

beforeEach(() => {
  process.env.ZITADEL_MACHINE_KEY_JSON = JSON.stringify({
    keyId: "kid-1",
    userId: "sa-user-1",
    key: "not-used-by-the-mock",
  });
  resetManagementTokenCache();
});

afterEach(() => {
  process.env.ZITADEL_MACHINE_KEY_JSON = undefined;
  vi.unstubAllGlobals();
});

describe("findZitadelUserIdByEmail (org-scoped)", () => {
  it("searches management v1 with the org header and never the non-scoped v2 search", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      const path = new URL(String(input)).pathname;
      if (path === V1_SEARCH) {
        return jsonResponse({ result: [{ id: "user-org-1", state: "USER_STATE_ACTIVE" }] });
      }
      if (path === V2_SEARCH) {
        // What the non-scoped v2 search answered in the live probe for an email owned by another org.
        return jsonResponse({ result: [{ userId: "foreign-user" }] });
      }
      throw new Error(`unexpected ZITADEL call: ${path}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(findZitadelUserIdByEmail("org-1", "Same@Example.test")).resolves.toBe(
      "user-org-1",
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const firstCall = fetchMock.mock.calls[0];
    if (!firstCall) throw new Error("no fetch call recorded");
    const [url, init] = firstCall;
    expect(new URL(String(url)).pathname).toBe(V1_SEARCH);
    expect(init?.method).toBe("POST");
    expect(init?.headers).toMatchObject({
      Authorization: "Bearer kernel-token",
      "x-zitadel-orgid": "org-1",
    });
    expect(JSON.parse(String(init?.body))).toEqual({
      queries: [
        { emailQuery: { emailAddress: "same@example.test", method: "TEXT_QUERY_METHOD_EQUALS" } },
      ],
      limit: 1,
    });
  });

  it("returns null for an email owned by another org (the scoped search yields no row), without touching v2", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input)).pathname;
      if (path === V1_SEARCH) return jsonResponse({ result: [] });
      if (path === V2_SEARCH) return jsonResponse({ result: [{ userId: "foreign-user" }] });
      throw new Error(`unexpected ZITADEL call: ${path}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(findZitadelUserIdByEmail("org-1", "foreign@example.com")).resolves.toBeNull();
    const paths = fetchMock.mock.calls.map(([input]) => new URL(String(input)).pathname);
    expect(paths).toEqual([V1_SEARCH]);
  });

  it("keeps the shared user directory (analytics replay) on the same org-scoped lookup", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input)).pathname;
      if (path === V1_SEARCH) return jsonResponse({ result: [{ id: "user-org-1" }] });
      if (path === V2_SEARCH) return jsonResponse({ result: [{ userId: "foreign-user" }] });
      throw new Error(`unexpected ZITADEL call: ${path}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      createZitadelUserDirectory().findIdByEmail("org-1", "editor@example.test"),
    ).resolves.toBe("user-org-1");
    expect(fetchMock.mock.calls.map(([input]) => new URL(String(input)).pathname)).toEqual([
      V1_SEARCH,
    ]);
  });
});
