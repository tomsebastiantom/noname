import { createClient } from "@clickhouse/client";
import { InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-base";
import { NodeSDK } from "@opentelemetry/sdk-node";
import { context, propagation, trace } from "@opentelemetry/api";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { clickHouseTracer } from "./clickhouse";

/**
 * The client's tracer is passed at construction by every adapter. This proves the span actually
 * reaches an OTel exporter with ClickHouse db semantics and without the SQL text.
 */
describe("ClickHouse client tracer", () => {
  let exporter: InMemorySpanExporter;
  let sdk: NodeSDK;

  beforeAll(() => {
    exporter = new InMemorySpanExporter();
    sdk = new NodeSDK({ spanProcessors: [new SimpleSpanProcessor(exporter)] });
    sdk.start();
  });

  afterAll(async () => {
    await sdk.shutdown();
    trace.disable();
    propagation.disable();
    context.disable();
  });

  it("emits clickhouse.query with db attributes and no query text", async () => {
    const client = createClient({
      url: "http://127.0.0.1:1",
      database: "observability",
      request_timeout: 500,
      tracer: clickHouseTracer(),
    });
    await expect(
      client.query({
        query: "SELECT 'secret_literal' AS x FROM private_table",
        format: "JSONEachRow",
      }),
    ).rejects.toThrow();
    await client.close();
    // The client ends the query span just after the awaited failure settles; poll the in-memory sink.
    let query = exporter.getFinishedSpans().find((span) => span.name === "clickhouse.query");
    for (let attempt = 0; attempt < 200 && !query; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      query = exporter.getFinishedSpans().find((span) => span.name === "clickhouse.query");
    }
    expect(query).toBeDefined();
    expect(query?.attributes["db.system.name"]).toBe("clickhouse");
    expect(query?.attributes["db.namespace"]).toBe("observability");
    expect(JSON.stringify(query?.attributes)).not.toContain("secret_literal");
    expect(JSON.stringify(query?.attributes)).not.toContain("private_table");
    expect(String(query?.status.code)).not.toBe("0");
  });
});
