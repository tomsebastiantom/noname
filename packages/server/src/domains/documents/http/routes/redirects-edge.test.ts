import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import type { ContentEntryDTO, TenantSettingsService } from "../../../../kernel/documents/ports";
import type { PublicSiteReadiness } from "../../../tenant-registry/ports";
import { createRedirectEdgeRoutes } from "./redirects-edge";

/**
 * The edge's origin read (F4 D7 / §12.3).
 *
 * The documents row is the source of truth, the edge caches the answer itself, and only a **published** map may
 * answer: a draft that redirected visitors would make apply the go-live gate, which it is not.
 */

function row(overrides: Partial<ContentEntryDTO> = {}): ContentEntryDTO {
  return {
    id: "redirect-1",
    orgId: "org-1",
    type: "redirect",
    key: "main",
    version: 1,
    schemaVersion: 1,
    segment: "default",
    environment: "live",
    snapshotId: null,
    status: "draft",
    baseVersion: null,
    data: { rules: [{ from: "/old", to: "/new", status: 301, enabled: true }] },
    meta: {},
    collectionId: null,
    createdAt: new Date("2026-12-09T00:00:00.000Z"),
    updatedAt: new Date("2026-12-09T00:00:00.000Z"),
    ...overrides,
  };
}

function appWith(rows: ContentEntryDTO[], readiness?: PublicSiteReadiness) {
  const findByType = vi.fn(async () => rows);
  const app = new Hono();
  app.route(
    "/api/edge/redirects",
    createRedirectEdgeRoutes({
      content: { findByType },
      tenantSettings: {
        resolveStoreSlug: vi.fn(async (slug: string) => (slug === "yogastore" ? "org-1" : null)),
      } as unknown as TenantSettingsService,
      readiness: readiness ?? { status: vi.fn(async () => ({ ready: true as const })) },
    }),
  );
  return { app, findByType };
}

describe("edge redirect map read", () => {
  it("answers an unknown site with a 404 rather than an empty map", async () => {
    const res = await appWith([]).app.request("/api/edge/redirects/nosuchstore");
    expect(res.status).toBe(404);
  });

  it("answers an empty map when nothing is published", async () => {
    const res = await appWith([]).app.request("/api/edge/redirects/yogastore");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { rules: [] } });
  });

  it("does not serve a draft map", async () => {
    const res = await appWith([row({ status: "draft" })]).app.request(
      "/api/edge/redirects/yogastore",
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { rules: [] } });
  });

  it("serves the published map, which is what the edge caches", async () => {
    const res = await appWith([row({ status: "published" })]).app.request(
      "/api/edge/redirects/yogastore",
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      data: { rules: [{ from: "/old", to: "/new", status: 301, enabled: true }] },
    });
  });

  it("refuses to serve a published row that no longer validates", async () => {
    // An open-redirect row that predates the gate is a producer bug; answering `{rules: []}` would hide it behind a
    // storefront that looks healthy.
    const tampered = row({
      status: "published",
      data: { rules: [{ from: "/old", to: "https://evil.example/", status: 301, enabled: true }] },
    });
    const res = await appWith([tampered]).app.request("/api/edge/redirects/yogastore");
    expect(res.status).toBe(502);
  });

  it("does not serve a published map for a tenant that is not publicly ready or has no default", async () => {
    const readiness: PublicSiteReadiness = {
      status: vi.fn(async () => ({ ready: false as const, reason: "no_default" as const })),
    };
    const { app, findByType } = appWith([row({ status: "published" })], readiness);

    const res = await app.request("/api/edge/redirects/yogastore");

    expect(res.status).toBe(404);
    expect(findByType).not.toHaveBeenCalled();
    expect(readiness.status).toHaveBeenCalledWith("org-1");
  });
});
