import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import type { TenantDirectoryService } from "../ports";
import { createTenantDirectoryRoutes } from "./api";

/**
 * SRV-ID-07: an operator can see where a purge stopped.
 *
 * The command endpoint now returns the recorded state as well as `purged`, and the read endpoint exposes it on its own — the difference the
 * old `{ purged: boolean }` could not express ("finished" versus "started, resume me"). The saga's behaviour is tested in `purge-saga.test.ts`;
 * this file pins the surface.
 */
const service = {
  get: vi.fn(async () => null),
  list: vi.fn(async () => []),
} as unknown as TenantDirectoryService;

/** `requirePlatformOperator` reads the session; a stub middleware supplies an operator with both permissions. */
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

function app(overrides: { purge?: unknown; purgeStatus?: unknown } = {}) {
  const root = new Hono();
  root.route(
    "/api/platform/tenants",
    createTenantDirectoryRoutes(
      service,
      undefined,
      undefined,
      undefined,
      (overrides.purge as never) ?? undefined,
      (overrides.purgeStatus as never) ?? undefined,
      undefined,
      undefined,
    ),
  );
  return root;
}

describe("purge status surface", () => {
  it("reports a stuck purge with the step and its error", async () => {
    const status = {
      steps: { documents: "done", idp: "failed", provisioning: "pending", directory: "pending" },
      startedAt: "2026-12-01T12:00:00.000Z",
      updatedAt: "2026-12-01T12:05:00.000Z",
      lastError: "ZITADEL is down",
    };
    const response = await app({ purgeStatus: vi.fn(async () => status) }).request(
      "/api/platform/tenants/org-1/purge",
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as { data: typeof status };
    expect(body.data.steps.idp).toBe("failed");
    expect(body.data.lastError).toBe("ZITADEL is down");
  });

  it("returns null when no purge has started", async () => {
    const response = await app({ purgeStatus: vi.fn(async () => null) }).request(
      "/api/platform/tenants/org-1/purge",
    );

    expect(response.status).toBe(200);
    expect((await response.json()) as { data: unknown }).toMatchObject({ data: null });
  });

  it("returns the state from the command so a caller can tell finished from started", async () => {
    const purge = vi.fn(async () => ({
      purged: false,
      state: {
        steps: { documents: "done", idp: "failed", provisioning: "pending", directory: "pending" },
        startedAt: "2026-12-01T12:00:00.000Z",
        updatedAt: "2026-12-01T12:05:00.000Z",
        lastError: "ZITADEL is down",
      },
    }));

    const response = await app({ purge }).request("/api/platform/tenants/org-1/purge", {
      method: "POST",
    });

    expect(response.status).toBe(200);
    const body = (await response.json()) as { data: { purged: boolean; state: unknown } };
    expect(body.data.purged).toBe(false);
    expect(body.data.state).not.toBeNull();
  });
});
