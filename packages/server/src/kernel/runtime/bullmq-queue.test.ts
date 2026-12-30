import { SpanKind, SpanStatusCode, trace } from "@opentelemetry/api";
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from "@opentelemetry/sdk-trace-base";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const add = vi.fn(async (_name: string, _data: unknown) => ({ id: "job-1" }));
const addBulk = vi.fn(async (jobs: unknown[]) => jobs);
const close = vi.fn(async () => undefined);

vi.mock("bullmq", () => ({
  Queue: class {
    add = add;
    addBulk = addBulk;
    close = close;
    constructor(public name: string) {}
  },
}));
vi.mock("./redis", () => ({ getRedisConnection: () => ({}) }));

import { getBullmqQueue } from "./bullmq-queue";

describe("Queue publish spans", () => {
  let exporter: InMemorySpanExporter;
  let restoreTracer: (() => void) | undefined;

  beforeAll(() => {
    exporter = new InMemorySpanExporter();
    const tracer = new BasicTracerProvider({
      spanProcessors: [new SimpleSpanProcessor(exporter)],
    }).getTracer("queue-publish-test");
    const spy = vi.spyOn(trace, "getTracer").mockReturnValue(tracer);
    restoreTracer = () => spy.mockRestore();
  });

  afterEach(() => {
    exporter.reset();
    add.mockClear();
    addBulk.mockClear();
    close.mockClear();
  });

  afterAll(() => {
    restoreTracer?.();
  });

  it("wraps queue.add in a PRODUCER publish span and preserves the enqueue", async () => {
    const queue = getBullmqQueue("publish-add");
    await queue.add("ingest", { orgId: "org-1" });

    expect(add).toHaveBeenCalledWith("ingest", { orgId: "org-1" });
    const spans = exporter.getFinishedSpans();
    expect(spans).toHaveLength(1);
    const span = spans[0];
    expect(span?.name).toBe("bullmq.publish publish-add");
    expect(span?.kind).toBe(SpanKind.PRODUCER);
    expect(span?.attributes["messaging.system"]).toBe("bullmq");
    expect(span?.attributes["messaging.destination.name"]).toBe("publish-add");
    expect(span?.attributes["bullmq.job.names"]).toBe("ingest");
    expect(span?.attributes["bullmq.publish.count"]).toBe(1);
    expect(span?.attributes["org.id"]).toBeUndefined();
  });

  it("wraps addBulk in one publish span with every job name", async () => {
    const queue = getBullmqQueue("publish-bulk");
    await queue.addBulk([
      { name: "ingest", data: { orgId: "org-1" } },
      { name: "ingest", data: { orgId: "org-1" } },
      { name: "archive", data: { orgId: "org-1" } },
    ]);

    expect(addBulk).toHaveBeenCalledTimes(1);
    const span = exporter.getFinishedSpans()[0];
    expect(span?.name).toBe("bullmq.publish publish-bulk");
    expect(span?.attributes["bullmq.publish.count"]).toBe(3);
    expect(span?.attributes["bullmq.job.names"]).toBe("ingest,ingest,archive");
  });

  it("marks a failed publish as ERROR with the error type and rethrows", async () => {
    const queue = getBullmqQueue("publish-fail");
    const failure = Object.assign(new Error("redis down"), { code: "ECONNREFUSED" });
    add.mockRejectedValueOnce(failure);

    await expect(queue.add("ingest", { orgId: "org-1" })).rejects.toThrow("redis down");

    const span = exporter.getFinishedSpans()[0];
    expect(span?.status.code).toBe(SpanStatusCode.ERROR);
    expect(span?.attributes["error.type"]).toBe("ECONNREFUSED");
    expect(span?.events.some((event) => event.name === "exception")).toBe(true);
  });
});
