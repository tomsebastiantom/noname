import { context, propagation, SpanStatusCode } from "@opentelemetry/api";
import { W3CTraceContextPropagator } from "@opentelemetry/core";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from "@opentelemetry/sdk-trace-base";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { injectTraceCarrier } from "./bullmq-trace";
import { jobOrgId, runTracedJob } from "./bullmq-workers";

type FakeJob = {
  id: string;
  name: string;
  attemptsMade: number;
  data: Record<string, unknown>;
};

describe("traced BullMQ jobs", () => {
  let exporter: InMemorySpanExporter;
  let tracer: ReturnType<BasicTracerProvider["getTracer"]>;

  beforeAll(() => {
    context.setGlobalContextManager(new AsyncLocalStorageContextManager());
    propagation.setGlobalPropagator(new W3CTraceContextPropagator());
    exporter = new InMemorySpanExporter();
    tracer = new BasicTracerProvider({
      spanProcessors: [new SimpleSpanProcessor(exporter)],
    }).getTracer("queue-test");
  });

  afterEach(() => {
    exporter.reset();
  });

  function producerCarrier(): { carrier: Record<string, string>; spanId: string; traceId: string } {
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

  it("extracts the producer carrier into an active worker span with org and safe job attributes", async () => {
    const produced = producerCarrier();
    const job: FakeJob = {
      id: "job-1",
      name: "ingest",
      attemptsMade: 1,
      data: { orgId: "org-9", secret: "job-payload-secret", ...produced.carrier },
    };
    let childSpanId: string | undefined;

    const result = await runTracedJob(
      "analytics-ingest",
      job as never,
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
    expect(worker?.attributes["bullmq.attempt"]).toBe(2);
    expect(worker?.attributes["messaging.system"]).toBe("bullmq");
    expect(JSON.stringify(worker?.attributes)).not.toContain("job-payload-secret");

    const child = spans.find((span) => span.name === "unit-of-work");
    expect(childSpanId).toBeDefined();
    expect(
      (child as unknown as { parentSpanContext?: { spanId?: string } }).parentSpanContext?.spanId,
    ).toBe(worker?.spanContext().spanId);
  });

  it("leaves a delayed job without a carrier as an honest root", async () => {
    const job: FakeJob = {
      id: "cron-1",
      name: "sweep",
      attemptsMade: 0,
      data: { orgId: "org-cron" },
    };
    await runTracedJob("schedules", job as never, async () => undefined, tracer);

    const worker = exporter
      .getFinishedSpans()
      .find((span) => span.name === "bullmq.process schedules");
    expect(worker).toBeDefined();
    expect(
      (worker as unknown as { parentSpanContext?: { spanId?: string } }).parentSpanContext,
    ).toBeUndefined();
    expect(worker?.attributes["org.id"]).toBe("org-cron");
  });

  it("records a processor failure on the worker span and rethrows for BullMQ retry", async () => {
    const job: FakeJob = {
      id: "job-2",
      name: "ingest",
      attemptsMade: 0,
      data: { orgId: "org-2" },
    };
    const failure = Object.assign(new Error("storage down"), { code: "STORAGE_DOWN" });

    await expect(
      runTracedJob(
        "analytics-ingest",
        job as never,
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

  it("derives tenant from nested analytics events without recording job payloads", () => {
    expect(jobOrgId({ events: [{ orgId: "org-nested" }] })).toBe("org-nested");
    expect(jobOrgId({ orgId: "org-direct" })).toBe("org-direct");
    expect(jobOrgId({ events: [] })).toBeUndefined();
    expect(jobOrgId("not-an-object")).toBeUndefined();
  });
});
