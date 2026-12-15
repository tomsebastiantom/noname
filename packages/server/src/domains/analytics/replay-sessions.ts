import type { ReplaySessionSummary as ContractReplaySessionSummary } from "@noname/contracts";
import { ServiceUnavailableError } from "../../kernel/errors/domain-error";
import { noteSwallowed } from "../../platform/swallowed";
import type { AnalyticsEventDTO, AnalyticsService } from "./ports";
import type { ReplayIdentityResolver } from "./replay-identity";
import type { ReplayRetentionPolicy } from "./replay-retention";

export interface ReplaySessionIdentity {
  userId: string | null;
  identifiedMidSession: boolean;
}

/** The wire shape is the domain shape (CON-03 §5.1): one declaration, in the contract. */
export type ReplaySessionSummary = ContractReplaySessionSummary;

export interface ReplayUserFilter {
  userId?: string;
  userEmail?: string;
}

export interface ListReplaySessionsOptions {
  limit?: number;
  userFilter?: ReplayUserFilter | null;
  /** Inclusive lower bound on the chunk timestamp (the "date range" filter). */
  from?: Date | null;
  /** Inclusive upper bound. */
  to?: Date | null;
  /**
   * Ask the blob store whether the first chunk still exists. Only `present` sessions are returned; a missing blob
   * hides the session. `unavailable` (or a probe exception) is an outage, not data loss: the list throws a 503 so the
   * console can show a storage-unavailable state instead of an empty list.
   */
  isAvailable?: (storageKey: string) => Promise<"present" | "missing" | "unavailable">;
  now?: Date;
}

export interface ReplaySessionsPage {
  sessions: ReplaySessionSummary[];
  retention: ReplayRetentionPolicy;
}

const USER_ID_RE = /^[a-zA-Z0-9._-]{1,128}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{1,253}$/;
const DAY_MS = 86_400_000;

/** Parse optional `userId`, `userEmail`, or combined `q` search params. */
export function parseReplayUserFilter(search: {
  userId?: string;
  userEmail?: string;
  q?: string;
}): ReplayUserFilter | null {
  const userId = search.userId?.trim();
  const userEmail = search.userEmail?.trim().toLowerCase();
  const q = search.q?.trim();

  if (userId) {
    if (!USER_ID_RE.test(userId)) return null;
    return { userId };
  }
  if (userEmail) {
    if (!EMAIL_RE.test(userEmail)) return null;
    return { userEmail };
  }
  if (!q) return null;

  if (q.includes("@")) {
    const normalized = q.toLowerCase();
    if (!EMAIL_RE.test(normalized)) return null;
    return { userEmail: normalized };
  }
  if (!USER_ID_RE.test(q)) return null;
  return { userId: q };
}

interface SessionAccumulator {
  sessionId: string;
  chunkCount: number;
  firstTimestamp: string;
  lastTimestamp: string;
  storageKeys: string[];
}

/**
 * Collapse chunk events into sessions.
 *
 * `storageKeys` is ordered **oldest → newest**. The ClickHouse query is `ORDER BY timestamp DESC` (the list wants the newest
 * sessions), so the accumulator cannot rely on row order: it collects `(timestamp, key)` pairs and sorts. The contract forbids
 * more keys than chunks, and a chunk row may legitimately carry no key (an ingest that could not write the blob), so keys are
 * de-duplicated and never outnumber the rows that produced them.
 */
export function groupReplayChunkEvents(
  events: AnalyticsEventDTO[],
  options: { retentionDays?: number; now?: Date } = {},
): ReplaySessionSummary[] {
  const bySession = new Map<
    string,
    SessionAccumulator & { keyed: Array<{ ts: number; key: string }> }
  >();

  for (const event of events) {
    const sessionId = event.sessionId || "unknown";
    const storageKey = typeof event.meta.storageKey === "string" ? event.meta.storageKey : null;
    const ts = event.timestamp.toISOString();
    const existing = bySession.get(sessionId);
    if (existing) {
      existing.chunkCount += 1;
      if (ts < existing.firstTimestamp) existing.firstTimestamp = ts;
      if (ts > existing.lastTimestamp) existing.lastTimestamp = ts;
      if (storageKey) existing.keyed.push({ ts: event.timestamp.getTime(), key: storageKey });
    } else {
      bySession.set(sessionId, {
        sessionId,
        chunkCount: 1,
        firstTimestamp: ts,
        lastTimestamp: ts,
        storageKeys: [],
        keyed: storageKey ? [{ ts: event.timestamp.getTime(), key: storageKey }] : [],
      });
    }
  }

  const now = options.now ?? new Date();
  const cutoff =
    options.retentionDays === undefined ? null : now.getTime() - options.retentionDays * DAY_MS;

  return [...bySession.values()]
    .sort((a, b) => b.lastTimestamp.localeCompare(a.lastTimestamp))
    .map((row) => {
      const ordered = [...row.keyed]
        .sort((a, b) => (a.ts === b.ts ? a.key.localeCompare(b.key) : a.ts - b.ts))
        .map((entry) => entry.key);
      return {
        sessionId: row.sessionId,
        chunkCount: row.chunkCount,
        firstTimestamp: row.firstTimestamp,
        lastTimestamp: row.lastTimestamp,
        storageKeys: [...new Set(ordered)],
        userId: null,
        userEmail: null,
        userDisplayName: null,
        identifiedMidSession: false,
        retentionExpired: cutoff === null ? false : new Date(row.lastTimestamp).getTime() < cutoff,
        available: true,
      };
    });
}

/**
 * The replay list, with the two filters the findings ask for and identity resolved from the directory.
 *
 * An email search resolves to an id **before** the query: the alternative was matching `meta.userEmail`, which is (a) empty
 * for every recorded event and (b) client-supplied if it ever is not.
 */
export async function listReplaySessions(
  service: Pick<
    AnalyticsService,
    "query" | "listReplaySessionIds" | "listReplaySessionIdsForUser" | "loadReplaySessionIdentities"
  >,
  identity: Pick<ReplayIdentityResolver, "resolveMany" | "findIdByEmail">,
  retention: ReplayRetentionPolicy,
  orgId: string,
  options: ListReplaySessionsOptions = {},
): Promise<ReplaySessionsPage> {
  const limit = options.limit ?? 500;
  const now = options.now ?? new Date();
  const userFilter = options.userFilter ?? null;

  let effectiveFilter: ReplayUserFilter | null = userFilter;
  if (userFilter?.userEmail) {
    const resolved = await identity.findIdByEmail(orgId, userFilter.userEmail);
    if (!resolved) return { sessions: [], retention };
    effectiveFilter = { userId: resolved };
  }

  // The page is selected **by session**, ordered by last activity: applying the limit to chunk rows let one busy session fill
  // the whole page and hide every other visitor. A user filter keeps its own (stitched) id source.
  const sessionIds = effectiveFilter?.userId
    ? await service.listReplaySessionIdsForUser(orgId, { userId: effectiveFilter.userId })
    : await service.listReplaySessionIds(orgId, {
        limit,
        from: options.from ?? undefined,
        to: options.to ?? undefined,
      });
  if (sessionIds.length === 0) return { sessions: [], retention };

  const events = await service.query({
    orgId,
    eventType: "session_replay.chunk",
    sessionIds,
    from: options.from ?? undefined,
    to: options.to ?? undefined,
    // Bounded by rows, so a session with thousands of chunks cannot make one page unbounded.
    limit: Math.max(limit * 50, 2_000),
  });

  let sessions = groupReplayChunkEvents(events, { retentionDays: retention.retentionDays, now });
  // Only sessions that can actually play belong in the console list. A row with no storage key, or one already past
  // the retention window, is hidden before we spend a blob probe on it.
  sessions = sessions.filter(
    (session) => session.storageKeys.length > 0 && !session.retentionExpired,
  );
  if (sessions.length === 0) return { sessions: [], retention };

  // A missing first chunk hides the session. A store outage (or a failed probe) is not data loss: throw 503 so the
  // console can show a storage-unavailable state instead of claiming the tenant has no recordings.
  if (options.isAvailable) {
    const probe = options.isAvailable;
    const availability = await Promise.all(
      sessions.map(async (session) => {
        const key = session.storageKeys[0];
        if (!key) return false;
        try {
          const state = await probe(key);
          if (state === "unavailable") {
            throw new ServiceUnavailableError("Replay storage is unavailable.");
          }
          return state === "present";
        } catch (cause) {
          if (cause instanceof ServiceUnavailableError) throw cause;
          noteSwallowed("analytics.replay-availability-probe", cause);
          throw new ServiceUnavailableError("Replay storage is unavailable.");
        }
      }),
    );
    sessions = sessions.filter((_, index) => availability[index]);
  }
  if (sessions.length === 0) return { sessions: [], retention };

  const identities = await service.loadReplaySessionIdentities(
    orgId,
    sessions.map((session) => session.sessionId),
  );
  const userIds = [
    ...new Set(
      sessions
        .map((session) => identities[session.sessionId]?.userId)
        .filter((id): id is string => typeof id === "string" && id.length > 0),
    ),
  ];
  const resolved = await identity.resolveMany(orgId, userIds);
  const profiles: Record<string, { email: string | null; displayName: string | null } | null> = {};
  for (const [userId, value] of Object.entries(resolved)) {
    profiles[userId] = value ? { email: value.email, displayName: value.displayName } : null;
  }

  return {
    sessions: sessions.map((session) => {
      const identity = identities[session.sessionId];
      const userId = identity?.userId ?? null;
      const profile = userId ? (profiles[userId] ?? null) : null;
      return {
        ...session,
        userId,
        userEmail: profile?.email ?? null,
        userDisplayName: profile?.displayName ?? null,
        identifiedMidSession: identity?.identifiedMidSession ?? false,
        retentionExpired: false,
        available: true,
      };
    }),
    retention,
  };
}
