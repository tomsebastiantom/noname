import { context, propagation, SpanStatusCode } from "@opentelemetry/api";
import { W3CTraceContextPropagator } from "@opentelemetry/core";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from "@opentelemetry/sdk-trace-base";
import { DelayedError } from "bullmq";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { SpanRedactionProcessor } from "../../platform/tracing/span-attributes";
import { tracePostgresClient } from "../../platform/tracing/sql";
import { injectTraceCarrier } from "./bullmq-trace";
import { jobOrgId, runTracedJob } from "./bullmq-workers";

type FakeJob = {
  id: string;
  name: string;
  attemptsMade: number;
  data: Record<string, unknown>;
  delay?: number;
  opts?: { delay?: number; repeat?: unknown };
};

function linksOf(span: unknown): Array<{ context: { traceId: string; spanId: string } }> {
  return (span as { links?: Array<{ context: { traceId: string; spanId: string } }> }).links ?? [];
}

describe("traced BullMQ jobs", () => {
  let exporter: InMemorySpanExporter;
  let tracer: ReturnType<BasicTracerProvider["getTracer"]>;

  beforeAll(() => {
    context.setGlobalContextManager(new AsyncLocalStorageContextManager());
    propagation.setGlobalPropagator(new W3CTraceContextPropagator());
    exporter = new InMemorySpanExporter();
    tracer = new BasicTracerProvider({
      spanProcessors: [new SpanRedactionProcessor(new SimpleSpanProcessor(exporter))],
    }).getTracer("queue-test");
  });

  afterEach(() => {
    exporter.reset();
  });

  function producerCarrier(): {
    carrier: Record<string, string>;
    spanId: string;
    traceId: string;
  } {
    return tracer.startActiveSpan("http.producer", (span) => {
      const spanContext = span.spanContext();
      const carrier = injectTraceCarrier();
      span.end();
      return {
        carrier: carrier as Record<string, string>,
        spanId: spanContext.spanId,
        traceId: spanContext.traceId,
      };
    });
  }

  function job(overrides: Partial<FakeJob> = {}): FakeJob {
    return {
      id: "job-1",
      name: "ingest",
      attemptsMade: 0,
      data: { orgId: "org-9" },
      ...overrides,
    };
  }

  it("extracts the producer carrier into an active child worker span with org and safe attributes", async () => {
    const produced = producerCarrier();
    const work = job({
      data: {
        orgId: "org-9",
        secret: "job-payload-secret",
        ...produced.carrier,
      },
    });
    let childSpanId: string | undefined;

    const result = await runTracedJob(
      "analytics-ingest",
      work as never,
      async () => {
        const child = tracer.startSpan("unit-of-work");
        childSpanId = child.spanContext().spanId;
        child.end();
        return "done";
      },
      tracer,
    );

    expect(result).toBe("done");
    const spans = exporter.getFinishedSpans();
    const worker = spans.find((span) => span.name === "bullmq.process analytics-ingest");
    expect(worker).toBeDefined();
    expect(worker?.spanContext().traceId).toBe(produced.traceId);
    expect(
      (worker as unknown as { parentSpanContext?: { spanId?: string } }).parentSpanContext?.spanId,
    ).toBe(produced.spanId);
    expect(worker?.attributes["org.id"]).toBe("org-9");
    expect(worker?.attributes["bullmq.queue"]).toBe("analytics-ingest");
    expect(worker?.attributes["bullmq.job.name"]).toBe("ingest");
    expect(worker?.attributes["bullmq.job.id"]).toBe("job-1");
    expect(worker?.attributes["bullmq.attempt"]).toBe(1);
    expect(worker?.attributes["messaging.system"]).toBe("bullmq");
    expect(JSON.stringify(worker?.attributes)).not.toContain("job-payload-secret");

    const child = spans.find((span) => span.name === "unit-of-work");
    expect(childSpanId).toBeDefined();
    expect(
      (child as unknown as { parentSpanContext?: { spanId?: string } }).parentSpanContext?.spanId,
    ).toBe(worker?.spanContext().spanId);
  });

  it("carries org.id for provider-event, broadcast, analytics and agent job contracts", async () => {
    const shapes: Array<{ queue: string; data: Record<string, unknown>; orgId: string }> = [
      {
        queue: "provider-events",
        data: { orgId: "org-provider", event: { orgId: "org-provider" } },
        orgId: "org-provider",
      },
      {
        queue: "comms-broadcast",
        data: { orgId: "org-broadcast", broadcastId: "broadcast-1" },
        orgId: "org-broadcast",
      },
      {
        queue: "analytics-ingest",
        data: { orgId: "org-analytics", events: [{ orgId: "org-analytics" }] },
        orgId: "org-analytics",
      },
      {
        queue: "agent",
        data: { orgId: "org-agent", taskId: "task-1", type: "orchestrate" },
        orgId: "org-agent",
      },
      {
        queue: "eval",
        data: { orgId: "org-eval", tenantSlug: "tenant-1" },
        orgId: "org-eval",
      },
      {
        queue: "extension-delivery",
        data: { orgId: "org-extension", extension: "ext", event: "e" },
        orgId: "org-extension",
      },
      {
        queue: "comms-tx",
        data: { orgId: "org-comms", deliveryId: "delivery-1" },
        orgId: "org-comms",
      },
      {
        queue: "catalog",
        data: { orgId: "org-catalog", buildId: "build-1" },
        orgId: "org-catalog",
      },
      {
        queue: "provisioning",
        data: { orgId: "org-provisioning" },
        orgId: "org-provisioning",
      },
      {
        queue: "webhooks",
        data: { orgId: "org-webhooks", deliveryId: "delivery-2" },
        orgId: "org-webhooks",
      },
      {
        queue: "workflows",
        data: { orgId: "org-workflows", kind: "event", event: "payment.succeeded" },
        orgId: "org-workflows",
      },
    ];
    for (const shape of shapes) {
      exporter.reset();
      await runTracedJob(
        shape.queue,
        job({ data: shape.data }) as never,
        async () => undefined,
        tracer,
      );
      const worker = exporter
        .getFinishedSpans()
        .find((span) => span.name === `bullmq.process ${shape.queue}`);
      expect(worker?.attributes["org.id"]).toBe(shape.orgId);
    }
    expect(jobOrgId({ event: { orgId: "nested-only" } })).toBeUndefined();
  });

  it("turns a retry into a new root linked to the producer instead of stretching the request trace", async () => {
    const produced = producerCarrier();
    const retry = job({
      attemptsMade: 1,
      data: { orgId: "org-retry", ...produced.carrier },
    });

    await runTracedJob("analytics-ingest", retry as never, async () => undefined, tracer);

    const worker = exporter
      .getFinishedSpans()
      .find((span) => span.name === "bullmq.process analytics-ingest");
    expect(worker).toBeDefined();
    expect(
      (worker as unknown as { parentSpanContext?: { spanId?: string } }).parentSpanContext,
    ).toBeUndefined();
    expect(worker?.spanContext().traceId).not.toBe(produced.traceId);
    expect(linksOf(worker)).toHaveLength(1);
    expect(linksOf(worker)[0]?.context.traceId).toBe(produced.traceId);
    expect(linksOf(worker)[0]?.context.spanId).toBe(produced.spanId);
    expect(worker?.attributes["org.id"]).toBe("org-retry");
    expect(worker?.attributes["bullmq.queue"]).toBe("analytics-ingest");
    expect(worker?.attributes["bullmq.job.name"]).toBe("ingest");
    expect(worker?.attributes["bullmq.attempt"]).toBe(2);
  });

  it("turns a delayed job with a carrier into a new root linked to the producer", async () => {
    const produced = producerCarrier();
    const delayed = job({
      name: "digest",
      opts: { delay: 60_000 },
      data: { orgId: "org-delayed", ...produced.carrier },
    });

    await runTracedJob("notifications", delayed as never, async () => undefined, tracer);

    const worker = exporter
      .getFinishedSpans()
      .find((span) => span.name === "bullmq.process notifications");
    expect(worker).toBeDefined();
    expect(
      (worker as unknown as { parentSpanContext?: { spanId?: string } }).parentSpanContext,
    ).toBeUndefined();
    expect(worker?.spanContext().traceId).not.toBe(produced.traceId);
    expect(linksOf(worker)).toHaveLength(1);
    expect(linksOf(worker)[0]?.context.traceId).toBe(produced.traceId);
    expect(linksOf(worker)[0]?.context.spanId).toBe(produced.spanId);
    expect(worker?.attributes["org.id"]).toBe("org-delayed");
    expect(worker?.attributes["bullmq.job.name"]).toBe("digest");
  });

  it("leaves a delayed job without a carrier as an honest root", async () => {
    const delayed = job({
      id: "cron-1",
      name: "sweep",
      opts: { delay: 30_000 },
      data: { orgId: "org-cron" },
    });
    await runTracedJob("schedules", delayed as never, async () => undefined, tracer);

    const worker = exporter
      .getFinishedSpans()
      .find((span) => span.name === "bullmq.process schedules");
    expect(worker).toBeDefined();
    expect(
      (worker as unknown as { parentSpanContext?: { spanId?: string } }).parentSpanContext,
    ).toBeUndefined();
    expect(linksOf(worker)).toHaveLength(0);
    expect(worker?.attributes["org.id"]).toBe("org-cron");
  });

  it("records a processor failure on the worker span and rethrows for BullMQ retry", async () => {
    const failure = Object.assign(new Error("storage down"), { code: "STORAGE_DOWN" });

    await expect(
      runTracedJob(
        "analytics-ingest",
        job({ data: { orgId: "org-2" } }) as never,
        async () => {
          throw failure;
        },
        tracer,
      ),
    ).rejects.toThrow("storage down");

    const worker = exporter.getFinishedSpans()[0];
    expect(worker?.status.code).toBe(SpanStatusCode.ERROR);
    expect(worker?.attributes["error.type"]).toBe("STORAGE_DOWN");
    expect(worker?.events.some((event) => event.name === "exception")).toBe(true);
  });

  it("treats DelayedError as rescheduling control flow, not a failed execution", async () => {
    await expect(
      runTracedJob(
        "agent",
        job({ name: "orchestrate", data: { orgId: "org-delay" } }) as never,
        async () => {
          throw new DelayedError();
        },
        tracer,
      ),
    ).rejects.toBeInstanceOf(DelayedError);

    const worker = exporter.getFinishedSpans()[0];
    expect(worker?.status.code).toBe(SpanStatusCode.UNSET);
    expect(worker?.events).toHaveLength(0);
    expect(worker?.attributes["error.type"]).toBeUndefined();
    expect(worker?.attributes["org.id"]).toBe("org-delay");
  });

  it("redacts a failing DB child's bind value from the worker parent span", async () => {
    const dbError = new Error('invalid input syntax for type integer: "998877"');
    const db = {
      unsafe: (_query: string, _params?: unknown[]): unknown => Promise.reject(dbError),
    };
    const traced = tracePostgresClient(db, tracer);

    await expect(
      runTracedJob(
        "analytics-ingest",
        job({ data: { orgId: "org-db" } }) as never,
        () => traced.unsafe("select $1::int", ["998877"]),
        tracer,
      ),
    ).rejects.toThrow("998877");

    const spans = exporter.getFinishedSpans();
    expect(spans.some((span) => span.name === "bullmq.process analytics-ingest")).toBe(true);
    expect(spans.some((span) => span.name === "SQL SELECT")).toBe(true);
    const exported = JSON.stringify(
      spans.map((span) => ({
        name: span.name,
        attributes: span.attributes,
        events: span.events,
        status: span.status,
      })),
    );
    expect(exported).not.toContain("998877");
  });
});
