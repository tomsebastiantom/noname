import type { ReplaySessionSummary as ContractReplaySessionSummary } from "@noname/contracts";
import type { UserIdentityResolver } from "../../kernel/auth/user-identity";
import { ServiceUnavailableError } from "../../kernel/errors/domain-error";
import { type CursorCodec, pageFromRows } from "../../kernel/http/pagination";
import { mapWithConcurrency } from "../../platform/concurrency";
import { noteSwallowed } from "../../platform/swallowed";
import {
  ANALYTICS_REPLAY_SESSIONS_CURSOR_KIND,
  lazyAnalyticsCursorCodec,
  replaySessionsFingerprint,
} from "./pagination";
import type { AnalyticsEventDTO, AnalyticsService, ReplaySessionCursor } from "./ports";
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
  /** Keyset position from the previous page's `nextCursor`; invalid/absent means the first page. */
  cursor?: ReplaySessionCursor | null;
  /** Test/deployment codec injection; defaults to the shared env-configured codec lazily. */
  cursorCodec?: CursorCodec;
  /**
   * Ask the blob store whether sampled chunks still exist. Every chunk is independently playable (Meta +
   * FullSnapshot at its start), so a present sample keeps the session even when the first chunk is gone. A
   * session whose sampled chunks are all missing is hidden. `unavailable` (or a probe exception) with no present
   * sample is an outage, not data loss: the list throws a 503 so the console can show a storage-unavailable state
   * instead of an empty list.
   */
  isAvailable?: (storageKey: string) => Promise<"present" | "missing" | "unavailable">;
  now?: Date;
}

export interface ReplaySessionsPage {
  items: ReplaySessionSummary[];
  retention: ReplayRetentionPolicy;
  /** Opaque next-page key; `null` when this is the final page. */
  nextCursor: string | null;
}

const USER_ID_RE = /^[a-zA-Z0-9._-]{1,128}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{1,253}$/;
const DAY_MS = 86_400_000;
const REPLAY_PROBE_CONCURRENCY = 8;
/** Chunk positions sampled per session: first, middle and last (all chunks when there are no more than this). */
const REPLAY_AVAILABILITY_SAMPLES = 3;

function replayAvailabilitySampleKeys(keys: readonly string[]): string[] {
  if (keys.length <= REPLAY_AVAILABILITY_SAMPLES) return [...keys];
  const last = keys.length - 1;
  const middle = Math.floor(last / 2);
  return [...new Set([keys[0], keys[middle], keys[last]])].filter(
    (key): key is string => typeof key === "string" && key.length > 0,
  );
}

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
    "query" | "listReplaySessionRefs" | "loadReplaySessionIdentities"
  >,
  identity: Pick<UserIdentityResolver, "resolveMany" | "findIdByEmail">,
  retention: ReplayRetentionPolicy,
  orgId: string,
  options: ListReplaySessionsOptions = {},
): Promise<ReplaySessionsPage> {
  const limit = options.limit ?? 50;
  const now = options.now ?? new Date();
  const userFilter = options.userFilter ?? null;
  const cursorCodec = options.cursorCodec ?? lazyAnalyticsCursorCodec();
  const fingerprint = replaySessionsFingerprint({
    userFilter,
    from: options.from ?? null,
    to: options.to ?? null,
  });

  let effectiveFilter: ReplayUserFilter | null = userFilter;
  if (userFilter?.userEmail) {
    const resolved = await identity.findIdByEmail(orgId, userFilter.userEmail);
    if (!resolved) return { items: [], retention, nextCursor: null };
    effectiveFilter = { userId: resolved };
  }

  // Keyset page selection: ask for one extra row to learn whether another page exists. A page can end up with fewer
  // visible sessions after retention/blob filtering; the cursor still advances over the raw page, so no session is
  // skipped and no offset scan is needed.
  const pageRefs = await service.listReplaySessionRefs(orgId, {
    limit: limit + 1,
    from: options.from ?? undefined,
    to: options.to ?? undefined,
    cursor: options.cursor ?? undefined,
    userFilter: effectiveFilter ?? undefined,
  });
  const builtPage = pageFromRows(
    pageRefs,
    limit,
    (ref) => [ref.lastTimestamp, ref.sessionId] as const,
    {
      codec: cursorCodec,
      kind: ANALYTICS_REPLAY_SESSIONS_CURSOR_KIND,
      fingerprint,
    },
  );
  const page = builtPage.items;
  const nextCursor = builtPage.nextCursor;
  if (page.length === 0) return { items: [], retention, nextCursor: null };
  const sessionIds = page.map((ref) => ref.sessionId);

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
  if (sessions.length === 0) return { items: [], retention, nextCursor };

  // A session is playable while any chunk blob is present (each chunk opens with Meta + FullSnapshot), so sample
  // the first, middle and last chunk instead of treating a missing first chunk as a missing recording. A store
  // outage (or a failed probe) with no present sample is not data loss: throw 503 so the console can show a
  // storage-unavailable state instead of claiming the tenant has no recordings.
  if (options.isAvailable) {
    const probe = options.isAvailable;
    const availability = await mapWithConcurrency(
      sessions,
      REPLAY_PROBE_CONCURRENCY,
      async (session) => {
        let inconclusive = false;
        for (const key of replayAvailabilitySampleKeys(session.storageKeys)) {
          try {
            const state = await probe(key);
            if (state === "present") return true;
            if (state === "unavailable") inconclusive = true;
          } catch (cause) {
            noteSwallowed("analytics.replay-availability-probe", cause);
            inconclusive = true;
          }
        }
        if (inconclusive) throw new ServiceUnavailableError("Replay storage is unavailable.");
        return false;
      },
    );
    sessions = sessions.filter((_, index) => availability[index]);
  }
  if (sessions.length === 0) return { items: [], retention, nextCursor };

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
    items: sessions.map((session) => {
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
    nextCursor,
  };
}
