import { PERMISSIONS, zitadelProjectRolesClaimKey } from "@noname/auth";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createCursorCodec } from "../../../kernel/http/pagination";
import { DomainError } from "../../../kernel/errors/domain-error";
import { orgMiddleware } from "../../../platform/org";
import { installTestJwks, signTestToken } from "../../auth/testing/test-tokens";
import { createObservabilityReadRoutes } from "./api";
import { sessionsFingerprint } from "../pagination";
import { createObservabilityReadService } from "../read-service";
import {
  createMemoryObservabilityReadStore,
  memoryOccurrence,
  memorySpan,
} from "../testing/memory-read-store";

vi.mock("../../../kernel/runtime/zitadel-project-id", () => ({
  zitadelProjectIdOrNull: vi.fn(() => "proj-123"),
}));

installTestJwks();

function tokenFor(role: string): string {
  return signTestToken({
    sub: `user-${role}`,
    [zitadelProjectRolesClaimKey("proj-123")]: { [role]: { "org-1": "Tenant One" } },
  });
}

const ADMIN = tokenFor("admin");
const ANALYST = tokenFor("analyst");
const REPLAY_VIEWER = tokenFor("replay_viewer");
const TRACE_VIEWER = tokenFor("trace_viewer");
const EDITOR = tokenFor("editor");

const SESSION = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const OTHER_SESSION = "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff";
const TRACE = "1".repeat(32);
const FROM = new Date("2026-12-01T00:00:00Z");
const TO = new Date("2026-12-02T00:00:00Z");
const NOW = new Date("2026-12-02T00:00:00Z");
const QUERY = `from=${encodeURIComponent(FROM.toISOString())}&to=${encodeURIComponent(TO.toISOString())}`;
const codec = createCursorCodec({ keys: [{ version: "test", secret: "r".repeat(32) }] });

function sessionRequestsPath(): string {
  return `/api/observability/sessions/${SESSION}/requests?${QUERY}`;
}

function app() {
  const store = createMemoryObservabilityReadStore({
    events: [
      {
        eventId: "ev-1",
        sessionId: SESSION,
        timestamp: new Date("2026-12-01T10:00:00Z"),
        eventType: "page_view",
        pageKey: "/checkout",
        meta: {},
      },
      {
        eventId: "ev-2",
        sessionId: OTHER_SESSION,
        timestamp: new Date("2026-12-01T10:05:00Z"),
        eventType: "page_view",
        pageKey: "/home",
        meta: {},
      },
    ],
    occurrences: [
      memoryOccurrence({
        occurrenceId: "occ-1",
        sessionId: SESSION,
        timestamp: new Date("2026-12-01T10:01:00Z"),
        traceId: TRACE,
        spanId: "3".repeat(16),
        requestId: "req-1",
      }),
    ],
    spans: [
      memorySpan({
        spanId: "2".repeat(16),
        traceId: TRACE,
        sessionId: SESSION,
        userId: "user-1",
        startTime: new Date("2026-12-01T10:02:00Z"),
        name: "POST /api/checkout",
        route: "/api/checkout",
        kind: "server",
        outcome: "error",
        status: "error",
        attributes: { "session.id": SESSION, "user.id": "user-1", "http.method": "POST" },
      }),
    ],
    chunks: [
      {
        sessionId: SESSION,
        eventId: "chunk-1",
        timestamp: new Date("2026-12-01T10:03:00Z"),
        storageKey: "replays/org-1/session/chunk.json",
        bytes: 10,
      },
    ],
  });
  const service = createObservabilityReadService({
    store,
    identity: {
      resolve: async () => null,
      resolveMany: async (_orgId, userIds) => Object.fromEntries(userIds.map((id) => [id, null])),
      findIdByEmail: async () => null,
    },
    retention: async () => ({
      retentionDays: 30,
      maxBytes: 5 * 1024 ** 3,
      source: "default",
      state: "ok",
      updatedAt: null,
    }),
    cursorCodec: codec,
    now: () => NOW,
  });
  const routes = new Hono();
  routes.use("*", orgMiddleware);
  routes.route(
    "/api/observability",
    createObservabilityReadRoutes(service, { cursorCodec: codec, now: () => NOW }),
  );
  routes.onError((error, c) => {
    if (error instanceof DomainError) {
      return c.json(
        { error: error.message, code: error.code, details: error.details },
        error.httpStatus,
      );
    }
    throw error;
  });
  return routes;
}

function auth(token?: string) {
  return {
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    "x-org-id": "org-1",
  };
}

beforeEach(() => {
  vi.stubEnv("ZITADEL_PROJECT_ID", "proj-123");
});

describe("observability permissions", () => {
  it("keeps the permission keys authoritative", () => {
    expect(PERMISSIONS.ANALYTICS_VIEW).toBe("analytics:view");
    expect(PERMISSIONS.SESSION_REPLAY).toBe("session:replay");
    expect(PERMISSIONS.TRACES_VIEW).toBe("traces:view");
  });

  it("gates session list by analytics:view OR session:replay and returns no restricted counts", async () => {
    const routes = app();
    expect(
      (await routes.request(`/api/observability/sessions?${QUERY}`, { headers: auth() })).status,
    ).toBe(401);
    expect(
      (await routes.request(`/api/observability/sessions?${QUERY}`, { headers: auth(EDITOR) }))
        .status,
    ).toBe(403);
    expect(
      (
        await routes.request(`/api/observability/sessions?${QUERY}`, {
          headers: auth(TRACE_VIEWER),
        })
      ).status,
    ).toBe(403);

    const analyst = await routes.request(`/api/observability/sessions?${QUERY}`, {
      headers: auth(ANALYST),
    });
    expect(analyst.status).toBe(200);
    const analystBody = (await analyst.json()) as {
      data: { items: Array<Record<string, unknown>> };
    };
    expect(analystBody.data.items.length).toBe(2);
    for (const item of analystBody.data.items) {
      expect(item).toHaveProperty("eventCount");
      expect(item).not.toHaveProperty("requestCount");
      expect(item).not.toHaveProperty("hasRecording");
    }
    expect(JSON.stringify(analystBody)).not.toContain("requestCount");

    const replay = await routes.request(`/api/observability/sessions?${QUERY}`, {
      headers: auth(REPLAY_VIEWER),
    });
    expect(replay.status).toBe(200);
    const replayBody = (await replay.json()) as {
      data: { items: Array<Record<string, unknown>> };
    };
    for (const item of replayBody.data.items) {
      expect(item).toHaveProperty("hasRecording");
      expect(item).not.toHaveProperty("eventCount");
      expect(item).not.toHaveProperty("errorCount");
    }
    expect(JSON.stringify(replayBody)).not.toContain("eventCount");
    const recorded = replayBody.data.items.find((item) => item.sessionId === SESSION);
    expect(recorded?.hasRecording).toBe(true);
  });

  it("gates session detail sections and omits replay payloads entirely", async () => {
    const routes = app();
    const analyst = await routes.request(`/api/observability/sessions/${SESSION}?${QUERY}`, {
      headers: auth(ANALYST),
    });
    expect(analyst.status).toBe(200);
    const analystBody = (await analyst.json()) as { data: Record<string, unknown> };
    expect(analystBody.data.sections).toEqual({
      timeline: true,
      errors: true,
      requests: false,
      replay: false,
    });
    expect(analystBody.data).not.toHaveProperty("replay");
    expect(
      (
        await routes.request(`/api/observability/sessions/${SESSION}?${QUERY}`, {
          headers: auth(REPLAY_VIEWER),
        })
      ).status,
    ).toBe(200);
    const replayBody = (await (
      await routes.request(`/api/observability/sessions/${SESSION}?${QUERY}`, {
        headers: auth(REPLAY_VIEWER),
      })
    ).json()) as {
      data: Record<string, unknown>;
    };
    expect(replayBody.data.sections).toEqual({
      timeline: false,
      errors: false,
      requests: false,
      replay: true,
    });
    expect(
      (
        await routes.request(`/api/observability/sessions/${SESSION}?${QUERY}`, {
          headers: auth(TRACE_VIEWER),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await routes.request(`/api/observability/sessions/${SESSION}?${QUERY}`, {
          headers: auth(EDITOR),
        })
      ).status,
    ).toBe(403);
    expect(
      (await routes.request(`/api/observability/sessions/${SESSION}?${QUERY}`, { headers: auth() }))
        .status,
    ).toBe(401);
  });

  it("gates timeline and errors on analytics:view only", async () => {
    const routes = app();
    for (const path of [
      `/api/observability/sessions/${SESSION}/timeline?${QUERY}`,
      `/api/observability/sessions/${SESSION}/errors?${QUERY}`,
    ]) {
      expect((await routes.request(path, { headers: auth(ANALYST) })).status).toBe(200);
      expect((await routes.request(path, { headers: auth(REPLAY_VIEWER) })).status).toBe(403);
      expect((await routes.request(path, { headers: auth(TRACE_VIEWER) })).status).toBe(403);
      expect((await routes.request(path, { headers: auth(EDITOR) })).status).toBe(403);
      expect((await routes.request(path, { headers: auth() })).status).toBe(401);
    }
    const timeline = await routes.request(
      `/api/observability/sessions/${SESSION}/timeline?${QUERY}`,
      { headers: auth(ANALYST) },
    );
    const timelineBody = (await timeline.json()) as {
      data: { items: Array<Record<string, unknown>> };
    };
    expect(timelineBody.data.items.map((item) => item.kind)).toEqual(["event", "error"]);
    const analystError = timelineBody.data.items.find((item) => item.kind === "error");
    expect(analystError).toMatchObject({ traceId: null });
    expect(JSON.stringify(timelineBody)).not.toContain(TRACE);

    const analystErrors = await routes.request(
      `/api/observability/sessions/${SESSION}/errors?${QUERY}`,
      { headers: auth(ANALYST) },
    );
    const analystErrorsBody = (await analystErrors.json()) as {
      data: { items: Array<Record<string, unknown>> };
    };
    expect(analystErrorsBody.data.items[0]).toMatchObject({
      traceId: null,
      spanId: null,
      requestId: null,
    });
    expect(JSON.stringify(analystErrorsBody)).not.toContain(TRACE);

    // A caller with analytics + traces reads both markers and trace identifiers.
    const adminTimeline = await routes.request(
      `/api/observability/sessions/${SESSION}/timeline?${QUERY}`,
      { headers: auth(ADMIN) },
    );
    const adminTimelineBody = (await adminTimeline.json()) as {
      data: { items: Array<Record<string, unknown>> };
    };
    expect(adminTimelineBody.data.items.map((item) => item.kind)).toEqual([
      "event",
      "error",
      "request",
    ]);
    expect(adminTimelineBody.data.items.find((item) => item.kind === "error")).toMatchObject({
      traceId: TRACE,
    });
    expect(adminTimelineBody.data.items.find((item) => item.kind === "request")).toMatchObject({
      traceId: TRACE,
      route: "/api/checkout",
    });
    const adminErrors = await routes.request(
      `/api/observability/sessions/${SESSION}/errors?${QUERY}`,
      { headers: auth(ADMIN) },
    );
    const adminErrorsBody = (await adminErrors.json()) as {
      data: { items: Array<Record<string, unknown>> };
    };
    expect(adminErrorsBody.data.items[0]).toMatchObject({
      traceId: TRACE,
      spanId: "3".repeat(16),
      requestId: "req-1",
    });
  });

  it("gates session requests and the Requests surface on traces:view only", async () => {
    const routes = app();
    const sessionRequests = `/api/observability/sessions/${SESSION}/requests?${QUERY}`;
    expect((await routes.request(sessionRequests, { headers: auth(TRACE_VIEWER) })).status).toBe(
      200,
    );
    expect((await routes.request(sessionRequests, { headers: auth(ANALYST) })).status).toBe(403);
    expect((await routes.request(sessionRequests, { headers: auth(REPLAY_VIEWER) })).status).toBe(
      403,
    );
    expect((await routes.request(sessionRequests, { headers: auth(EDITOR) })).status).toBe(403);
    expect((await routes.request(sessionRequests, { headers: auth() })).status).toBe(401);

    expect(
      (
        await routes.request(`/api/observability/requests?${QUERY}`, {
          headers: auth(TRACE_VIEWER),
        })
      ).status,
    ).toBe(200);
    expect(
      (await routes.request(`/api/observability/requests?${QUERY}`, { headers: auth(ADMIN) }))
        .status,
    ).toBe(200);
    expect(
      (await routes.request(`/api/observability/requests?${QUERY}`, { headers: auth(ANALYST) }))
        .status,
    ).toBe(403);
    expect(
      (
        await routes.request(`/api/observability/requests?${QUERY}`, {
          headers: auth(REPLAY_VIEWER),
        })
      ).status,
    ).toBe(403);

    expect(
      (
        await routes.request(`/api/observability/requests/${TRACE}`, {
          headers: auth(TRACE_VIEWER),
        })
      ).status,
    ).toBe(200);
    expect(
      (await routes.request(`/api/observability/requests/${TRACE}`, { headers: auth(ANALYST) }))
        .status,
    ).toBe(403);
    expect(
      (
        await routes.request(`/api/observability/requests/${TRACE}`, {
          headers: auth(REPLAY_VIEWER),
        })
      ).status,
    ).toBe(403);
  });

  it("rejects non-UUID session ids, invalid trace ids and bad window/filter shapes", async () => {
    const routes = app();
    expect(
      (
        await routes.request(`/api/observability/sessions/not-a-uuid?${QUERY}`, {
          headers: auth(ADMIN),
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await routes.request(`/api/observability/requests/not-a-trace`, {
          headers: auth(TRACE_VIEWER),
        })
      ).status,
    ).toBe(400);
    expect(
      (await routes.request("/api/observability/sessions", { headers: auth(ADMIN) })).status,
    ).toBe(400);
    const tooWide = `from=${encodeURIComponent("2026-11-01T00:00:00Z")}&to=${encodeURIComponent(TO.toISOString())}`;
    expect(
      (await routes.request(`/api/observability/sessions?${tooWide}`, { headers: auth(ADMIN) }))
        .status,
    ).toBe(400);
    const future = `from=${encodeURIComponent(FROM.toISOString())}&to=${encodeURIComponent("2027-01-01T00:00:00Z")}`;
    expect(
      (await routes.request(`/api/observability/sessions?${future}`, { headers: auth(ADMIN) }))
        .status,
    ).toBe(400);
    expect(
      (
        await routes.request(`/api/observability/sessions?${QUERY}&cursor=garbage`, {
          headers: auth(ADMIN),
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await routes.request(
          `/api/observability/requests?${QUERY}&minDurationMs=20&maxDurationMs=10`,
          { headers: auth(TRACE_VIEWER) },
        )
      ).status,
    ).toBe(400);
  });

  it("binds a cursor to the filters that minted it (wrong_query is rejected, never page one)", async () => {
    const routes = app();
    const token = codec.encode({
      kind: "observability.sessions",
      fingerprint: sessionsFingerprint({ orgId: "org-1", from: FROM, to: TO, q: null }),
      position: ["after", NOW.toISOString(), SESSION],
    });
    const rejected = await routes.request(
      `/api/observability/sessions?${QUERY}&q=someone&cursor=${encodeURIComponent(token)}`,
      { headers: auth(ANALYST) },
    );
    expect(rejected.status).toBe(400);
    const body = (await rejected.json()) as { code?: string; details?: { reason?: string } };
    expect(body.code).toBe("INVALID_CURSOR");
    expect(body.details?.reason).toBe("wrong_query");
  });

  it("omits session and user correlation for traces-only request readers", async () => {
    const routes = app();
    const list = await routes.request(`/api/observability/requests?${QUERY}`, {
      headers: auth(TRACE_VIEWER),
    });
    expect(list.status).toBe(200);
    const listBody = (await list.json()) as {
      data: { items: Array<Record<string, unknown>> };
    };
    expect(listBody.data.items[0]).toMatchObject({ sessionId: null, userId: null });
    expect(JSON.stringify(listBody)).not.toContain(SESSION);
    expect(JSON.stringify(listBody)).not.toContain("user-1");

    const traceOnly = await routes.request(`/api/observability/requests/${TRACE}`, {
      headers: auth(TRACE_VIEWER),
    });
    expect(traceOnly.status).toBe(200);
    const traceOnlyBody = (await traceOnly.json()) as {
      data: { summary: Record<string, unknown>; spans: Array<Record<string, unknown>> };
    };
    expect(traceOnlyBody.data.summary).toMatchObject({ sessionId: null, userId: null });
    expect(traceOnlyBody.data.spans[0]).toMatchObject({
      sessionId: null,
      attributes: { "http.method": "POST" },
    });
    expect(JSON.stringify(traceOnlyBody)).not.toContain(SESSION);
    expect(JSON.stringify(traceOnlyBody)).not.toContain("user-1");

    const sessionRequests = await routes.request(sessionRequestsPath(), {
      headers: auth(TRACE_VIEWER),
    });
    expect(sessionRequests.status).toBe(200);
    const sessionBody = (await sessionRequests.json()) as {
      data: { items: Array<Record<string, unknown>> };
    };
    expect(sessionBody.data.items[0]).toMatchObject({ sessionId: null, userId: null });

    const adminList = await routes.request(`/api/observability/requests?${QUERY}`, {
      headers: auth(ADMIN),
    });
    const adminListBody = (await adminList.json()) as {
      data: { items: Array<Record<string, unknown>> };
    };
    expect(adminListBody.data.items[0]).toMatchObject({
      sessionId: SESSION,
      userId: "user-1",
    });
    const adminTrace = await routes.request(`/api/observability/requests/${TRACE}`, {
      headers: auth(ADMIN),
    });
    const adminTraceBody = (await adminTrace.json()) as {
      data: { summary: Record<string, unknown>; spans: Array<Record<string, unknown>> };
    };
    expect(adminTraceBody.data.summary).toMatchObject({
      sessionId: SESSION,
      userId: "user-1",
    });
    expect(adminTraceBody.data.spans[0]).toMatchObject({
      sessionId: SESSION,
      attributes: { "http.method": "POST", "session.id": SESSION, "user.id": "user-1" },
    });
  });

  it("returns 404 for unknown sessions on timeline, errors, session requests and session filter", async () => {
    const routes = app();
    const unknown = "99999999-9999-4999-8999-999999999999";
    for (const path of [
      `/api/observability/sessions/${unknown}/timeline?${QUERY}`,
      `/api/observability/sessions/${unknown}/errors?${QUERY}`,
    ]) {
      expect((await routes.request(path, { headers: auth(ADMIN) })).status).toBe(404);
    }
    expect(
      (
        await routes.request(`/api/observability/sessions/${unknown}/requests?${QUERY}`, {
          headers: auth(ADMIN),
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await routes.request(`/api/observability/requests?${QUERY}&sessionId=${unknown}`, {
          headers: auth(ADMIN),
        })
      ).status,
    ).toBe(404);
  });

  it("bounds one-sided trace detail windows to 30 days", async () => {
    const routes = app();
    const fromOnly = `from=${encodeURIComponent("2026-11-01T00:00:00Z")}`;
    const toOnly = `to=${encodeURIComponent(TO.toISOString())}`;
    // from-only is derived to from + 30 days: 2026-11-01 -> 2026-12-01T00:00Z, before the span.
    expect(
      (
        await routes.request(`/api/observability/requests/${TRACE}?${fromOnly}`, {
          headers: auth(ADMIN),
        })
      ).status,
    ).toBe(404);
    // to-only is derived from to - 30 days: 2026-12-02 -> 2026-11-02, which includes the span.
    expect(
      (
        await routes.request(`/api/observability/requests/${TRACE}?${toOnly}`, {
          headers: auth(ADMIN),
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await routes.request(`/api/observability/requests/${TRACE}?from=not-a-date`, {
          headers: auth(ADMIN),
        })
      ).status,
    ).toBe(400);
  });
});
