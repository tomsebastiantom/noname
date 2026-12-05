import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ProvisioningService } from "../ports";
import { createTenantProvisioningRoutes } from "./api";

/**
 * Creation must not accept a slug the settings write will refuse.
 *
 * The old local regex here was a second spelling of the shape rule (it allowed `a--b`), and it never
 * checked the reserved vocabulary at all — so `admin` could be provisioned and then fail to save. The
 * route now applies the shared shape rule and the shared reservation check.
 */
const { requirePlatformOperatorMock } = vi.hoisted(() => ({
  requirePlatformOperatorMock: vi.fn(),
}));

vi.mock("../../../auth/http/middleware", async () => {
  const actual = await vi.importActual<typeof import("../../../auth/http/middleware")>(
    "../../../auth/http/middleware",
  );
  return { ...actual, requirePlatformOperator: requirePlatformOperatorMock };
});

function app() {
  const start = vi.fn(async () => ({
    record: { orgId: "org-1", state: "provisioning", steps: [] },
    created: true,
  }));
  const provisioning = { start } as unknown as ProvisioningService;
  const root = new Hono();
  root.route(
    "/api/platform/tenants",
    createTenantProvisioningRoutes(provisioning, async () => undefined),
  );
  return { root, start };
}

function post(root: Hono, body: unknown) {
  return root.request("/api/platform/tenants", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("tenant provisioning slug rules", () => {
  beforeEach(() => {
    requirePlatformOperatorMock.mockReset();
    requirePlatformOperatorMock.mockResolvedValue({
      userId: "operator-1",
      roles: ["platform_operator"],
      permissions: ["releases:platform_write"],
    });
  });

  it.each([
    ["admin", "a reserved infrastructure label"],
    ["www", "a reserved infrastructure label"],
    ["a--b", "not the shared shape rule"],
    ["platform", "the operator console"],
  ])("refuses %s (%s) instead of creating a tenant that cannot save", async (slug) => {
    const { root, start } = app();

    const response = await post(root, { slug, idempotencyKey: "idem-12345678" });

    expect(response.status).toBe(400);
    expect(start).not.toHaveBeenCalled();
  });

  it("still creates an ordinary tenant", async () => {
    const { root, start } = app();

    const response = await post(root, { slug: "yogastore", idempotencyKey: "idem-12345678" });

    expect(response.status).toBe(202);
    expect(start).toHaveBeenCalledWith({
      slug: "yogastore",
      idempotencyKey: "idem-12345678",
      requestedBy: "operator-1",
    });
  });
});
