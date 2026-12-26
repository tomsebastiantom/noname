import { PERMISSIONS, zitadelProjectRolesClaimKey } from "@noname/auth";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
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
) {
  const app = new Hono();
  app.use("*", orgMiddleware);
  app.route(
    "/api/analytics",
    createAnalyticsRoutes(service, replayStorage, getAudiencePerformance, {
      // These tests are about authorization, so identity and retention are constants: a directory lookup here would reach
      // ZITADEL for no reason and make the test depend on the IdP being down quickly.
      identity: {
        resolve: async () => null,
        resolveMany: async () => ({}),
        findIdByEmail: async () => null,
      },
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

  it("admin role includes analytics:view permission", () => {
    expect(PERMISSIONS.ANALYTICS_VIEW).toBe("analytics:view");
  });
});
