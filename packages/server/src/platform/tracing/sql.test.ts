import { context, SpanStatusCode } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from "@opentelemetry/sdk-trace-base";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { sanitizeSqlQueryText, sqlSpanDescriptor, tracePostgresClient } from "./sql";

type StubClient = {
  unsafe: (query: string, params?: unknown[]) => unknown;
  begin: (callback: (client: StubClient) => unknown) => Promise<unknown>;
  savepoint: (callback: (client: StubClient) => unknown) => Promise<unknown>;
};

function rowsPending(rows: Array<Record<string, unknown>>) {
  const pending = Promise.resolve(rows) as Promise<Array<Record<string, unknown>>> & {
    values: () => Promise<unknown[]>;
  };
  pending.values = () => Promise.resolve(rows.map((row) => Object.values(row)));
  return pending;
}

function makeClient(rows: Array<Record<string, unknown>> = [{ id: 1 }]): StubClient {
  const client: StubClient = {
    unsafe: vi.fn(() => rowsPending(rows)),
    begin: vi.fn(async (callback) => callback(client)),
    savepoint: vi.fn(async (callback) => callback(client)),
  };
  return client;
}

describe("postgres.js spans", () => {
  let exporter: InMemorySpanExporter;
  let provider: BasicTracerProvider;
  let tracer: ReturnType<BasicTracerProvider["getTracer"]>;

  beforeAll(() => {
    context.setGlobalContextManager(new AsyncLocalStorageContextManager());
    exporter = new InMemorySpanExporter();
    provider = new BasicTracerProvider({
      spanProcessors: [new SimpleSpanProcessor(exporter)],
    });
    tracer = provider.getTracer("sql-test");
  });

  afterEach(() => {
    exporter.reset();
    vi.restoreAllMocks();
  });

  it("emits a SQL span with operation, table, sanitized text and no bind values", async () => {
    const client = makeClient();
    const traced = tracePostgresClient(client, tracer);

    await traced.unsafe(
      `select * from "users" where email = $1 and note = 'private-literal' and id = 42`,
      ["secret@example.com"],
    );

    const spans = exporter.getFinishedSpans();
    expect(spans).toHaveLength(1);
    const [span] = spans;
    expect(span?.name).toBe("SQL SELECT users");
    expect(span?.attributes["db.system"]).toBe("postgresql");
    expect(span?.attributes["db.operation"]).toBe("SELECT");
    expect(span?.attributes["db.sql.table"]).toBe("users");
    expect(span?.attributes["db.query.text"]).toContain("users");
    expect(span?.attributes["db.query.text"]).not.toContain("private-literal");
    expect(span?.attributes["db.query.text"]).not.toContain("secret@example.com");
    expect(JSON.stringify(span?.attributes)).not.toContain("secret@example.com");
    expect(span?.status.code).toBe(SpanStatusCode.UNSET);
    expect(span?.duration).toBeDefined();
  });

  it("keeps the pending query usable with .values() and ends the span once", async () => {
    const client = makeClient([{ id: 7, name: "Ada" }]);
    const traced = tracePostgresClient(client, tracer);

    const values = await (
      traced.unsafe("select id, name from users", []) as {
        values: () => Promise<unknown[]>;
      }
    ).values();

    expect(values).toEqual([[7, "Ada"]]);
    expect(exporter.getFinishedSpans()).toHaveLength(1);
    expect(exporter.getFinishedSpans()[0]?.status.code).toBe(SpanStatusCode.UNSET);
  });

  it("records the error type and exception when the query rejects", async () => {
    const error = Object.assign(new Error("duplicate key"), { code: "23505" });
    const client: StubClient = {
      unsafe: vi.fn(() => Promise.reject(error)),
      begin: vi.fn(async (callback) => callback(client)),
      savepoint: vi.fn(async (callback) => callback(client)),
    };
    const traced = tracePostgresClient(client, tracer);

    await expect(traced.unsafe("insert into users (email) values ($1)", ["a@b.c"])).rejects.toThrow(
      "duplicate key",
    );

    const [span] = exporter.getFinishedSpans();
    expect(span?.status.code).toBe(SpanStatusCode.ERROR);
    expect(span?.attributes["error.type"]).toBe("23505");
    expect(span?.attributes["db.operation"]).toBe("INSERT");
    expect(span?.attributes["db.sql.table"]).toBe("users");
    expect(span?.events.some((event) => event.name === "exception")).toBe(true);
    expect(JSON.stringify(span?.attributes)).not.toContain("a@b.c");
  });

  it("traces a transaction and parents the nested query under it", async () => {
    const client = makeClient();
    const traced = tracePostgresClient(client, tracer);

    await traced.begin(async (transaction) => {
      await transaction.unsafe("update users set name = $1 where id = $2", ["Ada", 7]);
    });

    const spans = exporter.getFinishedSpans();
    expect(spans.map((span) => span.name).sort()).toEqual(["SQL BEGIN", "SQL UPDATE users"]);
    const begin = spans.find((span) => span.name === "SQL BEGIN");
    const update = spans.find((span) => span.name === "SQL UPDATE users");
    expect(begin?.attributes["db.operation"]).toBe("BEGIN");
    expect(update?.attributes["db.operation"]).toBe("UPDATE");
    expect(
      (update as unknown as { parentSpanContext?: { spanId?: string } }).parentSpanContext?.spanId,
    ).toBe(begin?.spanContext().spanId);
  });
});

describe("SQL attribute derivation", () => {
  it("scrubs string, numeric and placeholder literals from query text", () => {
    const text = sanitizeSqlQueryText(
      "select * from users where email = 'a@b.c' and id = 99 and name = $1",
    );
    expect(text).toBe("select * from users where email = '?' and id = ? and name = ?");
  });

  it("derives a readable name and table for common statements", () => {
    expect(sqlSpanDescriptor("insert into audit_log (id) values (1)")).toMatchObject({
      name: "SQL INSERT audit_log",
      attributes: { "db.operation": "INSERT", "db.sql.table": "audit_log" },
    });
    expect(sqlSpanDescriptor("delete from sessions where id = $1").name).toBe(
      "SQL DELETE sessions",
    );
  });
});
