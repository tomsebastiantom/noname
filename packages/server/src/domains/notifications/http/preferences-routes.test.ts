import { notificationRouteTable } from "@noname/contracts";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { DomainError } from "../../../platform/domain-error";
import { createNotificationsRoutes } from "./api";

/**
 * Route-level contract tests for notification preferences (CON-01).
 *
 * Only the drift case fails on the parent commit — the valid fixture passes there too. What changed is that a *wrong* shape is now
 * rejected; the first case is a regression guard, and this comment says so rather than over-claiming (the review caught the same
 * over-claim in the schedules test).
 */
// Partial mock: the module exports several guards, and replacing the whole module breaks the ones this router imports indirectly.
vi.mock("../../auth/http/middleware", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../auth/http/middleware")>();
  return {
    ...actual,
    requirePermission: vi.fn(async () => ({ userId: "user-1", permissions: [] })),
    requireHumanPermission: vi.fn(async () => ({ userId: "user-1", permissions: [] })),
    requireAuthenticatedUser: vi.fn(async () => ({ userId: "user-1", permissions: [] })),
  };
});

const PREFS = {
  channels: { email: true, sms: false, push: true, in_app: true },
  categories: { marketing: false, operational: true },
};

function app(service: Record<string, unknown>) {
  const routes = createNotificationsRoutes(service as never);
  const instance = new Hono();
  instance.use("*", async (c, next) => {
    c.set("orgId", "org-1");
    await next();
  });
  instance.route("/notifications", routes);
  instance.onError((error, c) => {
    if (error instanceof DomainError) {
      return c.json({ error: error.message, code: error.code }, error.httpStatus);
    }
    throw error;
  });
  return instance;
}

async function data(response: Response): Promise<unknown> {
  return ((await response.json()) as { data: unknown }).data;
}

describe("notification preference routes satisfy their descriptors", () => {
  it("answers GET with the preferences shape", async () => {
    const routes = app({ getPreferences: vi.fn(async () => PREFS) });

    const response = await routes.request("/notifications/preferences");

    expect(response.status).toBe(200);
    expect(
      notificationRouteTable.getPreferences.response.safeParse(await data(response)).success,
    ).toBe(true);
  });

  it("rejects a preferences object missing a channel", async () => {
    // The parent returned this unvalidated; the client treated the missing channel as disabled.
    const routes = app({
      getPreferences: vi.fn(async () => ({
        ...PREFS,
        channels: { email: true, push: true, in_app: true },
      })),
    });

    const response = await routes.request("/notifications/preferences");
    const payload = (await response.json()) as { code?: string };

    expect(response.status).toBe(500);
    expect(payload.code).toBe("CONTRACT_VIOLATION");
  });
});
