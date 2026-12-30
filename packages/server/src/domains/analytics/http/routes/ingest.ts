import { gzipSync } from "node:zlib";
import { analyticsIngestRouteTable } from "@noname/contracts";
import type { Hono } from "hono";
import { parseWire } from "../../../../kernel/http/parsed-response";
import { created } from "../../../../kernel/http/respond";
import { getUserId, requireHeaderOrgId } from "../../../../platform/org";
import { noteSwallowed } from "../../../../platform/swallowed";
import { serverEnvironment, serverRelease } from "../../../../platform/deployment";
import { enrichEventMeta, parseTrackIngest, sanitizeFrontendEvent } from "../../browser-ingest";
import { SpanIngestError, browserSpansToStored, parseSpanIngest } from "../../browser-span-ingest";
import { isGzipBuffer, parseReplayIngestBody } from "../../replay-ingest";
import type { AnalyticsRouteDeps } from "./deps";

export function registerAnalyticsIngestRoutes(routes: Hono, deps: AnalyticsRouteDeps): void {
  const { service, replayStorage } = deps;

  routes.post("/track", async (c) => {
    const body = await c.req.json();
    const { events } = parseTrackIngest(body);
    const orgId = requireHeaderOrgId(c);
    if (orgId instanceof Response) return orgId;
    if (events.length === 0) {
      return c.json({ error: "no events" }, 400);
    }
    const headerUserId = getUserId(c);
    const attributed = events.map((event) => {
      const sanitized = sanitizeFrontendEvent(event);
      return {
        ...sanitized,
        meta: enrichEventMeta(headerUserId, sanitized.meta),
      };
    });
    const results =
      attributed.length === 1
        ? [await service.track(orgId, attributed[0]!)]
        : await service.trackBatch(orgId, attributed);
    return created(
      c,
      parseWire(
        analyticsIngestRouteTable.events.response,
        { accepted: results.length },
        "analytics event ingest",
      ),
    );
  });

  routes.post("/replay", async (c) => {
    const raw = Buffer.from(await c.req.arrayBuffer());
    const contentType = c.req.header("Content-Type") ?? undefined;
    const orgId = requireHeaderOrgId(c);
    if (orgId instanceof Response) return orgId;

    let sessionId: string;
    let timestamp: number;
    let events: unknown[];
    try {
      const parsed = parseReplayIngestBody(raw, contentType);
      sessionId = parsed.sessionId;
      timestamp = parsed.timestamp;
      events = parsed.events;
    } catch (cause) {
      noteSwallowed("analytics.replay-payload", cause);
      return c.json({ error: "invalid replay payload" }, 400);
    }

    const gzipStored =
      contentType?.includes("application/gzip") === true ||
      contentType?.includes("application/x-gzip") === true ||
      isGzipBuffer(raw);
    let storageKey: string | null = null;
    /** Stored (possibly compressed) bytes — the retention cap sums this, so it is measured, never estimated. */
    let storedBytes: number | null = null;

    if (replayStorage && events.length > 0) {
      const chunkId = `${timestamp}-${crypto.randomUUID().slice(0, 8)}`;
      const eventsJson = JSON.stringify(events);
      const storeBody = gzipStored
        ? gzipSync(Buffer.from(eventsJson, "utf8"))
        : Buffer.from(eventsJson, "utf8");
      storageKey = await replayStorage.putChunk(orgId, sessionId, chunkId, storeBody, gzipStored);
      storedBytes = storeBody.byteLength;
    }

    await service.track(orgId, {
      eventType: "session_replay.chunk",
      sessionId,
      meta: enrichEventMeta(getUserId(c), {
        eventCount: events.length,
        timestamp,
        storageKey,
        // Omitted rather than null when nothing was stored: an absent size is "unknown", and a JSON null would read as 0.
        ...(storedBytes === null ? {} : { bytes: storedBytes }),
        compressed: gzipStored,
      }),
    });
    return created(
      c,
      parseWire(
        analyticsIngestRouteTable.chunk.response,
        { accepted: true },
        "analytics chunk ingest",
      ),
    );
  });

  routes.post("/spans", async (c) => {
    const orgId = requireHeaderOrgId(c);
    if (orgId instanceof Response) return orgId;

    let body: unknown;
    try {
      body = await c.req.json();
    } catch (cause) {
      noteSwallowed("analytics.span-payload", cause);
      return c.json({ error: "invalid span payload" }, 400);
    }

    const nowMs = Date.now();
    let spans;
    try {
      spans = parseSpanIngest(body, nowMs).spans;
    } catch (cause) {
      if (cause instanceof SpanIngestError) {
        return c.json({ error: "invalid span payload" }, 400);
      }
      throw cause;
    }

    const records = browserSpansToStored(spans, {
      orgId,
      userId: getUserId(c),
      release: serverRelease(),
      environment: serverEnvironment(),
      nowMs,
    });
    try {
      if (!deps.spanStore) {
        noteSwallowed(
          "analytics.span-store",
          new Error("analytics routes were registered without a span store"),
        );
        return c.json({ error: "span store unavailable" }, 503);
      }
      await deps.spanStore.write(records);
    } catch (cause) {
      noteSwallowed("analytics.span-store", cause);
      return c.json({ error: "span store unavailable" }, 503);
    }
    return created(
      c,
      parseWire(
        analyticsIngestRouteTable.spans.response,
        { accepted: records.length },
        "analytics span ingest",
      ),
    );
  });
}
