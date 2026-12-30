import type { Queue } from "bullmq";
import { type CursorCodec, pageFromRows } from "../../kernel/http/pagination";
import { injectTraceCarrier } from "../../kernel/runtime/bullmq-trace";
import { enrichFrontendErrorMeta } from "./error-issues";
import {
  ANALYTICS_ERROR_ISSUES_CURSOR_KIND,
  ANALYTICS_SESSIONS_CURSOR_KIND,
  ANALYTICS_EVENTS_CURSOR_KIND,
  analyticsEventsFingerprint,
  analyticsSessionsFingerprint,
  errorIssuesFingerprint,
  lazyAnalyticsCursorCodec,
} from "./pagination";
import type {
  AnalyticsEventDTO,
  AnalyticsService,
  AnalyticsStorage,
  ErrorIssueCursor,
  ErrorIssueFilters,
} from "./ports";
import { type AnalyticsJobData, analyticsIngestBatchSize, chunkAnalyticsEvents } from "./queue";

/**
 * Events that must be durable before the call returns: state changes whose loss would make the audit trail a lie.
 * Everything else may ride the ingest queue.
 */
const AUDIT_EVENTS = new Set([
  "runtime.transition",
  "task.failed",
  "session_replay.retention.updated",
  "session_replay.retention.applied",
]);

function stringDimension(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function versionDimension(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function serverSessionId(value: unknown): string {
  const sessionId = stringDimension(value);
  return sessionId &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sessionId)
    ? sessionId
    : "";
}

function serverAttributionDimensions(data: Record<string, unknown>) {
  return {
    audienceKey: stringDimension(data.audienceKey),
    audienceDefinitionVersion: versionDimension(data.audienceDefinitionVersion),
    bindingId: stringDimension(data.bindingId),
    bindingVersion: versionDimension(data.bindingVersion),
    decisionId: stringDimension(data.decisionId),
    pageKey: stringDimension(data.pageKey),
    locale: stringDimension(data.locale),
  };
}

export function createAnalyticsService(
  storage: AnalyticsStorage,
  queue: Queue<AnalyticsJobData>,
  options: {
    /** Test/deployment injection; defaults to the shared env-configured codec lazily. */
    cursorCodec?: CursorCodec;
  } = {},
): AnalyticsService {
  type TrackInput = Parameters<AnalyticsService["track"]>[1];
  const cursorCodec = options.cursorCodec ?? lazyAnalyticsCursorCodec();

  function buildFrontendEvent(orgId: string, input: TrackInput): AnalyticsEventDTO {
    const meta = input.meta ?? {};
    return {
      eventId: crypto.randomUUID(),
      orgId,
      eventType: input.eventType,
      eventSource: "frontend",
      timestamp: new Date(),
      sessionId: input.sessionId,
      schemaId: input.schemaId ?? null,
      variantId: input.variantId ?? null,
      audienceKey: null,
      audienceDefinitionVersion: null,
      bindingId: null,
      bindingVersion: null,
      decisionId: null,
      pageKey: null,
      locale: null,
      // Error issue identity is server-owned and derived from normalized fields, so a client cannot
      // split or merge its own issues by sending a fingerprint. No other event type is rewritten.
      meta: input.eventType === "frontend.error" ? enrichFrontendErrorMeta(meta) : meta,
    };
  }

  return {
    async track(orgId, input) {
      const event = buildFrontendEvent(orgId, input);
      await queue.add("ingest", { orgId, events: [event], ...injectTraceCarrier() });
      return { eventId: event.eventId, accepted: true };
    },

    async trackBatch(orgId, inputs) {
      const events = inputs.map((input) => buildFrontendEvent(orgId, input));
      // Chunk into batched jobs: one Redis round trip and one ClickHouse INSERT per chunk, instead
      // of one of each per event. The job payload is the batch, so nothing is held in process
      // memory between accepting the request and the write landing.
      const chunks = chunkAnalyticsEvents(events, analyticsIngestBatchSize());
      if (chunks.length > 0) {
        await queue.addBulk(
          chunks.map((chunk) => ({
            name: "ingest",
            data: { orgId, events: chunk, ...injectTraceCarrier() },
          })),
        );
      }
      return events.map((event) => ({ eventId: event.eventId, accepted: true }));
    },

    async ingestServerEvent(eventType, data) {
      const orgId = (data as any).orgId || "";
      if (!orgId) return;

      const event: AnalyticsEventDTO = {
        eventId: crypto.randomUUID(),
        orgId,
        eventType,
        eventSource: "server",
        timestamp: new Date(),
        sessionId: serverSessionId(data.sessionId),
        schemaId: stringDimension(data.schemaId),
        variantId: stringDimension(data.variantId),
        ...serverAttributionDimensions(data),
        meta: data,
      };

      if (AUDIT_EVENTS.has(eventType)) {
        await storage.ingest(event);
      } else {
        await queue.add("ingest", { orgId, events: [event], ...injectTraceCarrier() });
      }
    },

    async query(filters) {
      return storage.query(filters);
    },

    async listEvents(filters, page) {
      const rows = await storage.query({
        ...filters,
        limit: page.limit + 1,
        ...(page.position ? { cursor: page.position } : {}),
      });
      return pageFromRows(
        rows,
        page.limit,
        (row) => [row.timestamp.toISOString(), row.eventId] as const,
        {
          codec: cursorCodec,
          kind: ANALYTICS_EVENTS_CURSOR_KIND,
          fingerprint: analyticsEventsFingerprint(filters),
        },
      );
    },

    async aggregate(filters) {
      return storage.aggregate(filters);
    },

    async summarize(filters) {
      return storage.summarize(filters);
    },

    async listAnalyticsSessions(filters, page) {
      const rows = await storage.listAnalyticsSessions({
        ...filters,
        limit: page.limit + 1,
        ...(page.position ? { cursor: page.position } : {}),
      });
      return pageFromRows(rows, page.limit, (row) => [row.lastTimestamp, row.sessionId] as const, {
        codec: cursorCodec,
        kind: ANALYTICS_SESSIONS_CURSOR_KIND,
        fingerprint: analyticsSessionsFingerprint(filters),
      });
    },

    async listAnalyticsPeople(filters) {
      return storage.listAnalyticsPeople(filters);
    },

    async listErrorIssues(
      filters: ErrorIssueFilters,
      page: { limit: number; position: ErrorIssueCursor | null },
    ) {
      const rows = await storage.listErrorIssues(filters, {
        limit: page.limit + 1,
        position: page.position,
      });
      return pageFromRows(rows, page.limit, (row) => [row.lastSeen, row.issueId] as const, {
        codec: cursorCodec,
        kind: ANALYTICS_ERROR_ISSUES_CURSOR_KIND,
        fingerprint: errorIssuesFingerprint(filters),
      });
    },

    async conversionRates(filters) {
      return storage.conversionRates(filters);
    },

    async segmentEvents(filters) {
      return storage.segmentEvents(filters);
    },

    async listReplaySessionRefs(orgId, options) {
      return storage.listReplaySessionRefs(orgId, options);
    },

    async loadReplaySessionIdentities(orgId, sessionIds) {
      return storage.loadReplaySessionIdentities(orgId, sessionIds);
    },

    async listReplayChunkRows(orgId) {
      return storage.listReplayChunkRows(orgId);
    },

    async deleteReplayChunkEvents(orgId, eventIds) {
      return storage.deleteReplayChunkEvents(orgId, eventIds);
    },

    async listReplayOrgIds() {
      return storage.listReplayOrgIds();
    },
  };
}
