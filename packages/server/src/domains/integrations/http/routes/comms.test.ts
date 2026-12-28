import { PERMISSIONS } from "@noname/auth";
import { commsTestEmailResultSchema } from "@noname/contracts";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DomainError } from "../../../../kernel/errors/domain-error";
import { ORG_ID_KEY } from "../../../../platform/org";
import { registerIntegrationsCommsRoutes } from "./comms";

const authMock = vi.hoisted(() => ({
  requireHumanPermission: vi.fn(),
}));

vi.mock("../../../auth/http/middleware", () => ({
  requireHumanPermission: authMock.requireHumanPermission,
}));

function app(service: Record<string, unknown>) {
  const routes = new Hono();
  routes.use("*", async (c, next) => {
    c.set(ORG_ID_KEY, "org-1");
    await next();
  });
  registerIntegrationsCommsRoutes(routes, { service: service as never });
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

function postEmail(body: unknown): Promise<Response> {
  return app({
    sendTestEmail: service.sendTestEmail,
  }).request("/org-1/comms/test-email", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

const service = {
  sendTestEmail: vi.fn(),
};

beforeEach(() => {
  service.sendTestEmail.mockReset();
  authMock.requireHumanPermission.mockReset();
  authMock.requireHumanPermission.mockResolvedValue({
    userId: "user-1",
    userToken: "token",
    permissions: [PERMISSIONS.INTEGRATIONS_MANAGE],
  });
});

describe("POST /api/integrations/:orgId/comms/test-email", () => {
  it("reuses integrations:manage and returns the truthful result without a key", async () => {
    service.sendTestEmail.mockResolvedValueOnce({
      status: "sent",
      provider: "resend",
      messageId: "msg-1",
      lastVerifiedAt: "2026-12-27T12:00:00.000Z",
      lastVerifiedResult: "sent",
    });

    const response = await postEmail({ recipient: "owner@example.com" });
    const result = await data(response);

    expect(response.status).toBe(200);
    expect(commsTestEmailResultSchema.safeParse(result).success).toBe(true);
    expect(result).toMatchObject({ status: "sent", lastVerifiedResult: "sent" });
    expect(service.sendTestEmail).toHaveBeenCalledWith("org-1", "owner@example.com");
    expect(authMock.requireHumanPermission).toHaveBeenCalledWith(
      expect.anything(),
      PERMISSIONS.INTEGRATIONS_MANAGE,
    );
    expect(JSON.stringify(result)).not.toMatch(/apiKey|secret/i);
  });

  it("returns a provider failure as a failed result", async () => {
    service.sendTestEmail.mockResolvedValueOnce({
      status: "failed",
      provider: "resend",
      error: "Resend send failed (401)",
    });

    const response = await postEmail({ recipient: "owner@example.com" });
    const result = await data(response);

    expect(response.status).toBe(200);
    expect(result).toEqual({
      status: "failed",
      provider: "resend",
      error: "Resend send failed (401)",
    });
  });

  it("rejects a missing recipient before calling the service", async () => {
    const response = await postEmail({});
    const payload = (await response.json()) as { code?: string };

    expect(response.status).toBe(400);
    expect(payload.code).toBe("VALIDATION_ERROR");
    expect(service.sendTestEmail).not.toHaveBeenCalled();
  });

  it("rejects an invalid recipient before calling the service", async () => {
    const response = await postEmail({ recipient: "not-an-email" });
    const payload = (await response.json()) as { code?: string };

    expect(response.status).toBe(400);
    expect(payload.code).toBe("VALIDATION_ERROR");
    expect(service.sendTestEmail).not.toHaveBeenCalled();
  });

  it("refuses a caller without integrations:manage", async () => {
    authMock.requireHumanPermission.mockResolvedValueOnce(
      Response.json({ error: "Forbidden" }, { status: 403 }),
    );

    const response = await postEmail({ recipient: "owner@example.com" });

    expect(response.status).toBe(403);
    expect(service.sendTestEmail).not.toHaveBeenCalled();
  });
});
