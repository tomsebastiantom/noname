import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ConflictError, ValidationError } from "../../../../kernel/errors/domain-error";
import { handleDomainError } from "../../../../kernel/errors/error-handler";
import type { SiteDomainService } from "../../site-domain";
import { registerTenantDomainRoutes } from "./site-domain";

const { denyUnlessMock } = vi.hoisted(() => ({ denyUnlessMock: vi.fn() }));

vi.mock("../../../auth/http/middleware", () => ({
  denyUnless: denyUnlessMock,
  requirePlatformOperator: vi.fn(),
}));

function service(overrides: Partial<SiteDomainService> = {}): SiteDomainService {
  return {
    read: vi.fn(async (orgId: string) => ({ orgId, slug: "yogastore" })),
    change: vi.fn(async (input: { orgId: string; slug: string }) => ({
      domain: { orgId: input.orgId, slug: input.slug },
      settings: {} as never,
    })),
    ...overrides,
  } as SiteDomainService;
}

function app(siteDomain: SiteDomainService | undefined, orgId = "org-1") {
  const routes = new Hono();
  routes.use("*", async (c, next) => {
    c.set("orgId", orgId);
    c.set("userId", "user-1");
    await next();
  });
  routes.onError((err, c) => handleDomainError(err, c) ?? c.json({ error: "internal" }, 500));
  registerTenantDomainRoutes(routes, { service: {} as never, siteDomain });
  return routes;
}

describe("tenant site domain routes", () => {
  beforeEach(() => {
    denyUnlessMock.mockReset();
    denyUnlessMock.mockResolvedValue(undefined);
  });

  it("reads the current slug", async () => {
    const response = await app(service()).request("/domain");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { orgId: "org-1", slug: "yogastore" } });
  });

  it("changes the caller's own slug through the one service", async () => {
    const domain = service();

    const response = await app(domain).request("/domain", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ slug: "new-site" }),
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { orgId: "org-1", slug: "new-site" } });
    expect(domain.change).toHaveBeenCalledWith({
      orgId: "org-1",
      actorOrgId: "org-1",
      slug: "new-site",
      actorId: "user-1",
      actorType: "user",
      via: "tenant",
    });
  });

  it("refuses a cross-tenant change instead of stripping the orgId and answering 200", async () => {
    const domain = service();

    const response = await app(domain).request("/domain", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ slug: "new-site", orgId: "org-2" }),
    });

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      error: "Cross-tenant site domain change refused",
    });
    expect(domain.change).not.toHaveBeenCalled();
  });

  it("answers 400 for a malformed body", async () => {
    const domain = service();

    const response = await app(domain).request("/domain", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ slug: 42 }),
    });

    expect(response.status).toBe(400);
    expect(domain.change).not.toHaveBeenCalled();
  });

  it("returns the service's validation and conflict failures with their status", async () => {
    const reserved = service({
      change: vi.fn(async () => {
        throw new ValidationError("slug", 'Store slug "www" is reserved');
      }),
    });
    const reservedResponse = await app(reserved).request("/domain", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ slug: "www" }),
    });
    expect(reservedResponse.status).toBe(400);

    const taken = service({
      change: vi.fn(async () => {
        throw new ConflictError("Store slug is already in use", { slug: "taken" });
      }),
    });
    const takenResponse = await app(taken).request("/domain", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ slug: "taken" }),
    });
    expect(takenResponse.status).toBe(409);
  });

  it("returns the permission refusal without reaching the service", async () => {
    const domain = service();
    denyUnlessMock.mockResolvedValue(new Response(null, { status: 403 }));

    const response = await app(domain).request("/domain", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ slug: "new-site" }),
    });

    expect(response.status).toBe(403);
    expect(domain.change).not.toHaveBeenCalled();
  });

  it("refuses the read without TENANT_MANAGE", async () => {
    const domain = service();
    denyUnlessMock.mockResolvedValue(new Response(null, { status: 403 }));

    const response = await app(domain).request("/domain");

    expect(response.status).toBe(403);
    expect(domain.read).not.toHaveBeenCalled();
  });

  it("answers 503 rather than pretending a domain surface exists when it is not wired", async () => {
    const response = await app(undefined).request("/domain");

    expect(response.status).toBe(503);
  });
});
