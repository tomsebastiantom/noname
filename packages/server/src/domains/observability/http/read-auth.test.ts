import { PERMISSIONS, zitadelProjectRolesClaimKey } from "@noname/auth";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { orgMiddleware } from "../../../platform/org";
import { installTestJwks, signTestToken } from "../../auth/testing/test-tokens";
import { createObservabilityErrorService } from "../service";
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

const analystToken = signTestToken({
  sub: "user-analyst",
  [zitadelProjectRolesClaimKey("proj-123")]: { analyst: { "org-1": "Tenant One" } },
});

const traceViewerToken = signTestToken({
  sub: "user-trace-viewer",
  [zitadelProjectRolesClaimKey("proj-123")]: { trace_viewer: { "org-1": "Tenant One" } },
});

const replayViewerToken = signTestToken({
  sub: "user-replay-viewer",
  [zitadelProjectRolesClaimKey("proj-123")]: { replay_viewer: { "org-1": "Tenant One" } },
});

const analystTraceToken = signTestToken({
  sub: "user-analyst-trace",
  [zitadelProjectRolesClaimKey("proj-123")]: {
    analyst: { "org-1": "Tenant One" },
    trace_viewer: { "org-1": "Tenant One" },
  },
});

const analystReplayToken = signTestToken({
  sub: "user-analyst-replay",
  [zitadelProjectRolesClaimKey("proj-123")]: {
    analyst: { "org-1": "Tenant One" },
    replay_viewer: { "org-1": "Tenant One" },
  },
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
    expect(getIssue).toHaveBeenCalledWith(
      "org-1",
      ISSUE_ID,
      {
        from: undefined,
        to: undefined,
        limit: 50,
      },
      { replay: true, traces: true },
    );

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

  it("redacts occurrence correlation by replay and traces permissions while keeping message and stack", async () => {
    const occurrence = {
      occurrenceId: "11111111-2222-4333-8444-555555555555",
      issueId: ISSUE_ID,
      orgId: "org-1",
      userId: "user-1",
      sessionId: "sess-1",
      traceId: "trace-1",
      spanId: "span-1",
      requestId: "req-1",
      timestamp: new Date("2026-12-01T11:00:00.000Z"),
      service: "web",
      source: "browser" as const,
      route: "/checkout",
      type: "unhandled",
      httpStatus: null,
      message: "Payment failed",
      stack: "Error: failed",
      breadcrumbs: [],
      tags: {},
      url: null,
      userAgent: null,
      count: 1,
      release: "r2",
      environment: "test",
    };
    const row = {
      orgId: "org-1",
      issueId: ISSUE_ID,
      status: "open" as const,
      snoozedUntil: null,
      firstSeen: new Date("2026-12-01T10:00:00.000Z"),
      lastSeen: new Date("2026-12-01T11:00:00.000Z"),
      firstRelease: "r1",
      lastRelease: "r2",
      title: "Payment failed",
      type: "unhandled",
      route: "/checkout",
      service: "web",
    };
    const service = createObservabilityErrorService({
      occurrences: {
        insert: vi.fn(async () => true),
        countsForIssues: vi.fn(async () => ({
          [ISSUE_ID]: { occurrenceCount: 1, sessionCount: 1 },
        })),
        listForIssue: vi.fn(async () => [occurrence]),
      },
      issues: {
        upsertFromOccurrence: vi.fn(async () => undefined),
        ensureFromOccurrence: vi.fn(async () => undefined),
        list: vi.fn(async () => [row]),
        get: vi.fn(async () => row),
        updateStatus: vi.fn(async () => row),
      },
      now: () => new Date("2026-12-01T12:00:00.000Z"),
      release: "r2",
      environment: "test",
    });
    const app = testApp(service as never);
    const detail = (token: string) =>
      app.request(`/api/observability/errors/${ISSUE_ID}`, {
        headers: { Authorization: `Bearer ${token}`, "x-org-id": "org-1" },
      });
    async function occurrenceFor(token: string) {
      const response = await detail(token);
      const body = (await response.json()) as {
        data?: { occurrences: Array<Record<string, unknown>> };
      };
      return { status: response.status, occurrence: body.data?.occurrences[0] };
    }

    const analyst = await occurrenceFor(analystToken);
    expect(analyst.status).toBe(200);
    expect(analyst.occurrence).toMatchObject({
      sessionId: null,
      traceId: null,
      spanId: null,
      requestId: null,
      message: "Payment failed",
      stack: "Error: failed",
    });

    const admin = await occurrenceFor(adminToken);
    expect(admin.status).toBe(200);
    expect(admin.occurrence).toMatchObject({
      sessionId: "sess-1",
      traceId: "trace-1",
      spanId: "span-1",
      requestId: "req-1",
    });

    const analystTrace = await occurrenceFor(analystTraceToken);
    expect(analystTrace.status).toBe(200);
    expect(analystTrace.occurrence).toMatchObject({
      sessionId: null,
      traceId: "trace-1",
      spanId: "span-1",
      requestId: "req-1",
    });

    const analystReplay = await occurrenceFor(analystReplayToken);
    expect(analystReplay.status).toBe(200);
    expect(analystReplay.occurrence).toMatchObject({
      sessionId: "sess-1",
      traceId: null,
      spanId: null,
      requestId: null,
    });

    expect((await detail(traceViewerToken)).status).toBe(403);
    expect((await detail(replayViewerToken)).status).toBe(403);
  });
});
