import { PERMISSIONS } from "@noname/auth";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DomainError } from "../../../../kernel/errors/domain-error";
import { createCursorCodec } from "../../../../kernel/http/pagination";

vi.mock("../../../../kernel/auth/http/platform-guard", () => ({
  requirePlatformOperator: vi.fn(),
}));

import { requirePlatformOperator } from "../../../auth/http/middleware";
import { createPlatformAccessRoutes } from "./api";

function app() {
  const record = vi.fn(async (_input: { actorType: string; actorId: string }) => ({ id: "ev-1" }));
  const routes = createPlatformAccessRoutes({
    evidence: {} as never,
    record: record as never,
    liveGrants: async () => [],
  });
  const instance = new Hono();
  instance.route("/credentials", routes);
  return { instance, record };
}

const body = {
  action: "platform.credential.granted",
  accountId: "sa-1",
  role: "platform_operator",
};

beforeEach(() => {
  vi.mocked(requirePlatformOperator).mockResolvedValue({
    userId: "provisioner-1",
    roles: ["platform_operator"],
    permissions: [PERMISSIONS.RELEASES_PLATFORM_WRITE, PERMISSIONS.PLATFORM_AUDIT_READ],
  });
});

describe("credential events route", () => {
  it("attributes a normal change to the calling operator", async () => {
    const { instance, record } = app();
    const response = await instance.request("/credentials/events", {
      method: "POST",
      body: JSON.stringify(body),
    });

    expect(response.status).toBe(200);
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({ actorType: "service", actorId: "provisioner-1" }),
    );
  });

  it("allows an explicit system attribution for bootstrap", async () => {
    const { instance, record } = app();
    await instance.request("/credentials/events", {
      method: "POST",
      body: JSON.stringify({ ...body, actorType: "system", reason: "bootstrap" }),
    });

    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({ actorType: "system", actorId: "system", reason: "bootstrap" }),
    );
  });

  it("ignores an attempt to claim a service actor", async () => {
    const { instance, record } = app();
    // The schema only accepts `system`; a `service` claim fails validation rather than impersonating an operator.
    const response = await instance.request("/credentials/events", {
      method: "POST",
      body: JSON.stringify({ ...body, actorType: "service" }),
    });

    expect(response.status).toBe(400);
    expect(record).not.toHaveBeenCalled();
  });

  it("rejects a caller without platform write permission", async () => {
    vi.mocked(requirePlatformOperator).mockResolvedValue({
      userId: "reader",
      roles: [],
      permissions: [PERMISSIONS.PLATFORM_AUDIT_READ],
    });
    const { instance } = app();
    const response = await instance.request("/credentials/events", {
      method: "POST",
      body: JSON.stringify(body),
    });
    expect(response.status).toBe(403);
  });
});

describe("credential reconcile route", () => {
  const CODEC = createCursorCodec({ keys: [{ version: "test", secret: "44".repeat(32) }] });

  function reconcileApp(liveGrants: Array<{ accountId: string; role: string }>) {
    const listAuditAcrossPage = vi.fn(async () => ({
      items: [
        {
          id: "ev-1",
          orgId: "platform-org",
          action: "platform.credential.granted",
          actorType: "service",
          actorId: "provisioner-1",
          subjectType: "platform.service_account",
          subjectId: "sa-1",
          recordedAt: new Date("2026-01-01T00:00:00.000Z"),
          metadata: { role: "platform_operator" },
        },
      ],
      nextCursor: null,
    }));
    const routes = createPlatformAccessRoutes({
      evidence: { listAuditAcrossPage } as never,
      record: vi.fn() as never,
      liveGrants: async () => liveGrants,
      cursorCodec: CODEC,
    });
    const instance = new Hono();
    instance.route("/credentials", routes);
    instance.onError((error, c) => {
      if (error instanceof DomainError) {
        return c.json(
          { error: error.message, code: error.code, details: error.details },
          error.httpStatus,
        );
      }
      throw error;
    });
    return { instance, listAuditAcrossPage };
  }

  it("returns a standard drift page with summary extras and no legacy diff arrays", async () => {
    process.env.PLATFORM_ORG_ID = "platform-org";
    const { instance } = reconcileApp([
      { accountId: "sa-1", role: "platform_operator" },
      { accountId: "sa-2", role: "platform_operator" },
      { accountId: "sa-3", role: "platform_operator" },
    ]);
    const firstRes = await instance.request("/credentials/reconcile?limit=1");
    expect(firstRes.status).toBe(200);
    const first = (await firstRes.json()) as { data: Record<string, unknown> };
    expect(Object.keys(first.data).sort()).toEqual([
      "clean",
      "items",
      "live",
      "nextCursor",
      "recorded",
      "subjectType",
    ]);
    expect(first.data).toMatchObject({
      live: 3,
      recorded: 1,
      clean: false,
      subjectType: "platform.service_account",
    });
    expect(first.data.items).toEqual([
      { kind: "unrecorded", grant: { accountId: "sa-2", role: "platform_operator" } },
    ]);
    expect(typeof first.data.nextCursor).toBe("string");

    const secondRes = await instance.request(
      `/credentials/reconcile?limit=5&cursor=${encodeURIComponent(String(first.data.nextCursor))}`,
    );
    expect(secondRes.status).toBe(200);
    const second = (await secondRes.json()) as { data: Record<string, unknown> };
    expect(second.data.items).toEqual([
      { kind: "unrecorded", grant: { accountId: "sa-3", role: "platform_operator" } },
    ]);
    expect(second.data.nextCursor).toBeNull();
    delete process.env.PLATFORM_ORG_ID;
  });

  it("refuses legacy offset and malformed cursors instead of clipping or falling back", async () => {
    process.env.PLATFORM_ORG_ID = "platform-org";
    const { instance, listAuditAcrossPage } = reconcileApp([]);
    const offset = await instance.request("/credentials/reconcile?offset=10");
    expect(offset.status).toBe(400);
    expect(listAuditAcrossPage).not.toHaveBeenCalled();

    const malformed = await instance.request("/credentials/reconcile?cursor=not-a-cursor");
    expect(malformed.status).toBe(400);
    expect(((await malformed.json()) as { code?: string }).code).toBe("INVALID_CURSOR");
    expect(listAuditAcrossPage).not.toHaveBeenCalled();
    delete process.env.PLATFORM_ORG_ID;
  });

  it("requires PLATFORM_AUDIT_READ before reading the IdP or audit log", async () => {
    vi.mocked(requirePlatformOperator).mockResolvedValue({
      userId: "writer",
      roles: [],
      permissions: [PERMISSIONS.RELEASES_PLATFORM_WRITE],
    });
    const { instance, listAuditAcrossPage } = reconcileApp([]);
    const response = await instance.request("/credentials/reconcile");
    expect(response.status).toBe(403);
    expect(listAuditAcrossPage).not.toHaveBeenCalled();
  });
});
