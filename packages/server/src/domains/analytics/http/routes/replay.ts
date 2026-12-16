import { PERMISSIONS } from "@noname/auth";
import { analyticsReplayRouteTable, replaySessionsQuerySchema } from "@noname/contracts";
import type { Context, Hono } from "hono";
import { ValidationError } from "../../../../kernel/errors/domain-error";
import { parsePageQuery, parsePageRequest } from "../../../../kernel/http/pagination";
import { parseWire } from "../../../../kernel/http/parsed-response";
import { notFound, ok } from "../../../../kernel/http/respond";
import { getUserId } from "../../../../platform/org";
import { noteSwallowed } from "../../../../platform/swallowed";
import { requirePermission } from "../../../auth/http/middleware";
import { createZitadelReplayUserDirectory } from "../../adapters/zitadel-user-directory";
import { sharedReplayAvailabilityCache } from "../../replay-availability-cache";
import { createReplayIdentityResolver } from "../../replay-identity";
import { assertReplayStorageKey, isReplayPolicyKey } from "../../replay-ingest";
import {
  applyReplayRetention,
  ReplayRetentionError,
  summarizeReplayUsage,
} from "../../replay-retention";
import { createReplayRetentionStore } from "../../replay-retention-store";
import {
  ANALYTICS_REPLAY_SESSIONS_CURSOR_KIND,
  assertReplaySessionCursorPosition,
  lazyAnalyticsCursorCodec,
  replaySessionsFingerprint,
} from "../../pagination";
import {
  listReplaySessions,
  parseReplayUserFilter,
} from "../../replay-sessions";
import { describeReplayStorage, replayStorageUnavailableMessage } from "../../replay-storage";
import { denyUnlessSessionReplay, requireTrustedOrgId } from "../read-guards";
import type { AnalyticsRouteDeps } from "./deps";

function replayChunkKeyFromPath(path: string): string {
  const marker = "/replay/chunks/";
  const idx = path.indexOf(marker);
  if (idx === -1) return "";
  return decodeURIComponent(path.slice(idx + marker.length));
}

/** Retention is a **write** that deletes recordings: the view role is not enough to change it. */
async function denyUnlessReplayAdmin(c: Context) {
  const view = await denyUnlessSessionReplay(c);
  if (view) return view;
  const manage = await requirePermission(c, PERMISSIONS.TENANT_MANAGE);
  return manage instanceof Response ? manage : null;
}

function invalidDateResponse(c: Context, field: string, value: string) {
  return c.json(
    {
      error: `Invalid ${field} date: ${value} is not an ISO instant`,
      code: "INVALID_DATE_FILTER",
      details: { field, value },
    },
    400,
  );
}

export function registerAnalyticsReplayRoutes(routes: Hono, deps: AnalyticsRouteDeps): void {
  const { service, replayStorage } = deps;
  const retentionStore = deps.replay?.retention ?? createReplayRetentionStore(replayStorage);
  const identity =
    deps.replay?.identity ?? createReplayIdentityResolver(createZitadelReplayUserDirectory());
  const now = deps.replay?.now ?? (() => new Date());
  const storage = () => describeReplayStorage(replayStorage);
  const availabilityCache = sharedReplayAvailabilityCache();

  routes.get("/replay/sessions", async (c) => {
    const denied = await denyUnlessSessionReplay(c);
    if (denied) return denied;
    const orgId = requireTrustedOrgId(c);
    if (orgId instanceof Response) return orgId;

    const parsedQuery = replaySessionsQuerySchema.safeParse(c.req.query());
    if (!parsedQuery.success) {
      if (
        parsedQuery.error.issues.some(
          (issue) => issue.path[0] === "limit" || issue.path[0] === "cursor",
        )
      ) {
        // Named INVALID_PAGE_LIMIT / INVALID_CURSOR errors come from the shared parser.
        parsePageQuery(c, { defaultLimit: 50, maxLimit: 100 });
      }
      const issue = parsedQuery.error.issues[0];
      throw new ValidationError(
        issue?.path.join(".") || "query",
        issue?.message ?? "invalid replay sessions query",
      );
    }
    const userFilter = parseReplayUserFilter({
      userId: parsedQuery.data.userId,
      userEmail: parsedQuery.data.userEmail,
      q: parsedQuery.data.q,
    });
    if (
      (parsedQuery.data.userId || parsedQuery.data.userEmail || parsedQuery.data.q) &&
      userFilter === null
    ) {
      return c.json({ error: "Invalid user search filter" }, 400);
    }

    const from = parsedQuery.data.from;
    const to = parsedQuery.data.to;
    const fromAt = from ? new Date(from) : null;
    const toAt = to ? new Date(to) : null;
    if (from && Number.isNaN(fromAt?.getTime())) return invalidDateResponse(c, "from", from);
    if (to && Number.isNaN(toAt?.getTime())) return invalidDateResponse(c, "to", to);
    const cursorCodec = deps.cursorCodec ?? lazyAnalyticsCursorCodec();
    const request = parsePageRequest(c, {
      codec: cursorCodec,
      kind: ANALYTICS_REPLAY_SESSIONS_CURSOR_KIND,
      fingerprint: replaySessionsFingerprint({ userFilter, from: fromAt, to: toAt }),
      defaultLimit: 50,
      maxLimit: 100,
    });
    const position =
      request.position === null
        ? null
        : assertReplaySessionCursorPosition(request.position);
    const cursor = position
      ? { lastTimestamp: position[0], sessionId: position[1] }
      : null;

    const storageInfo = storage();
    const blobStorage = replayStorage;
    if (!blobStorage) {
      return c.json(
        {
          error: replayStorageUnavailableMessage(storageInfo.endpoint),
          code: "REPLAY_STORAGE_DOWN",
        },
        503,
      );
    }
    const policy = await retentionStore.get(orgId);
    const page = await listReplaySessions(service, identity, policy, orgId, {
      limit: request.limit,
      userFilter,
      from: fromAt,
      to: toAt,
      cursor,
      cursorCodec,
      isAvailable: (key) =>
        availabilityCache.resolve(key, (nextKey) => blobStorage.headChunk(nextKey)),
      now: now(),
    });

    return ok(
      c,
      parseWire(
        analyticsReplayRouteTable.sessions.response,
        {
          items: page.items,
          nextCursor: page.nextCursor,
          retention: page.retention,
          storage: storageInfo,
        },
        "replay sessions",
      ),
    );
  });

  /**
   * One registration for GET and HEAD (`routes.get`, so the contract census counts it; Hono routes HEAD to the GET handler).
   * HEAD is the "missing blob" badge: one HEAD, never one chunk read per row.
   */
  routes.get("/replay/chunks/*", async (c) => {
    const denied = await denyUnlessSessionReplay(c);
    if (denied) return denied;
    const orgId = requireTrustedOrgId(c);
    if (orgId instanceof Response) return orgId;
    if (!replayStorage) {
      if (c.req.method === "HEAD") return c.body(null, 503);
      return c.json(
        { error: replayStorageUnavailableMessage(storage().endpoint), code: "REPLAY_STORAGE_DOWN" },
        503,
      );
    }

    const storageKey = replayChunkKeyFromPath(c.req.path);
    if (!storageKey || !assertReplayStorageKey(orgId, storageKey)) {
      if (c.req.method === "HEAD") return c.body(null, 403);
      return c.json({ error: "Forbidden" }, 403);
    }
    // The retention policy shares the org prefix but is not a recording; serving it through the playback path would publish
    // configuration as if it were a chunk.
    if (isReplayPolicyKey(storageKey)) {
      if (c.req.method === "HEAD") return c.body(null, 404);
      return notFound(c, "Replay chunk not found");
    }

    if (c.req.method === "HEAD") {
      const existence = await replayStorage.headChunk(storageKey);
      if (existence === "unavailable") return c.body(null, 503);
      return c.body(null, existence === "present" ? 200 : 404);
    }

    const read = await replayStorage.getChunk(storageKey);
    if (read.state === "unavailable") {
      return c.json({ error: read.message, code: "REPLAY_STORAGE_DOWN" }, 503);
    }
    if (read.state === "missing") {
      return notFound(c, "Replay chunk not found");
    }
    return c.body(read.body, 200, { "Content-Type": "application/json" });
  });

  async function retentionView(orgId: string) {
    const policy = await retentionStore.get(orgId);
    const rows = await service.listReplayChunkRows(orgId);
    return {
      policy,
      usage: summarizeReplayUsage(rows, policy, now()),
      storage: storage(),
    };
  }

  routes.get("/replay/retention", async (c) => {
    const denied = await denyUnlessSessionReplay(c);
    if (denied) return denied;
    const orgId = requireTrustedOrgId(c);
    if (orgId instanceof Response) return orgId;

    return ok(
      c,
      parseWire(
        analyticsReplayRouteTable.retention.response,
        await retentionView(orgId),
        "replay retention",
      ),
    );
  });

  routes.put("/replay/retention", async (c) => {
    const denied = await denyUnlessReplayAdmin(c);
    if (denied) return denied;
    const orgId = requireTrustedOrgId(c);
    if (orgId instanceof Response) return orgId;
    const actorId = getUserId(c);

    // A malformed body is the caller's mistake, and this route must answer 400 for it rather than letting JSON.parse reach the
    // global handler (which is not installed in every composition/test).
    let body: unknown;
    try {
      body = await c.req.json();
    } catch (cause) {
      // A malformed body is the caller's mistake, but it is still a signal worth recording before answering 400.
      noteSwallowed("analytics.replay-retention-body", cause);
      return c.json({ error: "malformed JSON body", code: "VALIDATION_ERROR" }, 400);
    }
    const before = await retentionStore.get(orgId);
    try {
      // The store validates against the tenant's current policy before it writes, so a refusal costs no request to the bucket.
      const after = await retentionStore.put(orgId, body);
      // The audit is part of the write, not a side effect of it: a settings change that deletes recordings later must name who
      // made it and what it changed. There is no admin audit table in this tree, so it is recorded as a server analytics event.
      await service.ingestServerEvent("session_replay.retention.updated", {
        orgId,
        actorId,
        before: {
          retentionDays: before.retentionDays,
          maxBytes: before.maxBytes,
          source: before.source,
          state: before.state,
        },
        after: { retentionDays: after.retentionDays, maxBytes: after.maxBytes },
      });
    } catch (error) {
      if (error instanceof ReplayRetentionError) {
        return c.json(
          { error: error.message, code: error.code, details: error.details },
          error.httpStatus,
        );
      }
      throw error;
    }

    return ok(
      c,
      parseWire(
        analyticsReplayRouteTable.retentionUpdate.response,
        await retentionView(orgId),
        "replay retention",
      ),
    );
  });

  routes.post("/replay/retention/apply", async (c) => {
    const denied = await denyUnlessReplayAdmin(c);
    if (denied) return denied;
    const orgId = requireTrustedOrgId(c);
    if (orgId instanceof Response) return orgId;
    const actorId = getUserId(c);

    // Fail closed: the policy must be *known*, not merely displayable. A read failure or an invalid stored object answers 503
    // and performs zero deletes — running with the 30-day default would delete recordings a tenant asked to keep.
    let policy: Awaited<ReturnType<typeof retentionStore.resolveForPurge>>;
    try {
      policy = await retentionStore.resolveForPurge(orgId);
    } catch (error) {
      if (error instanceof ReplayRetentionError) {
        return c.json(
          { error: error.message, code: error.code, details: error.details },
          error.httpStatus,
        );
      }
      throw error;
    }
    const base = {
      retentionDays: policy.retentionDays,
      maxBytes: policy.maxBytes,
    };

    if (!replayStorage) {
      return ok(
        c,
        parseWire(
          analyticsReplayRouteTable.retentionApply.response,
          {
            ...base,
            expiredChunks: 0,
            expiredSessions: 0,
            evictedSessions: 0,
            removedBlobs: 0,
            failedBlobs: 0,
            removedRows: 0,
            removedBytes: 0,
            overCap: false,
            skipped: "storage_unavailable",
          },
          "replay retention apply",
        ),
      );
    }

    const rows = await service.listReplayChunkRows(orgId);
    if (rows.length === 0) {
      return ok(
        c,
        parseWire(
          analyticsReplayRouteTable.retentionApply.response,
          {
            ...base,
            expiredChunks: 0,
            expiredSessions: 0,
            evictedSessions: 0,
            removedBlobs: 0,
            failedBlobs: 0,
            removedRows: 0,
            removedBytes: 0,
            overCap: false,
            skipped: "no_replays",
          },
          "replay retention apply",
        ),
      );
    }

    const result = await applyReplayRetention({
      policy,
      now: now(),
      listRows: async () => rows,
      sizeOf: (key) => replayStorage.sizeOf(key),
      headChunk: (key) => replayStorage.headChunk(key),
      deleteBlobs: (keys) => replayStorage.deleteChunks(keys),
      deleteRows: (eventIds) => service.deleteReplayChunkEvents(orgId, eventIds),
    });
    // A purge changes blob existence; any probe cached before it must not keep a deleted recording playable.
    availabilityCache.clear();

    // Audited after the run with what it actually removed — the numbers a reviewer would ask for. A failure here surfaces as a
    // 500; the run is idempotent, so a retry records the audit and deletes nothing new.
    await service.ingestServerEvent("session_replay.retention.applied", {
      orgId,
      actorId,
      policy: { retentionDays: policy.retentionDays, maxBytes: policy.maxBytes },
      ...result,
    });

    return ok(
      c,
      parseWire(
        analyticsReplayRouteTable.retentionApply.response,
        { ...base, ...result, skipped: null },
        "replay retention apply",
      ),
    );
  });
}
