import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AnalyticsEventDTO } from "./ports";
import { resetReplayIdentityCacheForTests } from "./replay-identity";
import { defaultRetentionPolicy } from "./replay-retention";
import {
  groupReplayChunkEvents,
  groupReplayVisitors,
  listReplaySessions,
  parseReplayUserFilter,
} from "./replay-sessions";

beforeEach(() => {
  resetReplayIdentityCacheForTests();
});

describe("parseReplayUserFilter", () => {
  it("accepts userId", () => {
    expect(parseReplayUserFilter({ userId: "user-123" })).toEqual({ userId: "user-123" });
  });

  it("accepts userEmail", () => {
    expect(parseReplayUserFilter({ userEmail: "Editor@Example.com" })).toEqual({
      userEmail: "editor@example.com",
    });
  });

  it("routes q with @ to email", () => {
    expect(parseReplayUserFilter({ q: "editor@zitadel.localhost" })).toEqual({
      userEmail: "editor@zitadel.localhost",
    });
  });

  it("routes q without @ to userId", () => {
    expect(parseReplayUserFilter({ q: "zitadel-sub-1" })).toEqual({ userId: "zitadel-sub-1" });
  });

  it("rejects invalid values", () => {
    expect(parseReplayUserFilter({ userId: "../evil" })).toBeNull();
    expect(parseReplayUserFilter({ q: "not-an-email@" })).toBeNull();
  });
});

function chunk(sessionId: string, ts: string, key: string | null): AnalyticsEventDTO {
  return {
    eventId: crypto.randomUUID(),
    orgId: "org-1",
    eventType: "session_replay.chunk",
    eventSource: "frontend",
    timestamp: new Date(ts),
    sessionId,
    schemaId: null,
    variantId: null,
    audienceKey: null,
    audienceDefinitionVersion: null,
    bindingId: null,
    bindingVersion: null,
    decisionId: null,
    pageKey: null,
    locale: null,
    meta: key ? { storageKey: key } : {},
  };
}

describe("groupReplayChunkEvents", () => {
  it("groups chunks by session and sorts sessions by last activity", () => {
    const grouped = groupReplayChunkEvents([
      chunk("s1", "2026-01-01T10:00:00Z", "replays/org-1/s1/a.json"),
      chunk("s1", "2026-01-01T11:00:00Z", "replays/org-1/s1/b.json"),
      chunk("s2", "2026-01-01T12:00:00Z", "replays/org-1/s2/a.json"),
    ]);
    expect(grouped).toHaveLength(2);
    expect(grouped[0]?.sessionId).toBe("s2");
    expect(grouped[1]?.chunkCount).toBe(2);
    expect(grouped[1]?.storageKeys).toHaveLength(2);
  });

  it("orders storageKeys oldest first even when the query returned them newest first", () => {
    // ClickHouse answers `ORDER BY timestamp DESC` (the list wants newest sessions first); the timeline needs the opposite.
    // The parent published the keys in query order, so the "Load chunk" list read backwards.
    const grouped = groupReplayChunkEvents([
      chunk("s1", "2026-01-01T12:00:00Z", "replays/org-1/s1/c.json"),
      chunk("s1", "2026-01-01T11:00:00Z", "replays/org-1/s1/b.json"),
      chunk("s1", "2026-01-01T10:00:00Z", "replays/org-1/s1/a.json"),
    ]);
    expect(grouped[0]?.storageKeys).toEqual([
      "replays/org-1/s1/a.json",
      "replays/org-1/s1/b.json",
      "replays/org-1/s1/c.json",
    ]);
  });

  it("marks a session expired only when its last chunk is past the window", () => {
    const now = new Date("2026-12-05T12:00:00Z");
    const [expired] = groupReplayChunkEvents(
      [
        chunk("old", "2026-10-01T10:00:00Z", "replays/org-1/old/a.json"),
        chunk("old", "2026-10-01T11:00:00Z", "replays/org-1/old/b.json"),
      ],
      { retentionDays: 30, now },
    );
    const [live] = groupReplayChunkEvents(
      [chunk("new", "2026-12-04T10:00:00Z", "replays/org-1/new/a.json")],
      { retentionDays: 30, now },
    );
    expect(expired?.retentionExpired).toBe(true);
    expect(live?.retentionExpired).toBe(false);
  });
});

describe("groupReplayVisitors", () => {
  const now = new Date("2026-12-05T12:00:00Z");

  it("collapses several sessions of one identified user into one visitor row", () => {
    const sessions = groupReplayChunkEvents([
      chunk("s1", "2026-12-01T10:00:00Z", "replays/org-1/s1/a.json"),
      chunk("s2", "2026-12-03T10:00:00Z", "replays/org-1/s2/a.json"),
      chunk("s2", "2026-12-03T11:00:00Z", "replays/org-1/s2/b.json"),
    ]);

    const visitors = groupReplayVisitors(
      sessions,
      {
        s1: { userId: "u1", identifiedMidSession: true },
        s2: { userId: "u1", identifiedMidSession: false },
      },
      { u1: { email: "editor@zitadel.localhost", displayName: "Editor" } },
      { retentionDays: 30, now },
    );

    expect(visitors).toHaveLength(1);
    expect(visitors[0]).toMatchObject({
      visitorKey: "u:u1",
      identified: true,
      userEmail: "editor@zitadel.localhost",
      userDisplayName: "Editor",
      sessionCount: 2,
      chunkCount: 3,
      lastTimestamp: "2026-12-03T11:00:00.000Z",
    });
    // Sessions inside a visitor are newest first, like the table.
    expect(visitors[0]?.sessions.map((session) => session.sessionId)).toEqual(["s2", "s1"]);
  });

  it("keeps an anonymous session as its own visitor row and never invents an email", () => {
    const sessions = groupReplayChunkEvents([
      chunk("anon-1", "2026-12-04T10:00:00Z", "replays/org-1/anon-1/a.json"),
    ]);

    const visitors = groupReplayVisitors(
      sessions,
      { "anon-1": { userId: null, identifiedMidSession: false } },
      {},
      { retentionDays: 30, now },
    );

    expect(visitors[0]).toMatchObject({
      visitorKey: "s:anon-1",
      identified: false,
      userId: null,
      userEmail: null,
    });
  });

  it("does not treat a visitor as expired when one of their sessions is still live", () => {
    const sessions = groupReplayChunkEvents([
      chunk("s1", "2026-09-01T10:00:00Z", "replays/org-1/s1/a.json"),
      chunk("s2", "2026-12-04T10:00:00Z", "replays/org-1/s2/a.json"),
    ]);

    const visitors = groupReplayVisitors(
      sessions,
      {
        s1: { userId: "u1", identifiedMidSession: false },
        s2: { userId: "u1", identifiedMidSession: false },
      },
      {},
      { retentionDays: 30, now },
    );

    expect(visitors[0]?.retentionExpired).toBe(false);
    expect(
      visitors[0]?.sessions.find((session) => session.sessionId === "s1")?.retentionExpired,
    ).toBe(true);
  });
});

describe("listReplaySessions", () => {
  const now = new Date("2026-12-05T12:00:00Z");
  const policy = defaultRetentionPolicy();

  function service(events: AnalyticsEventDTO[]) {
    return {
      query: vi.fn(async () => events),
      listReplaySessionIdsForUser: vi.fn(async () => ["s1"]),
      listReplaySessionIds: vi.fn(async () => ["s1"]),
      loadReplaySessionIdentities: vi.fn(async () => ({
        s1: { userId: "u1", identifiedMidSession: false },
      })),
    };
  }

  function identity() {
    return {
      resolveMany: vi.fn(async () => ({
        u1: { userId: "u1", email: "editor@zitadel.localhost", displayName: "Editor" },
      })),
      findIdByEmail: vi.fn(async () => "u1"),
    };
  }

  it("resolves an email search to an id before querying, never to an event field", async () => {
    const svc = service([chunk("s1", "2026-12-04T10:00:00Z", "replays/org-1/s1/a.json")]);
    const dir = identity();

    const page = await listReplaySessions(svc, dir, policy, "org-1", {
      userFilter: { userEmail: "editor@zitadel.localhost" },
      now,
    });

    expect(dir.findIdByEmail).toHaveBeenCalledWith("org-1", "editor@zitadel.localhost");
    expect(svc.listReplaySessionIdsForUser).toHaveBeenCalledWith("org-1", { userId: "u1" });
    expect(svc.query).toHaveBeenCalledWith(
      expect.objectContaining({ orgId: "org-1", sessionIds: ["s1"] }),
    );
    expect(page.visitors[0]?.userEmail).toBe("editor@zitadel.localhost");
  });

  it("returns an empty page when the email belongs to nobody, without querying events", async () => {
    const svc = service([]);
    const dir = { resolveMany: vi.fn(), findIdByEmail: vi.fn(async () => null) };

    const page = await listReplaySessions(svc, dir, policy, "org-1", {
      userFilter: { userEmail: "nobody@example.com" },
      now,
    });

    expect(page.visitors).toEqual([]);
    expect(svc.query).not.toHaveBeenCalled();
  });

  it("keeps only sessions with stored chunks when asked", async () => {
    const svc = {
      query: vi.fn(async () => [
        chunk("s1", "2026-12-04T10:00:00Z", "replays/org-1/s1/a.json"),
        chunk("s2", "2026-12-04T11:00:00Z", null),
      ]),
      listReplaySessionIdsForUser: vi.fn(),
      listReplaySessionIds: vi.fn(async () => ["s1", "s2"]),
      loadReplaySessionIdentities: vi.fn(async () => ({})),
    };

    const page = await listReplaySessions(
      svc,
      { resolveMany: vi.fn(async () => ({})), findIdByEmail: vi.fn() },
      policy,
      "org-1",
      { hasChunks: true, now },
    );

    expect(page.visitors.map((visitor) => visitor.visitorKey)).toEqual(["s:s1"]);
  });

  it("passes the date window to the query, not to the page", async () => {
    const svc = service([]);
    const from = new Date("2026-12-01T00:00:00Z");
    const to = new Date("2026-12-02T00:00:00Z");

    await listReplaySessions(svc, identity(), policy, "org-1", { from, to, now });

    expect(svc.query).toHaveBeenCalledWith(expect.objectContaining({ from, to }));
  });
});
