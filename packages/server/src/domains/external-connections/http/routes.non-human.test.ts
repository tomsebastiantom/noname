import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../auth/http/middleware", () => ({
  requireAuthenticatedActor: async () => ({
    type: "agent",
    agentId: "agent-1",
    agentSlug: "site_builder",
    onBehalfOf: "user-1",
    orgId: "org-1",
    permissions: [],
  }),
}));

import type { ExternalConnectionService } from "../service";
import { registerExternalConnectionRoutes } from "./routes";

describe("external connection management is user-only", () => {
  it("refuses an agent credential before it can manage a connection", async () => {
    let touched = false;
    const service: ExternalConnectionService = {
      async create() {
        touched = true;
        throw new Error("service must not be called");
      },
      async list() {
        touched = true;
        return [];
      },
      async revoke() {
        touched = true;
        return null;
      },
      async replaceGrants() {
        touched = true;
        return null;
      },
      async resolve() {
        return null;
      },
    };
    const app = new Hono();
    app.use("*", async (c, next) => {
      c.set("orgId", "org-1");
      await next();
    });
    registerExternalConnectionRoutes(app, {
      service,
      membership: async () => true,
    });
    const create = await app.request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ label: "agent" }),
    });
    expect(create.status).toBe(403);
    const list = await app.request("/");
    expect(list.status).toBe(403);
    expect(touched).toBe(false);
  });
});
