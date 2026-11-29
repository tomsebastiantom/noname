import { PERMISSIONS } from "@noname/auth";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../auth/http/middleware", () => ({
  requireHumanPermission: vi.fn(),
}));

import { requireHumanPermission } from "../../auth/http/middleware";
import { createReportsRoutes } from "./routes";

const actor = { userId: "user-1", permissions: [], roles: ["admin"] };

function app() {
  const service = {
    datasetPermission: vi.fn(() => PERMISSIONS.CONTENT_DRAFT_WRITE),
    createExport: vi.fn(async () => ({ id: "export-1" })),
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

describe("report exports dataset permission", () => {
  it("checks the dataset's own permission in addition to REPORTS_EXPORT", async () => {
    const { instance, service } = app();

    const res = await instance.request("/reports/exports", {
      method: "POST",
      headers: { "content-type": "application/json", "x-org-id": "org-1" },
      body: JSON.stringify({ dataset: "forms.submissions" }),
    });

    expect(res.status).toBe(201);
    const permissions = vi.mocked(requireHumanPermission).mock.calls.map((call) => call[1]);
    expect(permissions).toEqual([PERMISSIONS.REPORTS_EXPORT, PERMISSIONS.CONTENT_DRAFT_WRITE]);
    expect(service.createExport).toHaveBeenCalled();
  });

  it("refuses the export when the caller lacks the dataset permission", async () => {
    const { instance, service } = app();
    vi.mocked(requireHumanPermission).mockImplementation(async (_c, permission) =>
      permission === PERMISSIONS.CONTENT_DRAFT_WRITE
        ? (new Response("denied", { status: 403 }) as never)
        : (actor as never),
    );

    const res = await instance.request("/reports/exports", {
      method: "POST",
      headers: { "content-type": "application/json", "x-org-id": "org-1" },
      body: JSON.stringify({ dataset: "forms.submissions" }),
    });

    expect(res.status).toBe(403);
    expect(service.createExport).not.toHaveBeenCalled();
  });

  it("rejects an unknown dataset before running anything", async () => {
    const { instance, service } = app();
    service.datasetPermission.mockReturnValue(null as never);

    const res = await instance.request("/reports/exports", {
      method: "POST",
      headers: { "content-type": "application/json", "x-org-id": "org-1" },
      body: JSON.stringify({ dataset: "nope" }),
    });

    expect(res.status).toBe(400);
    expect(service.createExport).not.toHaveBeenCalled();
  });
});
