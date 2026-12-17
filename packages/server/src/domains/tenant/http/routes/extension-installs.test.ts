import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ConflictError } from "../../../../kernel/errors/domain-error";
import { createCursorCodec } from "../../../../kernel/http/pagination";
import { UnknownExtensionError } from "../../extension-install-service";
import { registerExtensionInstallRoutes } from "./extension-installs";

const { denyUnlessMock } = vi.hoisted(() => ({ denyUnlessMock: vi.fn() }));

vi.mock("../../../auth/http/middleware", () => ({ denyUnless: denyUnlessMock }));

const TEST_CURSOR_CODEC = createCursorCodec({
  keys: [{ version: "test", secret: "44".repeat(32) }],
});

function installs(overrides: Record<string, unknown> = {}) {
  return {
    codec: () => TEST_CURSOR_CODEC,
    list: vi.fn(async () => []),
    enabledNames: vi.fn(async () => []),
    setEnabled: vi.fn(
      async (input: { name: string; enabled: boolean; expectedRevision: number | null }) => ({
        orgId: "org-1",
        name: input.name,
        version: "1",
        enabled: input.enabled,
        config: {},
        revision: (input.expectedRevision ?? 0) + 1,
        installedAt: new Date(),
        updatedAt: new Date(),
        updatedBy: "admin-1",
      }),
    ),
    ...overrides,
  };
}

function app(service: ReturnType<typeof installs>) {
  const routes = new Hono();
  routes.use("*", async (c, next) => {
    c.set("orgId", "org-1");
    c.set("userId", "admin-1");
    await next();
  });
  registerExtensionInstallRoutes(routes, { installs: service as never });
  return routes;
}

describe("extension install routes (EXT-04)", () => {
  beforeEach(() => {
    denyUnlessMock.mockReset();
    denyUnlessMock.mockResolvedValue(undefined);
  });

  it("enables an extension and returns the new revision", async () => {
    const service = installs();

    const response = await app(service).request("/commerce/enable", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ expectedRevision: 2 }),
    });

    expect(response.status).toBe(200);
    expect(service.setEnabled).toHaveBeenCalledWith({
      orgId: "org-1",
      name: "commerce",
      enabled: true,
      expectedRevision: 2,
      actor: "admin-1",
    });
    expect(await response.json()).toMatchObject({ data: { install: { revision: 3 } } });
  });

  it("answers 409 when the caller's revision is stale", async () => {
    const service = installs({
      setEnabled: vi.fn(async () => {
        throw new ConflictError("stale", {});
      }),
    });

    const response = await app(service).request("/commerce/disable", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ expectedRevision: 1 }),
    });

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "revision_conflict" });
  });

  it("answers 400 for an unknown extension", async () => {
    const service = installs({
      setEnabled: vi.fn(async () => {
        throw new UnknownExtensionError(["marketing"]);
      }),
    });

    const response = await app(service).request("/marketing/enable", { method: "POST" });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "unknown_extension" });
  });

  it("lists installs", async () => {
    const service = installs({
      list: vi.fn(async () => ({
        items: [
          {
            orgId: "org-1",
            name: "commerce",
            version: "1",
            enabled: true,
            config: {},
            revision: 1,
            installedAt: new Date("2026-12-01T00:00:00.000Z"),
            updatedAt: new Date("2026-12-01T00:00:00.000Z"),
            updatedBy: "admin-1",
          },
        ],
        nextCursor: null,
      })),
    });

    const response = await app(service).request("/");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ data: { items: [{ name: "commerce" }] } });
  });
});
