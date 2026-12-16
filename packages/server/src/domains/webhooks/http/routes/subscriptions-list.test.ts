import { PERMISSIONS } from "@noname/auth";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { DomainError } from "../../../../kernel/errors/domain-error";
import { createCursorCodec } from "../../../../kernel/http/pagination";
import { ORG_ID_KEY } from "../../../../platform/org";
import { registerWebhookSubscriptionRoutes } from "./subscriptions";

vi.mock("../../../auth/http/middleware", () => ({
  requireHumanPermission: vi.fn(async () => ({
    userId: "user-1",
    userToken: "token",
    permissions: [PERMISSIONS.INTEGRATIONS_MANAGE],
  })),
}));

const CODEC = createCursorCodec({
  keys: [{ version: "test", secret: "pagination-test-secret-32-characters" }],
});

function app(service: Record<string, unknown>) {
  const routes = new Hono();
  routes.use("*", async (c, next) => {
    c.set(ORG_ID_KEY, "org-1");
    await next();
  });
  registerWebhookSubscriptionRoutes(routes, service as never, { cursorCodec: CODEC });
  routes.onError((error, c) => {
    if (error instanceof DomainError) {
      return c.json({ error: error.message, code: error.code }, error.httpStatus);
    }
    throw error;
  });
  return routes;
}

async function data(response: Response): Promise<unknown> {
  return ((await response.json()) as { data: unknown }).data;
}

describe("webhook list routes pagination", () => {
  it("returns the standard page envelope and passes the page request to the service", async () => {
    const service = {
      listSubscriptions: vi.fn(async () => ({ items: [], nextCursor: null })),
      listOutboundDeliveries: vi.fn(async () => ({ items: [], nextCursor: "next-token" })),
    };
    const routes = app(service);

    const subscriptions = await routes.request("/subscriptions?limit=5");
    const deliveries = await routes.request("/outbound/deliveries?limit=5");

    expect(subscriptions.status).toBe(200);
    expect(await data(subscriptions)).toEqual({ items: [], nextCursor: null });
    expect(deliveries.status).toBe(200);
    expect(await data(deliveries)).toEqual({ items: [], nextCursor: "next-token" });
    expect(service.listSubscriptions).toHaveBeenCalledWith("org-1", {
      limit: 5,
      position: null,
    });
    expect(service.listOutboundDeliveries).toHaveBeenCalledWith("org-1", {
      limit: 5,
      position: null,
    });
  });

  it("refuses legacy offset params, names invalid limits and refuses malformed cursors", async () => {
    const routes = app({
      listSubscriptions: vi.fn(async () => ({ items: [], nextCursor: null })),
      listOutboundDeliveries: vi.fn(async () => ({ items: [], nextCursor: null })),
    });
    const legacy = await routes.request("/subscriptions?offset=10");
    const invalidLimit = await routes.request("/outbound/deliveries?limit=0");
    const malformed = await routes.request("/outbound/deliveries?cursor=not-a-page-cursor");

    expect(legacy.status).toBe(400);
    expect(((await legacy.json()) as { code?: string }).code).toBe("VALIDATION_ERROR");
    expect(invalidLimit.status).toBe(400);
    expect(((await invalidLimit.json()) as { code?: string }).code).toBe("INVALID_PAGE_LIMIT");
    expect(malformed.status).toBe(400);
    expect(((await malformed.json()) as { code?: string }).code).toBe("INVALID_CURSOR");
  });
});
