import { platformTenantDomainRouteTable, tenantPath, tenantRouteTable } from "@noname/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiFailureError } from "../../../lib/api";
import {
  loadSiteDomain,
  loadTenantSiteDomain,
  renameMayHaveCommitted,
  saveSiteDomain,
  saveTenantSiteDomain,
} from "./site-domain-client";

/**
 * The admin panel's wire boundary (CON-01): every answer is parsed against the contract, and the
 * request body is built through the strict change schema so the tenant surface cannot name an org.
 */

function stubFetch(body: unknown, status = 200) {
  const request = vi.fn(
    async (_input: RequestInfo | URL, _init?: RequestInit) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      }),
  );
  vi.stubGlobal("fetch", request);
  return request;
}

beforeEach(() => {
  // apiHeaders() reads the session token; there is no browser in the node test environment.
  vi.stubGlobal("sessionStorage", {
    getItem: () => null,
    setItem: () => undefined,
    removeItem: () => undefined,
  });
  vi.stubGlobal("document", { cookie: "" });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("site domain client", () => {
  it("parses the current domain at the wire", async () => {
    stubFetch({ data: { orgId: "org-1", slug: "yogastore" } });

    await expect(loadSiteDomain()).resolves.toEqual({ orgId: "org-1", slug: "yogastore" });
  });

  it("rejects a drifted payload instead of rendering an empty slug", async () => {
    stubFetch({ data: { orgId: "org-1" } });

    await expect(loadSiteDomain()).rejects.toThrow(/did not match its contract/);
  });

  it("sends the tenant change to the tenant route with only a slug", async () => {
    const request = stubFetch({ data: { orgId: "org-1", slug: "new-site" } });

    await expect(saveSiteDomain("new-site")).resolves.toEqual({ orgId: "org-1", slug: "new-site" });

    const [url, init] = request.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(tenantRouteTable.changeDomain.path);
    expect(init.method).toBe("PUT");
    expect(JSON.parse(String(init.body))).toEqual({ slug: "new-site" });
    expect(new Headers(init.headers as HeadersInit).get("content-type")).toBe("application/json");
  });

  it("refuses to build a body that the strict contract would reject", async () => {
    const request = stubFetch({ data: { orgId: "org-1", slug: "x" } });

    await expect(saveSiteDomain("")).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
  });

  it("surfaces a uniqueness conflict with its code and status", async () => {
    stubFetch({ error: 'Store slug "taken" is already in use', code: "CONFLICT" }, 409);

    await expect(saveSiteDomain("taken")).rejects.toMatchObject({
      code: "CONFLICT",
      status: 409,
    });
  });

  it("addresses the platform override at the named tenant, encoded", async () => {
    const request = stubFetch({ data: { orgId: "org 2/x", slug: "site" } });

    await loadTenantSiteDomain("org 2/x");

    const [url] = request.mock.calls[0] as unknown as [string];
    expect(url).toBe(tenantPath(platformTenantDomainRouteTable.read, { orgId: "org 2/x" }));
    expect(url).toContain("org%202%2Fx");
  });

  it("saves through the platform override route", async () => {
    const request = stubFetch({ data: { orgId: "org-2", slug: "renamed" } });

    await saveTenantSiteDomain("org-2", "renamed");

    const [url, init] = request.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(tenantPath(platformTenantDomainRouteTable.change, { orgId: "org-2" }));
    expect(init.method).toBe("PUT");
    expect(JSON.parse(String(init.body))).toEqual({ slug: "renamed" });
  });

  it("recognises a post-commit 503 so the panel can re-read the slug", () => {
    expect(
      renameMayHaveCommitted(
        new ApiFailureError("slug changed, purge failed", "SERVICE_UNAVAILABLE", 503),
      ),
    ).toBe(true);
    // A pre-write refusal (reserved slug, conflict) did not change anything.
    expect(renameMayHaveCommitted(new ApiFailureError("reserved", "VALIDATION_ERROR", 400))).toBe(
      false,
    );
    expect(renameMayHaveCommitted(new Error("network"))).toBe(false);
  });
});
