import { context, SpanStatusCode } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from "@opentelemetry/sdk-trace-base";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { SpanRedactionProcessor } from "./span-attributes";
import {
  sanitizeSqlQueryText,
  sqlLiteralValues,
  sqlSpanDescriptor,
  tracePostgresClient,
} from "./sql";

type StubClient = {
  unsafe: (query: string, params?: unknown[]) => unknown;
  begin: (callback: (client: StubClient) => unknown) => Promise<unknown>;
  savepoint: (callback: (client: StubClient) => unknown) => Promise<unknown>;
};

type QueryPending = Promise<Array<Record<string, unknown>>> & {
  values: () => QueryPending;
  execute: () => QueryPending;
  raw: () => QueryPending;
  simple: () => QueryPending;
  describe: () => QueryPending;
};

function rowsPending(rows: Array<Record<string, unknown>>, count?: number): QueryPending {
  const result = rows as Array<Record<string, unknown>> & { count?: number };
  if (count !== undefined) result.count = count;
  const pending = Promise.resolve(result) as QueryPending;
  // postgres.js Query modifiers return the query itself, so the caller can chain/await the same object.
  pending.values = () => pending;
  pending.execute = () => pending;
  pending.raw = () => pending;
  pending.simple = () => pending;
  pending.describe = () => pending;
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

async function waitForSpans(exporter: InMemorySpanExporter, count: number): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (exporter.getFinishedSpans().length >= count) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe("postgres.js spans", () => {
  let exporter: InMemorySpanExporter;
  let provider: BasicTracerProvider;
  let tracer: ReturnType<BasicTracerProvider["getTracer"]>;

  beforeAll(() => {
    context.setGlobalContextManager(new AsyncLocalStorageContextManager());
    exporter = new InMemorySpanExporter();
    provider = new BasicTracerProvider({
      spanProcessors: [new SpanRedactionProcessor(new SimpleSpanProcessor(exporter))],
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
    expect(span?.attributes["db.rows_returned"]).toBe(1);
  });

  it("records rows affected for write statements", async () => {
    const client = makeClient();
    client.unsafe = vi.fn(() => rowsPending([], 5));
    const traced = tracePostgresClient(client, tracer);

    await traced.unsafe("update users set name = $1 where id = $2", ["Ada", 7]);

    const [span] = exporter.getFinishedSpans();
    expect(span?.attributes["db.rows_affected"]).toBe(5);
    expect(span?.attributes["db.rows_returned"]).toBeUndefined();
  });

  it("keeps .values() chainable and ends the span once when consumed", async () => {
    const client = makeClient([{ id: 7, name: "Ada" }]);
    const traced = tracePostgresClient(client, tracer);

    const values = await (traced.unsafe("select id, name from users", []) as QueryPending)
      .values()
      .raw();

    expect(values).toEqual([{ id: 7, name: "Ada" }]);
    expect(exporter.getFinishedSpans()).toHaveLength(1);
    expect(exporter.getFinishedSpans()[0]?.status.code).toBe(SpanStatusCode.UNSET);
    expect(exporter.getFinishedSpans()[0]?.attributes["db.rows_returned"]).toBe(1);
  });

  it("ends the span for .execute() even when the caller never awaits the query", async () => {
    const client = makeClient();
    const traced = tracePostgresClient(client, tracer);
    const query = traced.unsafe("select * from users where id = $1", [7]) as QueryPending;

    query.execute();
    await waitForSpans(exporter, 1);

    expect(exporter.getFinishedSpans()).toHaveLength(1);
    expect(exporter.getFinishedSpans()[0]?.attributes["db.operation"]).toBe("SELECT");
  });

  it("ends the span on .catch() and .finally() consumption forms", async () => {
    const client = makeClient();
    const traced = tracePostgresClient(client, tracer);
    const caught = await (traced.unsafe("select * from users", []) as QueryPending).catch(
      () => "never",
    );
    expect(caught).toEqual([{ id: 1 }]);
    const finalled = await (traced.unsafe("select * from users", []) as QueryPending).finally(
      () => undefined,
    );
    expect(finalled).toEqual([{ id: 1 }]);
    expect(exporter.getFinishedSpans()).toHaveLength(2);
  });

  it("records the error type and exception when the query rejects, redacting bind values", async () => {
    const error = Object.assign(
      new Error('invalid input syntax for type integer: "998877" for secret@example.com'),
      { code: "22P02" },
    );
    const client: StubClient = {
      unsafe: vi.fn(() => Promise.reject(error)),
      begin: vi.fn(async (callback) => callback(client)),
      savepoint: vi.fn(async (callback) => callback(client)),
    };
    const traced = tracePostgresClient(client, tracer);

    await expect(
      traced.unsafe("insert into users (email, age) values ($1, $2)", [
        "secret@example.com",
        998877,
      ]),
    ).rejects.toThrow("invalid input syntax");

    const [span] = exporter.getFinishedSpans();
    expect(span?.status.code).toBe(SpanStatusCode.ERROR);
    expect(span?.attributes["error.type"]).toBe("22P02");
    expect(span?.attributes["db.operation"]).toBe("INSERT");
    expect(span?.attributes["db.sql.table"]).toBe("users");
    expect(span?.events.some((event) => event.name === "exception")).toBe(true);
    const exported = JSON.stringify({
      attributes: span?.attributes,
      events: span?.events,
      status: span?.status,
    });
    expect(exported).not.toContain("998877");
    expect(exported).not.toContain("secret@example.com");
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

  it("redacts bind values from BEGIN and SAVEPOINT spans when the child query fails", async () => {
    const failingClient = (): StubClient => {
      const client: StubClient = {
        unsafe: vi.fn(() =>
          Promise.reject(new Error('invalid input syntax for type integer: "998877"')),
        ),
        begin: vi.fn(async (callback) => callback(client)),
        savepoint: vi.fn(async (callback) => callback(client)),
      };
      return client;
    };

    for (const operation of ["begin", "savepoint"] as const) {
      exporter.reset();
      const traced = tracePostgresClient(failingClient(), tracer);
      await expect(
        traced[operation](async (transaction) => {
          await transaction.unsafe("select $1::int", ["998877"]);
        }),
      ).rejects.toThrow("998877");

      const spans = exporter.getFinishedSpans();
      expect(spans.some((span) => span.name === "SQL SELECT")).toBe(true);
      expect(
        spans.some((span) => span.name === (operation === "begin" ? "SQL BEGIN" : "SQL SAVEPOINT")),
      ).toBe(true);
      const exported = JSON.stringify(
        spans.map((span) => ({
          name: span.name,
          attributes: span.attributes,
          events: span.events,
          status: span.status,
        })),
      );
      expect(exported).not.toContain("998877");
    }
  });
});

describe("SQL attribute derivation", () => {
  it("scrubs strings, numeric literals, dollar-quoted bodies and escaped-quote forms", () => {
    const text = sanitizeSqlQueryText(
      "select * from users where a = 'don''t' and b = E'it\\'s private' and c = $$dollar secret$$ and d = $tag$tagged secret$tag$ and id = 99 and name = $1",
    );
    expect(text).not.toContain("don't");
    expect(text).not.toContain("private");
    expect(text).not.toContain("dollar secret");
    expect(text).not.toContain("tagged secret");
    expect(text).not.toContain("99");
    expect(text).toContain("'?'");
  });

  it("extracts literal contents so error messages can be redacted", () => {
    expect(
      sqlLiteralValues(
        "select * from t where a = $$dollar secret$$ and b = $tag$tagged secret$tag$ and c = E'escaped\\' secret'",
      ),
    ).toEqual(expect.arrayContaining(["dollar secret", "tagged secret", "escaped' secret"]));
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
