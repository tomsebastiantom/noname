import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createWorkflowsRoutes } from "./api";

const { requireAuthMock } = vi.hoisted(() => ({ requireAuthMock: vi.fn() }));

vi.mock("../auth/guards", () => ({ requireAuthenticatedUser: requireAuthMock }));

function app() {
  const routes = new Hono();
  routes.route("/api/workflows", createWorkflowsRoutes());
  return routes;
}

const validDocument = {
  name: "order-thanks",
  trigger: { event: "order.paid" },
  steps: [
    { id: "wait", wait: { days: 2 } },
    { id: "ask", send: { trigger: "review.request", channel: "email" } },
  ],
};

describe("workflow contract routes (P0)", () => {
  beforeEach(() => {
    requireAuthMock.mockReset();
    requireAuthMock.mockResolvedValue({ userId: "user-1", userToken: "t", payload: {} });
  });

  it("rejects anonymous callers on both endpoints", async () => {
    requireAuthMock.mockResolvedValue(
      new Response(JSON.stringify({ error: "Authentication required" }), { status: 401 }),
    );

    const capabilities = await app().request("/api/workflows/capabilities");
    expect(capabilities.status).toBe(401);

    const validate = await app().request("/api/workflows/validate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ document: validDocument }),
    });
    expect(validate.status).toBe(401);
  });

  it("serves the capability manifest to the builder and the agent", async () => {
    const response = await app().request("/api/workflows/capabilities");
    expect(response.status).toBe(200);

    const body = (await response.json()) as {
      data: { version: string; steps: { type: string }[]; notYet: { feature: string }[] };
    };
    expect(body.data.version).toBe("1");
    expect(body.data.steps.map((step) => step.type)).toEqual([
      "send",
      "wait",
      "await",
      "resolve",
      "switch",
      "end",
    ]);
    expect(body.data.notYet.some((entry) => entry.feature === "task")).toBe(true);
  });

  it("returns a verdict, not a crash, for a valid document", async () => {
    const response = await app().request("/api/workflows/validate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ document: validDocument }),
    });

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      data: { valid: boolean; issues: unknown[]; document: { name: string } | null };
    };
    expect(body.data.valid).toBe(true);
    expect(body.data.issues).toEqual([]);
    expect(body.data.document?.name).toBe("order-thanks");
  });

  it("rejects an unknown step with the closest shape, on the publish path", async () => {
    const response = await app().request("/api/workflows/validate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        document: {
          name: "typo",
          trigger: { event: "order.paid" },
          steps: [{ id: "a", sned: { trigger: "review.request" } }],
        },
      }),
    });

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      data: { valid: boolean; issues: { code: string; closest?: string }[] };
    };
    expect(body.data.valid).toBe(false);
    expect(body.data.issues[0]?.code).toBe("unknown_step_type");
    expect(body.data.issues[0]?.closest).toBe("send");
  });

  it("honours the driver in validation", async () => {
    const response = await app().request("/api/workflows/validate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ document: validDocument, driver: "inline" }),
    });

    const body = (await response.json()) as {
      data: { valid: boolean; issues: { code: string }[] };
    };
    expect(body.data.valid).toBe(false);
    expect(body.data.issues.map((issue) => issue.code)).toContain("inline_driver_cannot_block");
  });

  it("rejects a malformed request body without reaching the validator", async () => {
    const response = await app().request("/api/workflows/validate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ driver: "not-a-driver" }),
    });

    expect(response.status).toBe(400);
  });
});
