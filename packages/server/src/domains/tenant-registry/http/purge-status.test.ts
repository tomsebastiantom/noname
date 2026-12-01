import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import type { TenantDirectoryService } from "../ports";
import { createTenantDirectoryRoutes, type PurgeStatusView } from "./api";

/**
 * SRV-ID-07: an operator can tell the three purge situations apart.
 *
 * The first version answered `null` for both "no purge started" and "this tenant is gone", and since a finished purge deletes the row it
 * answered `null` forever — so a completed purge looked identical to a tenant that never existed. The status now says which of the three it
 * is: a row with its state, a row removed by a purge (proved by the platform audit), or nothing at all (404).
 */
const service = {
  get: vi.fn(async () => null),
  list: vi.fn(async () => []),
} as unknown as TenantDirectoryService;

vi.mock("../../auth/http/middleware", async () => {
  const actual = await vi.importActual<typeof import("../../auth/http/middleware")>(
    "../../auth/http/middleware",
  );
  return {
    ...actual,
    requirePlatformOperator: vi.fn(async () => ({
      userId: "operator-1",
      orgId: "platform",
      permissions: ["releases:platform_read", "releases:platform_write"],
    })),
  };
});

const stuck = {
  steps: { documents: "done", idp: "failed", provisioning: "pending", directory: "pending" },
  startedAt: "2026-12-01T12:00:00.000Z",
  updatedAt: "2026-12-01T12:05:00.000Z",
  lastError: "ZITADEL is down",
};

function app(deps: {
  purge?: unknown;
  purgeStatus?: (input: { orgId: string }) => Promise<PurgeStatusView>;
}) {
  const root = new Hono();
  root.route(
    "/api/platform/tenants",
    createTenantDirectoryRoutes(service, {
      ...(deps.purge ? { purge: deps.purge as never } : {}),
      ...(deps.purgeStatus ? { purgeStatus: deps.purgeStatus } : {}),
    }),
  );
  return root;
}

describe("purge status surface", () => {
  it("reports a stuck purge with the step and its error", async () => {
    const response = await app({
      purgeStatus: async () => ({ tenant: "present", state: stuck }),
    }).request("/api/platform/tenants/org-1/purge");

    expect(response.status).toBe(200);
    const body = (await response.json()) as { data: { tenant: string; state: typeof stuck } };
    expect(body.data.tenant).toBe("present");
    expect(body.data.state.steps.idp).toBe("failed");
    expect(body.data.state.lastError).toBe("ZITADEL is down");
  });

  it("reports a purged tenant as purged rather than absent", async () => {
    const response = await app({
      purgeStatus: async () => ({ tenant: "purged", state: null }),
    }).request("/api/platform/tenants/org-1/purge");

    expect(response.status).toBe(200);
    expect((await response.json()) as { data: { tenant: string } }).toMatchObject({
      data: { tenant: "purged" },
    });
  });

  it("answers 404 when there is no record at all", async () => {
    const response = await app({
      purgeStatus: async () => ({ tenant: "unknown", state: null }),
    }).request("/api/platform/tenants/org-1/purge");

    expect(response.status).toBe(404);
  });

  it("returns the state from the command so a caller can tell finished from started", async () => {
    const purge = vi.fn(async () => ({ purged: false, state: stuck }));
    const response = await app({ purge }).request("/api/platform/tenants/org-1/purge", {
      method: "POST",
    });

    expect(response.status).toBe(200);
    const body = (await response.json()) as { data: { purged: boolean; state: unknown } };
    expect(body.data.purged).toBe(false);
    expect(body.data.state).not.toBeNull();
  });
});
