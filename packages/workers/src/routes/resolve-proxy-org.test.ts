import { describe, expect, it, vi } from "vitest";
import * as slug from "../resolve-slug";
import { resolveProxyOrg } from "./resolve-proxy-org";

describe("resolveProxyOrg", () => {
  const env = {} as Parameters<typeof resolveProxyOrg>[0];

  it("prefers path slug over JWT org", async () => {
    vi.spyOn(slug, "resolveSite").mockResolvedValue({
      kind: "found",
      orgId: "tenant-from-path",
      servable: true,
    });
    const resolution = await resolveProxyOrg(
      env,
      "/api/auth/yogastore/config",
      "yogastore.localhost:5173",
      "zitadel-org-wrong",
      undefined,
    );
    expect(resolution).toEqual({ kind: "resolved", orgId: "tenant-from-path" });
    vi.restoreAllMocks();
  });

  it("prefers Host slug over JWT org for slug-less routes", async () => {
    vi.spyOn(slug, "resolveSite").mockResolvedValue({
      kind: "found",
      orgId: "tenant-from-host",
      servable: true,
    });
    const resolution = await resolveProxyOrg(
      env,
      "/api/documents/content-types",
      "yogastore.localhost:5173",
      "zitadel-org-wrong",
      undefined,
    );
    expect(resolution).toEqual({ kind: "resolved", orgId: "tenant-from-host" });
    vi.restoreAllMocks();
  });

  it("falls back to JWT org when host/path missing", async () => {
    vi.spyOn(slug, "resolveSite").mockResolvedValue({ kind: "missing" });
    const resolution = await resolveProxyOrg(
      env,
      "/api/documents/content-types",
      "localhost:5173",
      "jwt-org-id",
      undefined,
    );
    expect(resolution).toEqual({ kind: "resolved", orgId: "jwt-org-id" });
    vi.restoreAllMocks();
  });

  it("reports an origin outage as unavailable, not as a missing tenant", async () => {
    vi.spyOn(slug, "resolveSite").mockResolvedValue({
      kind: "unavailable",
      failure: { code: "origin_unavailable", retryAfterSeconds: 15, detail: "HTTP 503" },
    });
    const resolution = await resolveProxyOrg(
      env,
      "/api/documents/content-types",
      "yogastore.localhost:5173",
      "jwt-org-id",
      undefined,
    );
    // The JWT org must not paper over an outage: the tenant is real, the origin is not reachable.
    expect(resolution).toEqual({ kind: "unavailable", retryAfterSeconds: 15 });
    vi.restoreAllMocks();
  });

  it("reports a missing tenant when nothing resolves", async () => {
    vi.spyOn(slug, "resolveSite").mockResolvedValue({ kind: "missing" });
    const resolution = await resolveProxyOrg(
      env,
      "/api/documents/content-types",
      "localhost:5173",
      undefined,
      undefined,
    );
    expect(resolution).toEqual({ kind: "missing" });
    vi.restoreAllMocks();
  });

  it("keeps resolving the org for a tenant that is not publicly ready (proxy/admin keep working)", async () => {
    // Readiness gates public HTML, never org resolution: the admin API on a provisioning tenant must
    // still reach the origin through the proxy.
    vi.spyOn(slug, "resolveSite").mockResolvedValue({
      kind: "found",
      orgId: "tenant-not-ready",
      servable: false,
    });
    const resolution = await resolveProxyOrg(
      env,
      "/api/documents/content-types",
      "yogastore.localhost:5173",
      "zitadel-org-wrong",
      undefined,
    );
    expect(resolution).toEqual({ kind: "resolved", orgId: "tenant-not-ready" });
    vi.restoreAllMocks();
  });
});
