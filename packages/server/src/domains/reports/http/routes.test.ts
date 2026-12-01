import { PERMISSIONS } from "@noname/auth";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../auth/http/middleware", () => ({
  requireHumanPermission: vi.fn(),
}));

import { requireHumanPermission } from "../../auth/http/middleware";
import { createReportsRoutes } from "./routes";

const actor = {
  userId: "user-1",
  userToken: "token",
  permissions: [PERMISSIONS.REPORTS_EXPORT, PERMISSIONS.CONTENT_DRAFT_WRITE],
};

function app() {
  const exportRow = {
    id: "export-1",
    orgId: "org-1",
    dataset: "forms.submissions",
    spec: {
      dataset: "forms.submissions",
      filters: {},
      range: {},
      columns: ["id", "submittedAt"],
      timezone: "UTC",
    },
    status: "ready" as const,
    rowCount: 3,
    checksumSha256: "a".repeat(64),
    storageKey: "reports/org-1/export-1.csv",
    createdBy: "user-1",
    idempotencyKey: null,
    createdAt: new Date("2026-11-30T10:00:00.000Z"),
    deletedAt: null,
    workflowRunId: null,
  };
  const service = {
    createExport: vi.fn(async () => exportRow),
    downloadLink: vi.fn(async () => ({ url: "/api/reports/download/tok", expiresAt: new Date() })),
  };
  const routes = createReportsRoutes(service as never);
  const instance = new Hono();
  instance.use("*", async (c, next) => {
    c.set("orgId", "org-1");
    await next();
  });
  instance.route("/reports", routes);
  return { instance, service };
}

beforeEach(() => {
  vi.mocked(requireHumanPermission).mockResolvedValue(actor as never);
});

describe("report exports permissions", () => {
  it("passes the actor's permissions to the service, which owns the dataset check", async () => {
    const { instance, service } = app();

    const res = await instance.request("/reports/exports", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ dataset: "forms.submissions" }),
    });

    expect(res.status).toBe(201);
    expect(service.createExport).toHaveBeenCalledWith(
      "org-1",
      "user-1",
      expect.objectContaining({ dataset: "forms.submissions" }),
      actor.permissions,
    );
  });

  it("never publishes the object-store key", async () => {
    // Before this the route returned the repository DTO, which carries `storageKey`: tenants could read where their file lives.
    const { instance } = app();

    const res = await instance.request("/reports/exports", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ dataset: "forms.submissions" }),
    });
    const payload = (await res.json()) as { data?: Record<string, unknown> };

    expect(res.status).toBe(201);
    expect(payload.data).not.toHaveProperty("storageKey");
    expect(payload.data?.dataset).toBe("forms.submissions");
  });

  it("rejects a request without a dataset", async () => {
    const { instance, service } = app();

    const res = await instance.request("/reports/exports", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });

    expect(res.status).toBe(400);
    expect(service.createExport).not.toHaveBeenCalled();
  });

  it("passes the actor's permissions when minting a download link", async () => {
    const { instance, service } = app();

    const res = await instance.request("/reports/exports/export-1/link");
    expect(res.status).toBe(200);
    expect(service.downloadLink).toHaveBeenCalledWith("org-1", "export-1", actor.permissions);
  });
});
