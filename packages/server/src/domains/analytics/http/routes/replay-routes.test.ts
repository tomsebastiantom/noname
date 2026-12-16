import { analyticsReplayRouteTable } from "@noname/contracts";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DomainError } from "../../../../kernel/errors/domain-error";
import { createCursorCodec } from "../../../../kernel/http/pagination";
import { ORG_ID_KEY, USER_ID_KEY } from "../../../../platform/org";
import { resetReplayAvailabilityCacheForTests } from "../../replay-availability-cache";
import {
  createReplayRetentionStore,
  type ReplayPolicyStorage,
  resetReplayRetentionCacheForTests,
} from "../../replay-retention-store";
import type { ReplayBlobStorage } from "../../replay-storage";
import { registerAnalyticsReplayRoutes } from "./replay";

const TEST_CURSOR_CODEC = createCursorCodec({
  keys: [{ version: "test", secret: "33".repeat(32) }],
});

/**
 * Route-level contract tests for the replay surface.
 *
 * What the parent could not do (and these pin): tell a 404 from an empty recording, publish a visitor row at all, or expose any
 * retention setting. The retention writes go through the **real** store over a memory policy port, so a bounds refusal is the
 * production code path rather than a mocked one.
 */
vi.mock("../read-guards", () => ({
  denyUnlessSessionReplay: vi.fn(async () => null),
  requireTrustedOrgId: vi.fn(() => "org-1"),
}));

vi.mock("../../../auth/http/middleware", () => ({
  requirePermission: vi.fn(async () => undefined),
}));

const CHUNK_EVENT = {
  eventId: "evt-1",
  orgId: "org-1",
  eventType: "session_replay.chunk",
  eventSource: "frontend" as const,
  timestamp: new Date("2026-12-04T10:00:00.000Z"),
  sessionId: "11111111-1111-4111-8111-111111111111",
  schemaId: null,
  variantId: null,
  audienceKey: null,
  audienceDefinitionVersion: null,
  bindingId: null,
  bindingVersion: null,
  decisionId: null,
  pageKey: null,
  locale: null,
  meta: {
    storageKey: "replays/org-1/11111111-1111-4111-8111-111111111111/chunk-1.json.gz",
    bytes: 512,
  },
};

function memoryPolicyStorage() {
  const stored = new Map<string, unknown>();
  return {
    async readPolicy(orgId: string) {
      return stored.get(orgId) ?? null;
    },
    async writePolicy(orgId: string, policy: unknown) {
      stored.set(orgId, policy);
    },
  };
}

interface Harness {
  routes: Hono;
  storage: Partial<ReplayBlobStorage> & { deleteChunks: ReturnType<typeof vi.fn> };
  service: Record<string, ReturnType<typeof vi.fn>>;
}

function harness(
  overrides: {
    storage?: Partial<ReplayBlobStorage> | null;
    policyStorage?: ReplayPolicyStorage;
    query?: ReturnType<typeof vi.fn>;
  } = {},
): Harness {
  const policyStorage = overrides.policyStorage ?? memoryPolicyStorage();
  const retention = createReplayRetentionStore(policyStorage);
  const storage = {
    describe: vi.fn(() => ({ configured: true, endpoint: "http://127.0.0.1:30900" })),
    headChunk: vi.fn(async () => "present" as const),
    getChunk: vi.fn(async () => ({
      state: "found" as const,
      body: JSON.stringify([{ type: 4 }, { type: 2 }, { type: 3 }]),
    })),
    sizeOf: vi.fn(async () => 512),
    deleteChunks: vi.fn(async (keys: string[]) => ({ removedKeys: keys, failedKeys: [] })),
    readPolicy: policyStorage.readPolicy,
    writePolicy: policyStorage.writePolicy,
    ...overrides.storage,
  } as unknown as Partial<ReplayBlobStorage> & { deleteChunks: ReturnType<typeof vi.fn> };

  const service = {
    query: overrides.query ?? vi.fn(async () => [CHUNK_EVENT]),
    listReplaySessionRefs: vi.fn(async () => [
      { sessionId: CHUNK_EVENT.sessionId, lastTimestamp: "2026-12-04T10:00:00.000Z" },
    ]),
    loadReplaySessionIdentities: vi.fn(async () => ({
      [CHUNK_EVENT.sessionId]: { userId: "user-1", identifiedMidSession: true },
    })),
    listReplayChunkRows: vi.fn(async () => [
      {
        eventId: "evt-1",
        sessionId: CHUNK_EVENT.sessionId,
        timestamp: new Date("2026-09-01T10:00:00.000Z"),
        storageKey: "replays/org-1/old/chunk-1.json.gz",
        bytes: 512,
      },
    ]),
    deleteReplayChunkEvents: vi.fn(async (_orgId: string, ids: string[]) => ids.length),
    ingestServerEvent: vi.fn(async () => undefined),
  };

  const routes = new Hono();
  routes.use("*", async (c, next) => {
    c.set(ORG_ID_KEY, "org-1");
    c.set(USER_ID_KEY, "actor-1");
    await next();
  });
  registerAnalyticsReplayRoutes(routes, {
    service: service as never,
    replayStorage: overrides.storage === null ? null : (storage as ReplayBlobStorage),
    getAudiencePerformance: (async () => []) as never,
    cursorCodec: TEST_CURSOR_CODEC,
    replay: {
      retention,
      identity: {
        resolve: vi.fn(async () => null),
        resolveMany: vi.fn(async () => ({
          "user-1": {
            userId: "user-1",
            email: "editor@zitadel.localhost",
            displayName: "Editor",
          },
        })),
        findIdByEmail: vi.fn(async () => "user-1"),
      },
      now: () => new Date("2026-12-05T12:00:00.000Z"),
    },
  });
  routes.onError((error, c) => {
    if (error instanceof DomainError) {
      return c.json({ error: error.message, code: error.code }, error.httpStatus);
    }
    throw error;
  });

  return { routes, storage, service };
}

async function data<T>(response: Response): Promise<T> {
  return ((await response.json()) as { data: T }).data;
}

beforeEach(() => {
  resetReplayRetentionCacheForTests();
  resetReplayAvailabilityCacheForTests();
});

describe("GET /replay/sessions", () => {
  it("publishes flat playable sessions that satisfy the contract, with identity from the directory", async () => {
    const { routes } = harness();
    const response = await routes.request("/replay/sessions");
    const payload = await data<unknown>(response);

    expect(response.status).toBe(200);
    expect(analyticsReplayRouteTable.sessions.response.safeParse(payload).success).toBe(true);
    const page = payload as {
      items: Array<Record<string, unknown>>;
      retention: { retentionDays: number };
      storage: { configured: boolean };
    };
    expect(page.items).toHaveLength(1);
    expect(page.items[0]).toMatchObject({
      sessionId: CHUNK_EVENT.sessionId,
      userEmail: "editor@zitadel.localhost",
      userDisplayName: "Editor",
      userId: "user-1",
    });
    expect(page.retention.retentionDays).toBe(30);
    expect(page.storage.configured).toBe(true);
  });

  it("filters out a session whose first chunk blob is missing", async () => {
    const { routes } = harness({
      storage: { headChunk: vi.fn(async () => "missing" as const) },
    });
    const response = await routes.request("/replay/sessions");
    const payload = await data<{ items: unknown[] }>(response);

    expect(response.status).toBe(200);
    expect(payload.items).toEqual([]);
  });

  it("answers 503 when replay storage is unavailable instead of pretending there are no sessions", async () => {
    const { routes } = harness({
      storage: { headChunk: vi.fn(async () => "unavailable" as const) },
    });
    const response = await routes.request("/replay/sessions");

    expect(response.status).toBe(503);
    expect(((await response.json()) as { code?: string }).code).toBe("SERVICE_UNAVAILABLE");
  });

  it("answers 503 with a named code when replay storage is not configured", async () => {
    const { routes } = harness({ storage: null });
    const response = await routes.request("/replay/sessions");

    expect(response.status).toBe(503);
    expect(((await response.json()) as { code?: string }).code).toBe("REPLAY_STORAGE_DOWN");
  });

  it("reuses a first-chunk probe within the availability cache TTL", async () => {
    const { routes, storage } = harness();
    expect((await routes.request("/replay/sessions")).status).toBe(200);
    expect((await routes.request("/replay/sessions")).status).toBe(200);
    expect(storage.headChunk).toHaveBeenCalledTimes(1);
  });

  it("clears the availability cache after a manual retention apply", async () => {
    const { routes, storage } = harness();
    expect((await routes.request("/replay/sessions")).status).toBe(200);
    expect((await routes.request("/replay/sessions")).status).toBe(200);
    expect(storage.headChunk).toHaveBeenCalledTimes(1);

    const applied = await routes.request("/replay/retention/apply", { method: "POST" });
    expect(applied.status).toBe(200);
    expect((await routes.request("/replay/sessions")).status).toBe(200);
    expect(storage.headChunk).toHaveBeenCalledTimes(2);
  });

  it("rejects a malformed cursor instead of silently starting a different page", async () => {
    const { routes } = harness();
    const response = await routes.request("/replay/sessions?cursor=not-a-cursor");

    expect(response.status).toBe(400);
    expect(((await response.json()) as { code?: string }).code).toBe("INVALID_CURSOR");
  });

  it("rejects an unparseable date window with a named error", async () => {
    const { routes } = harness();
    const response = await routes.request("/replay/sessions?from=not-a-date");

    expect(response.status).toBe(400);
    expect(((await response.json()) as { code?: string }).code).toBe("INVALID_DATE_FILTER");
  });
});

describe("replay chunk reads", () => {
  it("answers a stored chunk with its events", async () => {
    const { routes } = harness();
    const key = CHUNK_EVENT.meta.storageKey;
    const response = await routes.request(`/replay/chunks/${key}`);

    expect(response.status).toBe(200);
    expect(((await response.json()) as unknown[]).length).toBe(3);
  });

  it("answers 404 when the blob is gone — the state the UI must explain instead of a blank card", async () => {
    const { routes } = harness({
      storage: { getChunk: vi.fn(async () => ({ state: "missing" as const })) },
    });
    const response = await routes.request(`/replay/chunks/${CHUNK_EVENT.meta.storageKey}`);

    expect(response.status).toBe(404);
    expect(((await response.json()) as { code?: string }).code).toBe("NOT_FOUND");
  });

  it("answers 503, not 404, when the store is configured but down", async () => {
    // An outage used to be swallowed into `null` -> 404 -> "these chunks expired", which is the opposite of the truth.
    const { routes } = harness({
      storage: {
        getChunk: vi.fn(async () => ({
          state: "unavailable" as const,
          message: "Replay storage is unavailable at http://127.0.0.1:30900",
        })),
      },
    });

    const response = await routes.request(`/replay/chunks/${CHUNK_EVENT.meta.storageKey}`);

    expect(response.status).toBe(503);
    expect((await response.json()) as Record<string, unknown>).toMatchObject({
      code: "REPLAY_STORAGE_DOWN",
    });
  });

  it("answers 403 for another org's key", async () => {
    const { routes } = harness();
    const response = await routes.request("/replay/chunks/replays/org-2/session/chunk-1.json.gz");

    expect(response.status).toBe(403);
  });

  it("answers a HEAD probe without a body, and 404 for a missing blob", async () => {
    const present = harness();
    const headPresent = await present.routes.request(
      `/replay/chunks/${CHUNK_EVENT.meta.storageKey}`,
      {
        method: "HEAD",
      },
    );
    expect(headPresent.status).toBe(200);

    const missing = harness({ storage: { headChunk: vi.fn(async () => "missing" as const) } });
    const headMissing = await missing.routes.request(
      `/replay/chunks/${CHUNK_EVENT.meta.storageKey}`,
      { method: "HEAD" },
    );
    expect(headMissing.status).toBe(404);
  });

  it("answers 503 and names the storage when it is not configured", async () => {
    const { routes } = harness({ storage: null });
    const response = await routes.request(`/replay/chunks/${CHUNK_EVENT.meta.storageKey}`);

    expect(response.status).toBe(503);
    const body = (await response.json()) as { error?: string; code?: string };
    expect(body.code).toBe("REPLAY_STORAGE_DOWN");
    expect(body.error).toContain("Replay storage is unavailable");
  });
});

describe("replay retention routes", () => {
  it("reads the default policy and its usage", async () => {
    const { routes } = harness();
    const response = await routes.request("/replay/retention");
    const payload = await data<unknown>(response);

    expect(response.status).toBe(200);
    expect(analyticsReplayRouteTable.retention.response.safeParse(payload).success).toBe(true);
    expect(payload).toMatchObject({
      policy: { retentionDays: 30, source: "default" },
      usage: { sessions: 1, chunks: 1, expiredSessions: 1 },
    });
  });

  it("honours a raised limit after it is saved", async () => {
    const { routes } = harness();
    const put = await routes.request("/replay/retention", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ retentionDays: 365 }),
    });
    expect(put.status).toBe(200);

    const reread = await routes.request("/replay/retention");
    const payload = await data<{ policy: { retentionDays: number; source: string } }>(reread);
    expect(payload.policy).toMatchObject({ retentionDays: 365, source: "tenant" });
  });

  it("refuses an over-max request with a named error, before any write", async () => {
    const { routes } = harness();
    const response = await routes.request("/replay/retention", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ retentionDays: 99_999 }),
    });

    expect(response.status).toBe(400);
    expect((await response.json()) as Record<string, unknown>).toMatchObject({
      code: "REPLAY_RETENTION_OUT_OF_RANGE",
      details: { field: "retentionDays" },
    });
  });

  it("refuses an indefinite window by name", async () => {
    const { routes } = harness();
    const response = await routes.request("/replay/retention", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ keepIndefinitely: true }),
    });

    expect(response.status).toBe(400);
    expect(((await response.json()) as { code?: string }).code).toBe(
      "REPLAY_RETENTION_UNENFORCEABLE",
    );
  });

  it("applies the policy: expired rows and their blobs are removed together", async () => {
    const { routes, storage, service } = harness();
    const response = await routes.request("/replay/retention/apply", { method: "POST" });
    const payload = await data<unknown>(response);

    expect(response.status).toBe(200);
    expect(analyticsReplayRouteTable.retentionApply.response.safeParse(payload).success).toBe(true);
    expect(payload).toMatchObject({
      skipped: null,
      expiredChunks: 1,
      expiredSessions: 1,
      removedBlobs: 1,
      removedRows: 1,
    });
    expect(storage.deleteChunks).toHaveBeenCalledWith(["replays/org-1/old/chunk-1.json.gz"]);
    expect(service.deleteReplayChunkEvents).toHaveBeenCalledWith("org-1", ["evt-1"]);
  });

  it("reports storage_unavailable instead of pretending a purge ran", async () => {
    const { routes } = harness({ storage: null });
    const response = await routes.request("/replay/retention/apply", { method: "POST" });
    const payload = await data<{ skipped: string }>(response);

    expect(response.status).toBe(200);
    expect(payload.skipped).toBe("storage_unavailable");
  });

  it("refuses to purge when the stored policy cannot be read, and deletes nothing (P0)", async () => {
    // The failure this pins: a transient bucket error used to read as "no policy" -> 30-day default -> purge. A 365-day tenant
    // would lose a year of recordings to one 500. Destructive paths fail closed.
    const { routes, storage, service } = harness({
      policyStorage: {
        readPolicy: async () => {
          throw new Error("S3 500");
        },
        writePolicy: async () => undefined,
      },
    });

    const response = await routes.request("/replay/retention/apply", { method: "POST" });

    expect(response.status).toBe(503);
    expect((await response.json()) as Record<string, unknown>).toMatchObject({
      code: "REPLAY_RETENTION_STORAGE_UNAVAILABLE",
      details: { policyState: "unreadable" },
    });
    expect(storage.deleteChunks).not.toHaveBeenCalled();
    expect(service.deleteReplayChunkEvents).not.toHaveBeenCalled();
    expect(service.ingestServerEvent).not.toHaveBeenCalled();
  });

  it("answers 400 for a malformed retention body instead of a 500", async () => {
    const { routes } = harness();
    const response = await routes.request("/replay/retention", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: "{not json",
    });

    expect(response.status).toBe(400);
    expect(((await response.json()) as { code?: string }).code).toBe("VALIDATION_ERROR");
  });

  it("never serves the retention policy object through the chunk route", async () => {
    const { routes, storage } = harness();
    const response = await routes.request("/replay/chunks/replays/org-1/retention.json");

    expect(response.status).toBe(404);
    expect(storage.getChunk).not.toHaveBeenCalled();
  });

  it("keeps a row whose blob the store refused, so the blob is never orphaned", async () => {
    const { routes, service } = harness({
      storage: {
        deleteChunks: vi.fn(async (keys: string[]) => ({ removedKeys: [], failedKeys: keys })),
      },
    });

    const response = await routes.request("/replay/retention/apply", { method: "POST" });
    const payload = await data<{
      removedBlobs: number;
      failedBlobs: number;
      removedRows: number;
    }>(response);

    // Blobs-first only protects the data if a refused blob also keeps its row: deleting the row would leave an orphan nobody
    // can find again.
    expect(payload).toMatchObject({ removedBlobs: 0, failedBlobs: 1, removedRows: 0 });
    expect(service.deleteReplayChunkEvents).not.toHaveBeenCalled();
  });

  it("audits a policy change and a purge with the actor and the numbers", async () => {
    const { routes, service } = harness();

    await routes.request("/replay/retention", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ retentionDays: 90 }),
    });
    await routes.request("/replay/retention/apply", { method: "POST" });

    const calls = service.ingestServerEvent.mock.calls as Array<[string, Record<string, unknown>]>;
    const updated = calls.find(([type]) => type === "session_replay.retention.updated");
    const applied = calls.find(([type]) => type === "session_replay.retention.applied");

    expect(updated?.[1]).toMatchObject({
      orgId: "org-1",
      actorId: "actor-1",
      after: { retentionDays: 90 },
    });
    expect(applied?.[1]).toMatchObject({
      orgId: "org-1",
      actorId: "actor-1",
      removedRows: 1,
      removedBlobs: 1,
    });
  });
});
