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

const EMAIL_REQUEST = {
  recipient: "owner@example.com",
  subject: "Test email from your site",
  body: "This is a test message from the site email settings.",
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

    const response = await postEmail(EMAIL_REQUEST);
    const result = await data(response);

    expect(response.status).toBe(200);
    expect(commsTestEmailResultSchema.safeParse(result).success).toBe(true);
    expect(result).toMatchObject({ status: "sent", lastVerifiedResult: "sent" });
    expect(service.sendTestEmail).toHaveBeenCalledWith("org-1", EMAIL_REQUEST);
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

    const response = await postEmail(EMAIL_REQUEST);
    const result = await data(response);

    expect(response.status).toBe(200);
    expect(result).toEqual({
      status: "failed",
      provider: "resend",
      error: "Resend send failed (401)",
    });
  });

  it("passes deterministic failure reasons and unconfirmed outcomes through the contract", async () => {
    service.sendTestEmail.mockResolvedValueOnce({ status: "failed", reason: "no_credentials" });

    const failed = await data(await postEmail(EMAIL_REQUEST));
    expect(failed).toEqual({ status: "failed", reason: "no_credentials" });

    service.sendTestEmail.mockResolvedValueOnce({
      status: "unconfirmed",
      provider: "resend",
      messageId: "msg-1",
      reason: "verification_not_saved",
    });
    const unconfirmed = await data(await postEmail(EMAIL_REQUEST));
    expect(unconfirmed).toEqual({
      status: "unconfirmed",
      provider: "resend",
      messageId: "msg-1",
      reason: "verification_not_saved",
    });
  });

  it("rejects a missing recipient before calling the service", async () => {
    const response = await postEmail({ subject: EMAIL_REQUEST.subject, body: EMAIL_REQUEST.body });
    const payload = (await response.json()) as { code?: string };

    expect(response.status).toBe(400);
    expect(payload.code).toBe("VALIDATION_ERROR");
    expect(service.sendTestEmail).not.toHaveBeenCalled();
  });

  it("rejects an invalid recipient before calling the service", async () => {
    const response = await postEmail({
      ...EMAIL_REQUEST,
      recipient: "not-an-email",
    });
    const payload = (await response.json()) as { code?: string };

    expect(response.status).toBe(400);
    expect(payload.code).toBe("VALIDATION_ERROR");
    expect(service.sendTestEmail).not.toHaveBeenCalled();
  });

  it("rejects a missing subject or body before calling the service", async () => {
    const missingSubject = await postEmail({
      recipient: EMAIL_REQUEST.recipient,
      body: EMAIL_REQUEST.body,
    });
    const missingBody = await postEmail({
      recipient: EMAIL_REQUEST.recipient,
      subject: EMAIL_REQUEST.subject,
    });

    expect(missingSubject.status).toBe(400);
    expect(missingBody.status).toBe(400);
    expect(service.sendTestEmail).not.toHaveBeenCalled();
  });

  it("refuses a caller without integrations:manage", async () => {
    authMock.requireHumanPermission.mockResolvedValueOnce(
      Response.json({ error: "Forbidden" }, { status: 403 }),
    );

    const response = await postEmail(EMAIL_REQUEST);

    expect(response.status).toBe(403);
    expect(service.sendTestEmail).not.toHaveBeenCalled();
  });
});
