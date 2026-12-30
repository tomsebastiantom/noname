import { PERMISSIONS, zitadelProjectRolesClaimKey } from "@noname/auth";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { orgMiddleware } from "../../../platform/org";
import { installTestJwks, signTestToken } from "../../auth/testing/test-tokens";
import { createObservabilityErrorRoutes } from "./api";

vi.mock("../../../kernel/runtime/zitadel-project-id", () => ({
  zitadelProjectIdOrNull: vi.fn(() => "proj-123"),
}));

installTestJwks();

const adminToken = signTestToken({
  sub: "user-admin",
  [zitadelProjectRolesClaimKey("proj-123")]: { admin: { "org-1": "Tenant One" } },
});

const editorToken = signTestToken({
  sub: "user-editor",
  [zitadelProjectRolesClaimKey("proj-123")]: { editor: { "org-1": "Tenant One" } },
});

const ISSUE_ID = "a".repeat(64);
const ISSUE = {
  issueId: ISSUE_ID,
  status: "open" as const,
  snoozedUntil: null,
  title: "Payment failed",
  type: "unhandled",
  route: "/checkout",
  service: "web",
  firstSeen: "2026-12-01T10:00:00.000Z",
  lastSeen: "2026-12-01T11:00:00.000Z",
  firstRelease: "r1",
  lastRelease: "r2",
  occurrenceCount: 1,
  sessionCount: 1,
};

function testApp(service: Record<string, unknown>) {
  const app = new Hono();
  app.use("*", orgMiddleware);
  app.route("/api/observability", createObservabilityErrorRoutes(service as never));
  return app;
}

beforeEach(() => {
  vi.stubEnv("ZITADEL_PROJECT_ID", "proj-123");
});

describe("observability error route auth", () => {
  it("enforces analytics:view and the trusted org on list/detail/patch", async () => {
    const listIssues = vi.fn(async () => ({ items: [ISSUE], nextCursor: null }));
    const getIssue = vi.fn(async () => ({ issue: ISSUE, occurrences: [] }));
    const updateStatus = vi.fn(async () => ISSUE);
    const app = testApp({ listIssues, getIssue, updateStatus });

    const unauthenticated = await app.request("/api/observability/errors", {
      headers: { "x-org-id": "org-1" },
    });
    expect(unauthenticated.status).toBe(401);

    const editor = await app.request("/api/observability/errors", {
      headers: { Authorization: `Bearer ${editorToken}`, "x-org-id": "org-1" },
    });
    expect(editor.status).toBe(403);
    expect(listIssues).not.toHaveBeenCalled();

    const adminList = await app.request("/api/observability/errors?limit=5", {
      headers: { Authorization: `Bearer ${adminToken}`, "x-org-id": "org-1" },
    });
    expect(adminList.status).toBe(200);
    expect(listIssues).toHaveBeenCalledWith(expect.objectContaining({ orgId: "org-1" }), {
      limit: 5,
      position: null,
    });

    const adminDetail = await app.request(`/api/observability/errors/${ISSUE_ID}`, {
      headers: { Authorization: `Bearer ${adminToken}`, "x-org-id": "org-1" },
    });
    expect(adminDetail.status).toBe(200);
    expect(getIssue).toHaveBeenCalledWith("org-1", ISSUE_ID, {
      from: undefined,
      to: undefined,
      limit: 50,
    });

    const editorPatch = await app.request(`/api/observability/errors/${ISSUE_ID}`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${editorToken}`,
        "x-org-id": "org-1",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ status: "resolved" }),
    });
    expect(editorPatch.status).toBe(403);
    expect(updateStatus).not.toHaveBeenCalled();

    const adminPatch = await app.request(`/api/observability/errors/${ISSUE_ID}`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "x-org-id": "org-1",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ status: "resolved" }),
    });
    expect(adminPatch.status).toBe(200);
    expect(updateStatus).toHaveBeenCalledWith(
      "org-1",
      ISSUE_ID,
      { status: "resolved" },
      {
        from: undefined,
        to: undefined,
      },
    );
  });

  it("retains the analytics:view permission key", () => {
    expect(PERMISSIONS.ANALYTICS_VIEW).toBe("analytics:view");
  });
});
