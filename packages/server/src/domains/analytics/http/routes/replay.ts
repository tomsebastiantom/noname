import { PERMISSIONS } from "@noname/auth";
import { analyticsReplayRouteTable } from "@noname/contracts";
import type { Context, Hono } from "hono";
import { parseLimitOffset } from "../../../../kernel/http/pagination";
import { parseWire } from "../../../../kernel/http/parsed-response";
import { notFound, ok } from "../../../../kernel/http/respond";
import { requirePermission } from "../../../auth/http/middleware";
import { createZitadelReplayUserDirectory } from "../../adapters/zitadel-user-directory";
import { createReplayIdentityResolver } from "../../replay-identity";
import { assertReplayStorageKey } from "../../replay-ingest";
import {
  applyReplayRetention,
  ReplayRetentionError,
  summarizeReplayUsage,
} from "../../replay-retention";
import { createReplayRetentionStore } from "../../replay-retention-store";
import { listReplaySessions, parseReplayUserFilter } from "../../replay-sessions";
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

  routes.get("/replay/sessions", async (c) => {
    const denied = await denyUnlessSessionReplay(c);
    if (denied) return denied;
    const orgId = requireTrustedOrgId(c);
    if (orgId instanceof Response) return orgId;

    const { limit } = parseLimitOffset(c, { defaultLimit: 500, maxLimit: 500 });
    const userFilter = parseReplayUserFilter({
      userId: c.req.query("userId"),
      userEmail: c.req.query("userEmail"),
      q: c.req.query("q"),
    });
    if (
      (c.req.query("userId") || c.req.query("userEmail") || c.req.query("q")) &&
      userFilter === null
    ) {
      return c.json({ error: "Invalid user search filter" }, 400);
    }

    const from = c.req.query("from");
    const to = c.req.query("to");
    const fromAt = from ? new Date(from) : null;
    const toAt = to ? new Date(to) : null;
    if (from && Number.isNaN(fromAt?.getTime())) return invalidDateResponse(c, "from", from);
    if (to && Number.isNaN(toAt?.getTime())) return invalidDateResponse(c, "to", to);

    const hasChunks = c.req.query("hasChunks") === "1" || c.req.query("hasChunks") === "true";
    const policy = await retentionStore.get(orgId);
    const page = await listReplaySessions(service, identity, policy, orgId, {
      limit,
      userFilter,
      from: fromAt,
      to: toAt,
      hasChunks,
      now: now(),
    });

    return ok(
      c,
      parseWire(
        analyticsReplayRouteTable.sessions.response,
        { visitors: page.visitors, retention: page.retention, storage: storage() },
        "replay sessions",
      ),
    );
  });

  /**
   * One registration for GET and HEAD.
   *
   * Hono routes a HEAD request to the GET handler, so a separate `routes.on(["HEAD"], …)` never ran and the "missing blob" probe
   * downloaded the whole chunk (or answered 200 with a body). HEAD is the whole point: the badge must cost one HEAD, not one
   * chunk read per row.
   */
  routes.on(["GET", "HEAD"], "/replay/chunks/*", async (c) => {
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

    if (c.req.method === "HEAD") {
      const exists = await replayStorage.headChunk(storageKey);
      return c.body(null, exists ? 200 : 404);
    }

    const json = await replayStorage.getChunk(storageKey);
    if (json === null) {
      return notFound(c, "Replay chunk not found");
    }
    return c.body(json, 200, { "Content-Type": "application/json" });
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

    const body = await c.req.json();
    try {
      // The store validates against the tenant's current policy before it writes, so a refusal costs no request to the bucket.
      await retentionStore.put(orgId, body);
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

    const policy = await retentionStore.get(orgId);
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
      deleteBlobs: (keys) => replayStorage.deleteChunks(keys),
      deleteRows: (eventIds) => service.deleteReplayChunkEvents(orgId, eventIds),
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
