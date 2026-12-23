import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetUserIdentityCacheForTests } from "../../kernel/auth/user-identity";
import { ServiceUnavailableError } from "../../kernel/errors/domain-error";
import { createCursorCodec } from "../../kernel/http/pagination";
import { ANALYTICS_REPLAY_SESSIONS_CURSOR_KIND, replaySessionsFingerprint } from "./pagination";
import type { AnalyticsEventDTO } from "./ports";
import { defaultRetentionPolicy } from "./replay-retention";
import {
  groupReplayChunkEvents,
  listReplaySessions,
  parseReplayUserFilter,
} from "./replay-sessions";

const CODEC = createCursorCodec({ keys: [{ version: "test", secret: "33".repeat(32) }] });

function decodeCursor(
  token: string | null,
  filters: {
    userFilter?: { userId?: string; userEmail?: string } | null;
    from?: Date | null;
    to?: Date | null;
  } = {},
): readonly [string, string] {
  if (!token) throw new Error("expected a continuation cursor");
  return CODEC.decode<readonly [string, string]>(token, {
    kind: ANALYTICS_REPLAY_SESSIONS_CURSOR_KIND,
    fingerprint: replaySessionsFingerprint({
      userFilter: filters.userFilter ?? null,
      from: filters.from ?? null,
      to: filters.to ?? null,
    }),
  });
}

beforeEach(() => {
  resetUserIdentityCacheForTests();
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
  it("groups chunks by session, records both bounds and sorts by last activity", () => {
    const grouped = groupReplayChunkEvents([
      chunk("s1", "2026-01-01T10:00:00Z", "replays/org-1/s1/a.json"),
      chunk("s1", "2026-01-01T11:00:00Z", "replays/org-1/s1/b.json"),
      chunk("s2", "2026-01-01T12:00:00Z", "replays/org-1/s2/a.json"),
    ]);
    expect(grouped).toHaveLength(2);
    expect(grouped[0]?.sessionId).toBe("s2");
    expect(grouped[1]?.chunkCount).toBe(2);
    expect(grouped[1]?.firstTimestamp).toBe("2026-01-01T10:00:00.000Z");
    expect(grouped[1]?.lastTimestamp).toBe("2026-01-01T11:00:00.000Z");
    expect(grouped[1]?.storageKeys).toHaveLength(2);
  });

  it("orders storageKeys oldest first even when the query returned them newest first", () => {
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

describe("listReplaySessions", () => {
  const now = new Date("2026-12-05T12:00:00Z");
  const policy = defaultRetentionPolicy();

  function service(events: AnalyticsEventDTO[]) {
    return {
      query: vi.fn(async () => events),
      listReplaySessionRefs: vi.fn(async () => [
        { sessionId: "s1", lastTimestamp: "2026-12-04T10:00:00.000Z" },
      ]),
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

  function anonymousIdentity() {
    return {
      resolveMany: vi.fn(async () => ({})),
      findIdByEmail: vi.fn(async () => null),
    };
  }

  it("returns flat sessions with identity resolved from the directory", async () => {
    const svc = service([chunk("s1", "2026-12-04T10:00:00Z", "replays/org-1/s1/a.json")]);

    const page = await listReplaySessions(svc, identity(), policy, "org-1", { now });

    expect(page.items).toHaveLength(1);
    expect(page.items[0]).toMatchObject({
      sessionId: "s1",
      userEmail: "editor@zitadel.localhost",
      userDisplayName: "Editor",
      userId: "u1",
    });
  });

  it("resolves an email search to an id before querying, never to an event field", async () => {
    const svc = service([chunk("s1", "2026-12-04T10:00:00Z", "replays/org-1/s1/a.json")]);
    const dir = identity();

    const page = await listReplaySessions(svc, dir, policy, "org-1", {
      userFilter: { userEmail: "editor@zitadel.localhost" },
      now,
    });

    expect(dir.findIdByEmail).toHaveBeenCalledWith("org-1", "editor@zitadel.localhost");
    expect(svc.listReplaySessionRefs).toHaveBeenCalledWith(
      "org-1",
      expect.objectContaining({ userFilter: { userId: "u1" } }),
    );
    expect(svc.query).toHaveBeenCalledWith(
      expect.objectContaining({ orgId: "org-1", sessionIds: ["s1"] }),
    );
    expect(page.items[0]?.userEmail).toBe("editor@zitadel.localhost");
  });

  it("returns an empty list when the email belongs to nobody, without querying events", async () => {
    const svc = service([]);
    const dir = { resolveMany: vi.fn(), findIdByEmail: vi.fn(async () => null) };

    const page = await listReplaySessions(svc, dir, policy, "org-1", {
      userFilter: { userEmail: "nobody@example.com" },
      now,
    });

    expect(page.items).toEqual([]);
    expect(svc.query).not.toHaveBeenCalled();
  });

  it("hides sessions with no storage key and sessions past retention", async () => {
    const svc = {
      query: vi.fn(async () => [
        chunk("old", "2026-10-01T10:00:00Z", "replays/org-1/old/a.json"),
        chunk("keyless", "2026-12-04T10:00:00Z", null),
        chunk("live", "2026-12-04T11:00:00Z", "replays/org-1/live/a.json"),
      ]),
      listReplaySessionRefs: vi.fn(async () => [
        { sessionId: "old", lastTimestamp: "2026-10-01T10:00:00.000Z" },
        { sessionId: "keyless", lastTimestamp: "2026-12-04T10:00:00.000Z" },
        { sessionId: "live", lastTimestamp: "2026-12-04T11:00:00.000Z" },
      ]),
      loadReplaySessionIdentities: vi.fn(async () => ({})),
    };

    const page = await listReplaySessions(svc, anonymousIdentity(), policy, "org-1", { now });

    expect(page.items.map((session) => session.sessionId)).toEqual(["live"]);
  });

  it("returns only sessions whose first chunk is present and keeps their recording status", async () => {
    const svc = {
      query: vi.fn(async () => [
        chunk("present", "2026-12-04T10:00:00Z", "replays/org-1/present/a.json"),
        chunk("missing", "2026-12-04T11:00:00Z", "replays/org-1/missing/a.json"),
      ]),
      listReplaySessionRefs: vi.fn(async () => [
        { sessionId: "present", lastTimestamp: "2026-12-04T10:00:00.000Z" },
        { sessionId: "missing", lastTimestamp: "2026-12-04T11:00:00.000Z" },
      ]),
      loadReplaySessionIdentities: vi.fn(async () => ({})),
    };
    const isAvailable = vi.fn(async (key: string) =>
      key.includes("/present/") ? ("present" as const) : ("missing" as const),
    );

    const page = await listReplaySessions(svc, anonymousIdentity(), policy, "org-1", {
      isAvailable,
      now,
    });

    expect(isAvailable).toHaveBeenCalledTimes(2);
    expect(page.items.map((session) => session.sessionId)).toEqual(["present"]);
  });

  it("keeps a session whose first chunk is gone when a later chunk is still present", async () => {
    const svc = {
      query: vi.fn(async () => [
        chunk("split", "2026-12-04T10:00:00Z", "replays/org-1/split/a.json"),
        chunk("split", "2026-12-04T10:01:00Z", "replays/org-1/split/b.json"),
      ]),
      listReplaySessionRefs: vi.fn(async () => [
        { sessionId: "split", lastTimestamp: "2026-12-04T10:01:00.000Z" },
      ]),
      loadReplaySessionIdentities: vi.fn(async () => ({})),
    };
    const isAvailable = vi.fn(async (key: string) =>
      key.endsWith("/b.json") ? ("present" as const) : ("missing" as const),
    );

    const page = await listReplaySessions(svc, anonymousIdentity(), policy, "org-1", {
      isAvailable,
      now,
    });

    expect(page.items.map((session) => session.sessionId)).toEqual(["split"]);
    expect(isAvailable).toHaveBeenCalledWith("replays/org-1/split/a.json");
    expect(isAvailable).toHaveBeenCalledWith("replays/org-1/split/b.json");
  });

  it("throws a storage-unavailable error instead of presenting an empty or stale list", async () => {
    const svc = service([chunk("s1", "2026-12-04T10:00:00Z", "replays/org-1/s1/a.json")]);

    await expect(
      listReplaySessions(svc, anonymousIdentity(), policy, "org-1", {
        isAvailable: async () => "unavailable",
        now,
      }),
    ).rejects.toBeInstanceOf(ServiceUnavailableError);
  });

  it("passes the date window to the query, not to the page", async () => {
    const svc = service([]);
    const from = new Date("2026-12-01T00:00:00Z");
    const to = new Date("2026-12-02T00:00:00Z");

    await listReplaySessions(svc, identity(), policy, "org-1", { from, to, now });

    expect(svc.query).toHaveBeenCalledWith(expect.objectContaining({ from, to }));
  });

  it("returns a keyset cursor across pages and asks for one extra ref", async () => {
    const refs = [
      { sessionId: "s3", lastTimestamp: "2026-12-04T12:00:00.000Z" },
      { sessionId: "s2", lastTimestamp: "2026-12-04T11:00:00.000Z" },
      { sessionId: "s1", lastTimestamp: "2026-12-04T10:00:00.000Z" },
    ];
    const allEvents = [
      chunk("s3", "2026-12-04T12:00:00Z", "replays/org-1/s3/a.json"),
      chunk("s2", "2026-12-04T11:00:00Z", "replays/org-1/s2/a.json"),
      chunk("s1", "2026-12-04T10:00:00Z", "replays/org-1/s1/a.json"),
    ];
    const svc = {
      query: vi.fn(async (filters: { sessionIds?: string[] }) =>
        allEvents.filter((event) => filters.sessionIds?.includes(event.sessionId)),
      ),
      listReplaySessionRefs: vi.fn(async () => refs),
      loadReplaySessionIdentities: vi.fn(async () => ({})),
    };

    const page = await listReplaySessions(svc, anonymousIdentity(), policy, "org-1", {
      limit: 2,
      cursorCodec: CODEC,
      now,
    });

    expect(svc.listReplaySessionRefs).toHaveBeenCalledWith(
      "org-1",
      expect.objectContaining({ limit: 3 }),
    );
    expect(page.items.map((session) => session.sessionId)).toEqual(["s3", "s2"]);
    expect(decodeCursor(page.nextCursor)).toEqual(["2026-12-04T11:00:00.000Z", "s2"]);

    await listReplaySessions(svc, anonymousIdentity(), policy, "org-1", {
      limit: 2,
      cursor: { lastTimestamp: "2026-12-04T11:00:00.000Z", sessionId: "s2" },
      cursorCodec: CODEC,
      now,
    });
    expect(svc.listReplaySessionRefs).toHaveBeenLastCalledWith(
      "org-1",
      expect.objectContaining({
        cursor: { lastTimestamp: "2026-12-04T11:00:00.000Z", sessionId: "s2" },
      }),
    );
  });

  it("keeps the keyset cursor when some rows of a page are hidden", async () => {
    const events = [
      chunk("visible", "2026-12-04T12:00:00Z", "replays/org-1/visible/a.json"),
      chunk("keyless", "2026-12-04T11:00:00Z", null),
      chunk("later-page", "2026-12-04T10:00:00Z", "replays/org-1/later/a.json"),
    ];
    const refs = [
      { sessionId: "visible", lastTimestamp: "2026-12-04T12:00:00.000Z" },
      { sessionId: "keyless", lastTimestamp: "2026-12-04T11:00:00.000Z" },
      { sessionId: "later-page", lastTimestamp: "2026-12-04T10:00:00.000Z" },
    ];
    const svc = {
      query: vi.fn(async (filters: { sessionIds?: string[] }) =>
        events.filter((event) => filters.sessionIds?.includes(event.sessionId)),
      ),
      listReplaySessionRefs: vi.fn(async () => refs),
      loadReplaySessionIdentities: vi.fn(async () => ({})),
    };

    const page = await listReplaySessions(svc, anonymousIdentity(), policy, "org-1", {
      limit: 2,
      cursorCodec: CODEC,
      now,
    });

    expect(page.items.map((session) => session.sessionId)).toEqual(["visible"]);
    expect(decodeCursor(page.nextCursor)).toEqual(["2026-12-04T11:00:00.000Z", "keyless"]);
  });
});
