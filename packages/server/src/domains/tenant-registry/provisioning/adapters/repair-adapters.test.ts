import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  deleteTenantUser,
  listInitialTenantUsers,
  listOrgOwnerUserIds,
  readTenantGrantRoleKeys,
} from "./zitadel";

const ISSUER = "http://zitadel.test";
const PROJECT = "project-1";

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function initialRow(n: number) {
  return {
    id: `user-${n}`,
    state: "USER_STATE_INITIAL",
    userName: `legacy-${n}@example.com`,
    human: { email: { email: `legacy-${n}@example.com` } },
  };
}

describe("repair adapter reads (org-scoped)", () => {
  beforeEach(() => {
    process.env.ZITADEL_ISSUER = ISSUER;
    process.env.ZITADEL_ADMIN_PAT = "test-pat";
    process.env.ZITADEL_PROJECT_ID = PROJECT;
  });

  afterEach(() => {
    delete process.env.ZITADEL_ISSUER;
    delete process.env.ZITADEL_ADMIN_PAT;
    delete process.env.ZITADEL_PROJECT_ID;
    vi.unstubAllGlobals();
  });

  it("lists INITIAL users across pages with the org-scoped v1 state query", async () => {
    const requests: Array<{ url: string; body: unknown; org: string | null }> = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      const org = new Headers(init?.headers).get("x-zitadel-orgid");
      requests.push({ url, body, org });
      if (url.endsWith("/management/v1/users/_search")) {
        const queries =
          (body as { queries?: Array<{ stateQuery?: { state?: string } }> }).queries ?? [];
        expect(queries[0]?.stateQuery?.state).toBe("USER_STATE_INITIAL");
        const offset = (body as { offset?: number }).offset ?? 0;
        if (offset === 0) {
          // 500 rows make the helper advance to the next page; include a non-INITIAL row that must be filtered.
          const rows = Array.from({ length: 500 }, (_, index) => initialRow(index));
          rows[499] = { ...initialRow(499), state: "USER_STATE_ACTIVE" };
          return jsonResponse({ result: rows, details: { totalResult: "502" } });
        }
        return jsonResponse({
          result: [initialRow(500), initialRow(501)],
          details: { totalResult: "502" },
        });
      }
      throw new Error(`unexpected fetch ${url}`);
    });

    const users = await listInitialTenantUsers("org-1");
    // 499 INITIAL from page 0 (one ACTIVE filtered) + 2 from page 1.
    expect(users).toHaveLength(501);
    expect(users[0]).toEqual({ userId: "user-0", email: "legacy-0@example.com" });
    expect(users.at(-1)).toEqual({ userId: "user-501", email: "legacy-501@example.com" });
    expect(requests).toHaveLength(2);
    expect(requests.every((request) => request.org === "org-1")).toBe(true);
    expect(requests.map((request) => (request.body as { offset?: number }).offset)).toEqual([
      0, 500,
    ]);
  });

  it("lists only members whose ZITADEL org roles include ORG_OWNER", async () => {
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (!url.endsWith("/management/v1/orgs/me/members/_search")) {
        throw new Error(`unexpected fetch ${url}`);
      }
      expect(new Headers(init?.headers).get("x-zitadel-orgid")).toBe("org-1");
      return jsonResponse({
        result: [
          { userId: "owner-1", roles: ["ORG_OWNER"] },
          { userId: "viewer-1", roles: ["ORG_OWNER_VIEWER"] },
          { userId: "no-roles" },
          { userId: "owner-2", roles: ["ORG_OWNER", "ORG_OWNER_VIEWER"] },
        ],
      });
    });
    await expect(listOrgOwnerUserIds("org-1")).resolves.toEqual(["owner-1", "owner-2"]);
  });

  it("re-reads INITIAL state and then deletes the user with DELETE /v2/users/{id} scoped to the org", async () => {
    const seen: Array<{ url: string; method: string | undefined; org: string | null }> = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      seen.push({
        url,
        method: init?.method,
        org: new Headers(init?.headers).get("x-zitadel-orgid"),
      });
      if (url.endsWith("/management/v1/users/_search")) {
        return jsonResponse({
          result: [{ ...initialRow(1), id: "user/with/slash" }],
          details: { totalResult: "1" },
        });
      }
      if (!url.endsWith("/v2/users/user%2Fwith%2Fslash")) {
        throw new Error(`unexpected fetch ${url}`);
      }
      return jsonResponse({ details: { sequence: "2" } });
    });
    await deleteTenantUser("org-1", "user/with/slash");
    expect(seen).toEqual([
      {
        url: `${ISSUER}/management/v1/users/_search`,
        method: "POST",
        org: "org-1",
      },
      {
        url: `${ISSUER}/v2/users/user%2Fwith%2Fslash`,
        method: "DELETE",
        org: "org-1",
      },
    ]);
  });

  it("refuses DELETE when the pre-delete re-read no longer shows the user as INITIAL", async () => {
    const seen: string[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      seen.push(url);
      if (url.endsWith("/management/v1/users/_search")) {
        // The user transitioned INITIAL -> ACTIVE after discovery: the INITIAL scan no longer contains it.
        return jsonResponse({ result: [], details: { totalResult: "0" } });
      }
      throw new Error(`DELETE must not run; unexpected fetch ${url} ${init?.method}`);
    });
    await expect(deleteTenantUser("org-1", "user-1")).rejects.toMatchObject({
      code: "CONFLICT",
      httpStatus: 409,
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toContain("/management/v1/users/_search");
  });

  it("fails loudly when the org members search is truncated (totalResult > rows)", async () => {
    vi.stubGlobal("fetch", async () =>
      jsonResponse({
        result: [{ userId: "owner-1", roles: ["ORG_OWNER"] }],
        details: { totalResult: "1001" },
      }),
    );
    await expect(listOrgOwnerUserIds("org-1")).rejects.toMatchObject({
      code: "CONTRACT_VIOLATION",
      httpStatus: 500,
    });
  });

  it("reads the tenant project grant's role keys with the paginated grant search", async () => {
    const bodies: unknown[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (!url.endsWith(`/management/v1/projects/${PROJECT}/grants/_search`)) {
        throw new Error(`unexpected fetch ${url}`);
      }
      const body = JSON.parse(String(init?.body));
      bodies.push(body);
      return jsonResponse({
        result: [
          { grantId: "g-other", grantedOrgId: "org-other", grantedRoleKeys: ["admin"] },
          { grantId: "g-1", grantedOrgId: "org-1", grantedRoleKeys: ["eval_reader", "admin"] },
        ],
        details: { totalResult: "2" },
      });
    });
    await expect(readTenantGrantRoleKeys("org-1")).resolves.toEqual(["eval_reader", "admin"]);
    // The live-verified pagination shape (`query`), not top-level limit/offset.
    expect(bodies).toEqual([{ query: { limit: 1000, offset: 0 } }]);
  });
});
