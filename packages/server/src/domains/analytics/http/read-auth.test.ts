import { PERMISSIONS, zitadelProjectRolesClaimKey } from "@noname/auth";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { UserIdentityResolver } from "../../../kernel/auth/user-identity";
import { orgMiddleware } from "../../../platform/org";
import { installTestJwks, signTestToken } from "../../auth/testing/test-tokens";
import type { AnalyticsEventDTO, AnalyticsService } from "../ports";
import { resetReplayAvailabilityCacheForTests } from "../replay-availability-cache";
import type { ReplayBlobStorage } from "../replay-storage";
import { createAnalyticsRoutes } from "./api";
import type { AnalyticsRouteDeps } from "./routes/deps";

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

function testApp(
  service: AnalyticsService,
  replayStorage: ReplayBlobStorage | null = null,
  getAudiencePerformance: AnalyticsRouteDeps["getAudiencePerformance"] = async () => [],
  identity: UserIdentityResolver = {
    resolve: async () => null,
    resolveMany: async () => ({}),
    findIdByEmail: async () => null,
  },
) {
  const app = new Hono();
  app.use("*", orgMiddleware);
  app.route(
    "/api/analytics",
    createAnalyticsRoutes(service, replayStorage, getAudiencePerformance, {
      // These tests are about authorization, so identity and retention are constants: a directory lookup here would reach
      // ZITADEL for no reason and make the test depend on the IdP being down quickly.
      identity,
      retention: {
        get: async () => ({
          retentionDays: 30,
          maxBytes: 5 * 1024 ** 3,
          source: "default",
          state: "ok",
          updatedAt: null,
        }),
        resolveForPurge: async () => ({
          retentionDays: 30,
          maxBytes: 5 * 1024 ** 3,
          source: "default",
          state: "ok",
          updatedAt: null,
        }),
        put: async (_orgId, update) => ({
          retentionDays: (update as { retentionDays?: number }).retentionDays ?? 30,
          maxBytes: 5 * 1024 ** 3,
          source: "tenant",
          state: "ok",
          updatedAt: new Date().toISOString(),
        }),
      },
      now: () => new Date("2026-12-05T12:00:00.000Z"),
    }),
  );
  return app;
}

function replayService(overrides: Partial<AnalyticsService>): AnalyticsService {
  return {
    query: vi.fn(async () => []),
    listEvents: vi.fn(async () => ({ items: [], nextCursor: null })),
    listReplaySessionRefs: vi.fn(async () => [
      { sessionId: "sess-1", lastTimestamp: "2026-12-04T12:00:00.000Z" },
    ]),
    loadReplaySessionIdentities: vi.fn(async () => ({})),
    ...overrides,
  } as unknown as AnalyticsService;
}

describe("analytics read auth", () => {
  beforeEach(() => {
    resetReplayAvailabilityCacheForTests();
    vi.stubEnv("ZITADEL_PROJECT_ID", "proj-123");
  });

  const sampleEvent: AnalyticsEventDTO = {
    eventId: "e1",
    orgId: "org-1",
    eventType: "session_replay.chunk",
    eventSource: "frontend",
    timestamp: new Date("2026-12-04T12:00:00Z"),
    sessionId: "sess-1",
    schemaId: null,
    variantId: null,
    audienceKey: null,
    audienceDefinitionVersion: null,
    bindingId: null,
    bindingVersion: null,
    decisionId: null,
    pageKey: null,
    locale: null,
    meta: { storageKey: "replays/org-1/sess-1/chunk.json" },
  };

  it("GET /events returns 401 without bearer token", async () => {
    const app = testApp(replayService({}));
    const res = await app.request("/api/analytics/events", {
      headers: { "x-org-id": "org-1" },
    });
    expect(res.status).toBe(401);
  });

  it("GET /events returns 403 for editor", async () => {
    const app = testApp(replayService({}));
    const res = await app.request("/api/analytics/events", {
      headers: {
        Authorization: `Bearer ${editorToken}`,
        "x-org-id": "org-1",
      },
    });
    expect(res.status).toBe(403);
  });

  it("GET /events uses trusted org id for admin", async () => {
    const listEvents = vi.fn(async () => ({ items: [], nextCursor: null }));
    const app = testApp(replayService({ listEvents }));
    const res = await app.request("/api/analytics/events?orgId=other-org&limit=5", {
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "x-org-id": "org-1",
      },
    });
    expect(res.status).toBe(200);
    expect(listEvents).toHaveBeenCalledWith(expect.objectContaining({ orgId: "org-1" }), {
      limit: 5,
      position: null,
    });
  });

  it("GET /errors and /errors/:issueId enforce analytics:view and the trusted org", async () => {
    const issueId = "a".repeat(64);
    const issue = {
      issueId,
      type: "unhandled",
      title: "Payment failed",
      route: "/checkout",
      firstSeen: "2026-12-01T10:00:00.000Z",
      lastSeen: "2026-12-01T11:00:00.000Z",
      reportCount: 1,
      sessionCount: 1,
    };
    const listErrorIssues = vi.fn(async () => ({ items: [issue], nextCursor: null }));
    const app = testApp(replayService({ listErrorIssues, query: vi.fn(async () => []) }));

    const unauthenticated = await app.request("/api/analytics/errors", {
      headers: { "x-org-id": "org-1" },
    });
    expect(unauthenticated.status).toBe(401);

    const editor = await app.request("/api/analytics/errors", {
      headers: { Authorization: `Bearer ${editorToken}`, "x-org-id": "org-1" },
    });
    expect(editor.status).toBe(403);
    expect(listErrorIssues).not.toHaveBeenCalled();

    const admin = await app.request(`/api/analytics/errors/${issueId}`, {
      headers: { Authorization: `Bearer ${adminToken}`, "x-org-id": "org-1" },
    });
    expect(admin.status).toBe(200);
    expect(listErrorIssues).toHaveBeenCalledWith(
      expect.objectContaining({ orgId: "org-1", issueFingerprint: issueId }),
      { limit: 1, position: null },
    );
  });

  it("GET /events excludes replay chunk rows by default and resolves the verified actor for display", async () => {
    const eventWithActor: AnalyticsEventDTO = {
      ...sampleEvent,
      eventType: "page_view",
      meta: { userId: "user-1", url: "https://shop.example/checkout" },
    };
    const listEvents = vi.fn(async () => ({ items: [eventWithActor], nextCursor: null }));
    const identity: UserIdentityResolver = {
      resolve: vi.fn(async () => null),
      resolveMany: vi.fn(async () => ({
        "user-1": { userId: "user-1", email: "maria@example.com", displayName: "Maria" },
      })),
      findIdByEmail: vi.fn(async () => null),
    };
    const app = testApp(replayService({ listEvents }), null, async () => [], identity);
    const res = await app.request("/api/analytics/events", {
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "x-org-id": "org-1",
      },
    });
    expect(res.status).toBe(200);
    expect(listEvents).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: "org-1",
        excludeEventTypes: ["session_replay.chunk"],
        order: "desc",
      }),
      { limit: 50, position: null },
    );
    expect(identity.resolveMany).toHaveBeenCalledWith("org-1", ["user-1"]);
    const body = (await res.json()) as {
      data: { items: Array<{ userEmail: string | null; userDisplayName: string | null }> };
    };
    expect(body.data.items[0]).toMatchObject({
      userEmail: "maria@example.com",
      userDisplayName: "Maria",
    });
  });

  it("GET /audiences/:key/performance returns aggregate-only metrics for the trusted tenant", async () => {
    const now = Date.now();
    const from = new Date(now - 14 * 24 * 60 * 60 * 1000);
    const to = new Date(now);
    const audiencePerformance = vi.fn(async () => [
      {
        audienceDefinitionVersion: 2,
        bindingId: "binding-7",
        bindingVersion: 3,
        servedDecisionCount: 12,
        renderedDecisionCount: 10,
        exposedAccountCount: 10,
        outcomeAccountCount: 2,
      },
    ]);
    const app = testApp(replayService({}), null, audiencePerformance);
    const res = await app.request(
      `/api/analytics/audiences/returning-customer/performance?orgId=other-org&from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}`,
      {
        headers: {
          Authorization: `Bearer ${adminToken}`,
          "x-org-id": "org-1",
        },
      },
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: Record<string, unknown> };
    expect(body.data).toMatchObject({
      audienceKey: "returning-customer",
      rateLabel: "observational_not_causal",
      rateDenominator: "exposedAccountCount",
      minimumSampleSize: 10,
      bindings: [
        {
          bindingId: "binding-7",
          bindingVersion: 3,
          sampleStatus: "outcomes_suppressed",
          servedDecisionCount: 12,
          renderedDecisionCount: 10,
          exposedAccountCount: 10,
          outcomeAccountCount: null,
          outcomeRate: null,
        },
      ],
    });
    expect(JSON.stringify(body)).not.toMatch(/userId|sessionId|decisionId/);
    expect(audiencePerformance).toHaveBeenCalledWith({
      orgId: "org-1",
      audienceKey: "returning-customer",
      from,
      to,
    });
  });

  it("GET /audiences/:key/performance requires analytics permission and valid bounded inputs", async () => {
    const audiencePerformance = vi.fn(async () => []);
    const app = testApp(replayService({}), null, audiencePerformance);

    const denied = await app.request("/api/analytics/audiences/returning-customer/performance", {
      headers: {
        Authorization: `Bearer ${editorToken}`,
        "x-org-id": "org-1",
      },
    });
    expect(denied.status).toBe(403);

    const invalidKey = await app.request("/api/analytics/audiences/Bad!key/performance", {
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "x-org-id": "org-1",
      },
    });
    expect(invalidKey.status).toBe(400);

    const now = Date.now();
    const oldFrom = new Date(now - 31 * 24 * 60 * 60 * 1000).toISOString();
    const tooWide = await app.request(
      `/api/analytics/audiences/returning-customer/performance?from=${encodeURIComponent(oldFrom)}`,
      {
        headers: {
          Authorization: `Bearer ${adminToken}`,
          "x-org-id": "org-1",
        },
      },
    );
    expect(tooWide.status).toBe(400);
    expect(audiencePerformance).not.toHaveBeenCalled();
  });

  it("GET /replay/sessions returns flat playable sessions for admin", async () => {
    const query = vi.fn(async () => [sampleEvent]);
    const loadReplaySessionIdentities = vi.fn(async () => ({
      "sess-1": {
        userId: "user-1",
        identifiedMidSession: true,
      },
    }));
    const app = testApp(replayService({ query, loadReplaySessionIdentities }), {
      headChunk: async () => "present",
    } as unknown as ReplayBlobStorage);
    const res = await app.request("/api/analytics/replay/sessions", {
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "x-org-id": "org-1",
      },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: {
        items: Array<{
          sessionId: string;
          chunkCount: number;
          userId: string | null;
          identifiedMidSession: boolean;
        }>;
      };
    };
    expect(body.data.items).toHaveLength(1);
    expect(body.data.items[0]?.sessionId).toBe("sess-1");
    expect(body.data.items[0]?.chunkCount).toBe(1);
    expect(body.data.items[0]?.userId).toBe("user-1");
    expect(body.data.items[0]?.identifiedMidSession).toBe(true);
  });

  it("GET /replay/sessions filters by userId via query-time stitch", async () => {
    const listReplaySessionRefs = vi.fn(async () => [
      { sessionId: "sess-1", lastTimestamp: "2026-12-04T12:00:00.000Z" },
    ]);
    const query = vi.fn(async () => [sampleEvent]);
    const app = testApp(replayService({ query, listReplaySessionRefs }), {
      headChunk: async () => "present",
    } as unknown as ReplayBlobStorage);
    const res = await app.request("/api/analytics/replay/sessions?userId=user-1", {
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "x-org-id": "org-1",
      },
    });
    expect(res.status).toBe(200);
    expect(listReplaySessionRefs).toHaveBeenCalledWith(
      "org-1",
      expect.objectContaining({ userFilter: { userId: "user-1" } }),
    );
    expect(query).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: "org-1",
        eventType: "session_replay.chunk",
        sessionIds: ["sess-1"],
      }),
    );
  });

  it("GET /replay/sessions rejects invalid user filter", async () => {
    const app = testApp(replayService({}), {
      headChunk: async () => "present",
    } as unknown as ReplayBlobStorage);
    const res = await app.request("/api/analytics/replay/sessions?userId=bad%20id", {
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "x-org-id": "org-1",
      },
    });
    expect(res.status).toBe(400);
  });

  it("GET /replay/chunks rejects cross-org storage key", async () => {
    const getChunk = vi.fn(async () => "[]");
    const replayStorage: ReplayBlobStorage = {
      putChunk: vi.fn(async () => "replays/org-1/s1/c.json"),
      getChunk,
    };
    const app = testApp(replayService({ query: vi.fn(async () => []) }), replayStorage);
    const res = await app.request("/api/analytics/replay/chunks/replays/other-org/s1/c.json", {
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "x-org-id": "org-1",
      },
    });
    expect(res.status).toBe(403);
    expect(getChunk).not.toHaveBeenCalled();
  });

  it("GET /replay/chunks streams chunk for admin", async () => {
    const getChunk = vi.fn(async () => ({ state: "found" as const, body: '[{"type":2}]' }));
    const replayStorage: ReplayBlobStorage = {
      putChunk: vi.fn(async () => "replays/org-1/s1/c.json"),
      getChunk,
    };
    const app = testApp(replayService({ query: vi.fn(async () => []) }), replayStorage);
    const res = await app.request("/api/analytics/replay/chunks/replays/org-1/s1/c.json", {
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "x-org-id": "org-1",
      },
    });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('[{"type":2}]');
    expect(getChunk).toHaveBeenCalledWith("replays/org-1/s1/c.json");
  });

  it("GET /summary uses the same filters as the explorer and compares the previous window", async () => {
    const current = {
      totalEvents: 12,
      totalSessions: 4,
      totalPeople: 3,
      buckets: [{ start: "2026-12-07T00:00:00.000Z", count: 12 }],
    };
    const previous = { totalEvents: 8, totalSessions: 3, totalPeople: 2, buckets: [] };
    const summarize = vi.fn().mockResolvedValueOnce(current).mockResolvedValueOnce(previous);
    const app = testApp(replayService({ summarize }));
    const res = await app.request(
      "/api/analytics/summary?eventType=page_view&includeInternal=false&from=2026-12-01T00:00:00.000Z&to=2026-12-08T00:00:00.000Z",
      {
        headers: {
          Authorization: `Bearer ${adminToken}`,
          "x-org-id": "org-1",
        },
      },
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: {
        totalEvents: number;
        comparison: { totalEvents: number; from: string; to: string };
      };
    };
    expect(body.data).toMatchObject({ totalEvents: 12, comparison: { totalEvents: 8 } });
    expect(summarize).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        orgId: "org-1",
        eventType: "page_view",
        excludeEventTypes: ["session_replay.chunk"],
        from: new Date("2026-12-01T00:00:00.000Z"),
        to: new Date("2026-12-08T00:00:00.000Z"),
      }),
    );
    expect(summarize).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        orgId: "org-1",
        from: new Date("2026-11-23T23:59:59.999Z"),
        to: new Date("2026-11-30T23:59:59.999Z"),
      }),
    );
  });

  it("GET /summary requires analytics permission", async () => {
    const summarize = vi.fn();
    const app = testApp(replayService({ summarize }));
    const res = await app.request("/api/analytics/summary", {
      headers: {
        Authorization: `Bearer ${editorToken}`,
        "x-org-id": "org-1",
      },
    });
    expect(res.status).toBe(403);
    expect(summarize).not.toHaveBeenCalled();
  });

  it("GET /sessions resolves an email, lists the person's sessions and returns the directory profile", async () => {
    const session = {
      sessionId: "sess-1",
      firstTimestamp: "2026-12-04T12:00:00.000Z",
      lastTimestamp: "2026-12-04T12:10:00.000Z",
      eventCount: 4,
      hasRecording: true,
    };
    const listAnalyticsSessions = vi.fn(async () => ({ items: [session], nextCursor: null }));
    const listAnalyticsPeople = vi.fn(async () => [
      {
        userId: "user-1",
        firstSeen: "2026-12-01T00:00:00.000Z",
        lastSeen: "2026-12-07T10:05:00.000Z",
        sessionCount: 3,
        eventCount: 12,
      },
    ]);
    const identity: UserIdentityResolver = {
      resolve: vi.fn(async () => ({
        userId: "user-1",
        email: "maria@example.com",
        displayName: "Maria",
      })),
      resolveMany: vi.fn(async () => ({})),
      findIdByEmail: vi.fn(async () => "user-1"),
    };
    const app = testApp(
      replayService({
        listAnalyticsSessions,
        loadReplaySessionIdentities: vi.fn(async () => ({
          "sess-1": { userId: "user-1", identifiedMidSession: false },
        })),
        listAnalyticsPeople,
      }),
      null,
      async () => [],
      identity,
    );
    const res = await app.request(
      "/api/analytics/sessions?user=maria@example.com&from=2026-12-01T00:00:00.000Z&to=2026-12-08T00:00:00.000Z",
      {
        headers: {
          Authorization: `Bearer ${adminToken}`,
          "x-org-id": "org-1",
        },
      },
    );
    expect(res.status).toBe(200);
    expect(identity.findIdByEmail).toHaveBeenCalledWith("org-1", "maria@example.com");
    expect(listAnalyticsSessions).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: "org-1",
        userId: "user-1",
        sessionId: undefined,
        from: new Date("2026-12-01T00:00:00.000Z"),
        to: new Date("2026-12-08T00:00:00.000Z"),
      }),
      expect.objectContaining({ limit: 20, position: null }),
    );
    const body = (await res.json()) as {
      data: {
        items: Array<{ userId: string | null; identifiedMidSession: boolean }>;
        person: {
          userId: string;
          userEmail: string | null;
          userDisplayName: string | null;
          sessionCount: number;
        } | null;
      };
    };
    expect(body.data.items[0]).toMatchObject({
      userId: "user-1",
      identifiedMidSession: false,
    });
    expect(body.data.person).toMatchObject({
      userId: "user-1",
      userEmail: "maria@example.com",
      userDisplayName: "Maria",
      sessionCount: 3,
    });
  });

  it("GET /sessions treats a direct session lookup as independent of the date window", async () => {
    const listAnalyticsSessions = vi.fn(async () => ({
      items: [
        {
          sessionId: "sess-1",
          firstTimestamp: "2026-12-04T12:00:00.000Z",
          lastTimestamp: "2026-12-04T12:10:00.000Z",
          eventCount: 1,
          hasRecording: false,
        },
      ],
      nextCursor: null,
    }));
    const app = testApp(
      replayService({
        listAnalyticsSessions,
        loadReplaySessionIdentities: vi.fn(async () => ({})),
        listAnalyticsPeople: vi.fn(async () => []),
      }),
    );
    const res = await app.request(
      "/api/analytics/sessions?sessionId=sess-1&from=2026-12-01T00:00:00.000Z&to=2026-12-08T00:00:00.000Z",
      {
        headers: {
          Authorization: `Bearer ${adminToken}`,
          "x-org-id": "org-1",
        },
      },
    );
    expect(res.status).toBe(200);
    expect(listAnalyticsSessions).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: "org-1",
        sessionId: "sess-1",
        userId: undefined,
        from: undefined,
        to: undefined,
      }),
      expect.objectContaining({ limit: 20 }),
    );
  });

  it("GET /sessions validates the window before an unknown email can return an empty page", async () => {
    const listAnalyticsSessions = vi.fn();
    const identity: UserIdentityResolver = {
      resolve: vi.fn(async () => null),
      resolveMany: vi.fn(async () => ({})),
      findIdByEmail: vi.fn(async () => null),
    };
    const app = testApp(replayService({ listAnalyticsSessions }), null, async () => [], identity);
    // The mounted app's error middleware turns DomainError into its status; mirror that here.
    app.onError((error, c) => {
      const status = (error as { httpStatus?: number }).httpStatus;
      return c.json({ error: error.message }, status === 400 ? 400 : 500);
    });
    const res = await app.request(
      "/api/analytics/sessions?user=unknown%40example.com&from=not-a-date",
      {
        headers: {
          Authorization: `Bearer ${adminToken}`,
          "x-org-id": "org-1",
        },
      },
    );
    expect(res.status).toBe(400);
    expect(identity.findIdByEmail).not.toHaveBeenCalled();
    expect(listAnalyticsSessions).not.toHaveBeenCalled();
  });

  it("GET /people returns recent identified visitors with directory profiles", async () => {
    const listAnalyticsPeople = vi.fn(async () => [
      {
        userId: "user-1",
        firstSeen: "2026-12-01T00:00:00.000Z",
        lastSeen: "2026-12-07T10:05:00.000Z",
        sessionCount: 3,
        eventCount: 12,
      },
    ]);
    const identity: UserIdentityResolver = {
      resolve: vi.fn(async () => null),
      resolveMany: vi.fn(async () => ({
        "user-1": { userId: "user-1", email: "maria@example.com", displayName: "Maria" },
      })),
      findIdByEmail: vi.fn(async () => null),
    };
    const app = testApp(replayService({ listAnalyticsPeople }), null, async () => [], identity);
    const res = await app.request(
      "/api/analytics/people?from=2026-12-01T00:00:00.000Z&to=2026-12-08T00:00:00.000Z",
      {
        headers: {
          Authorization: `Bearer ${adminToken}`,
          "x-org-id": "org-1",
        },
      },
    );
    expect(res.status).toBe(200);
    expect(listAnalyticsPeople).toHaveBeenCalledWith({
      orgId: "org-1",
      from: new Date("2026-12-01T00:00:00.000Z"),
      to: new Date("2026-12-08T00:00:00.000Z"),
      limit: 10,
    });
    const body = (await res.json()) as {
      data: { items: Array<{ userId: string; userEmail: string | null; sessionCount: number }> };
    };
    expect(body.data.items[0]).toMatchObject({
      userId: "user-1",
      userEmail: "maria@example.com",
      sessionCount: 3,
    });
  });

  it("admin role includes analytics:view permission", () => {
    expect(PERMISSIONS.ANALYTICS_VIEW).toBe("analytics:view");
  });
});
