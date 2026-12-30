import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from "@opentelemetry/sdk-trace-base";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { clickHouseTracer, createTracedClickHouseClient } from "./clickhouse";
import { SpanRedactionProcessor } from "./span-attributes";

/**
 * The client's tracer is passed at construction by every adapter. This proves the span reaches an
 * OTel exporter with ClickHouse db semantics, query operation/table, no SQL text, and redacted
 * exception messages/status for bind values. The tracer is injected from a local provider so the
 * test never touches the process-global OTel provider.
 */
describe("ClickHouse client tracer", () => {
  let exporter: InMemorySpanExporter;
  let tracer: ReturnType<BasicTracerProvider["getTracer"]>;

  beforeAll(() => {
    exporter = new InMemorySpanExporter();
    tracer = new BasicTracerProvider({
      spanProcessors: [new SpanRedactionProcessor(new SimpleSpanProcessor(exporter))],
    }).getTracer("clickhouse-test");
  });

  afterEach(() => {
    exporter.reset();
  });

  it("emits clickhouse.query with operation/table and redacts query values from exceptions", async () => {
    const fakeConnection = {
      ping: async () => {
        throw new Error("not used");
      },
      query: async () => {
        throw new Error(
          'invalid input syntax for type integer: "998877" for secret_literal on private_table',
        );
      },
      insert: async () => {
        throw new Error("not used");
      },
      command: async () => {
        throw new Error("not used");
      },
      exec: async () => {
        throw new Error("not used");
      },
      close: async () => undefined,
    };
    const client = createTracedClickHouseClient({
      url: "http://127.0.0.1:8123",
      database: "observability",
      request_timeout: 500,
      connection: fakeConnection as never,
      tracer: clickHouseTracer(tracer),
    });
    await expect(
      client.query({
        query: "SELECT 'secret_literal' AS x FROM private_table WHERE id = 998877",
        query_params: { id: 998877 },
        format: "JSONEachRow",
      }),
    ).rejects.toThrow();
    await client.close();

    let query = exporter.getFinishedSpans().find((span) => span.name === "clickhouse.query");
    for (let attempt = 0; attempt < 200 && !query; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      query = exporter.getFinishedSpans().find((span) => span.name === "clickhouse.query");
    }
    expect(query).toBeDefined();
    expect(query?.attributes["db.system.name"]).toBe("clickhouse");
    expect(query?.attributes["db.namespace"]).toBe("observability");
    expect(query?.attributes["db.operation.name"]).toBe("SELECT");
    expect(query?.attributes["db.collection.name"]).toBe("private_table");
    expect(query?.status.code).not.toBe(0);

    const exported = JSON.stringify({
      attributes: query?.attributes,
      events: query?.events,
      status: query?.status,
    });
    expect(exported).not.toContain("secret_literal");
    expect(exported).not.toContain("998877");
  });
});
