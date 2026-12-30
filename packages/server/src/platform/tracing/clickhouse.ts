import { AsyncLocalStorage } from "node:async_hooks";
import {
  createClient,
  type ClickHouseClient,
  type ClickHouseClientConfigOptions,
  type ClickHouseSpan,
  type ClickHouseSpanOptions,
  type ClickHouseTracer,
} from "@clickhouse/client";
import { SpanKind, trace, type Tracer } from "@opentelemetry/api";
import { collectSensitiveValues, registerSensitiveValues } from "./span-attributes";
import { describeSqlStatement, sqlLiteralValues } from "./sql";

type ClickHouseOperationState = {
  operation?: string;
  table?: string;
  sensitive: string[];
};

const operationState = new AsyncLocalStorage<ClickHouseOperationState>();
const QUERY_SPAN_NAMES = new Set(["clickhouse.query", "clickhouse.command", "clickhouse.exec"]);
const CLIENT_METHODS = new Set(["query", "command", "exec", "insert"]);

function queryTextOf(params: unknown): string | undefined {
  if (typeof params === "string") return params;
  if (params && typeof params === "object") {
    const query = (params as { query?: unknown }).query;
    if (typeof query === "string") return query;
  }
  return undefined;
}

function operationStateFor(method: string, params: unknown): ClickHouseOperationState {
  const record =
    params && typeof params === "object" ? (params as Record<string, unknown>) : undefined;
  const query = queryTextOf(params);
  let operation: string | undefined;
  let table: string | undefined;
  if (method === "insert") {
    operation = "INSERT";
    if (record && typeof record.table === "string") table = record.table;
  } else if (method === "ping") {
    operation = "PING";
  }
  if (query) {
    const descriptor = describeSqlStatement(query);
    operation = descriptor.operation;
    table = descriptor.table;
  }
  const sensitive = new Set<string>();
  if (query) for (const literal of sqlLiteralValues(query)) sensitive.add(literal);
  if (record) {
    collectSensitiveValues(record.query_params, sensitive);
    collectSensitiveValues(record.values, sensitive);
  }
  return { operation, table, sensitive: [...sensitive] };
}

/**
 * The ClickHouse client's built-in tracer emits `clickhouse.query`/`insert`/`command` spans with db
 * attributes and no SQL text. This wrapper adds operation/table for query-style spans (the client does
 * not pass those to its tracer) and registers query literals/params so exception text can be redacted.
 */
export function clickHouseTracer(
  base: Tracer = trace.getTracer("noname-server.clickhouse"),
): ClickHouseTracer {
  return {
    startActiveSpan<T>(
      name: string,
      options: ClickHouseSpanOptions,
      fn: (span: ClickHouseSpan) => T,
    ): T {
      const current = operationState.getStore();
      const attributes: Record<string, string | number | boolean | undefined> = {};
      if (current && QUERY_SPAN_NAMES.has(name)) {
        if (current.operation) attributes["db.operation.name"] = current.operation;
        if (current.table) attributes["db.collection.name"] = current.table;
      }
      return base.startActiveSpan(
        name,
        {
          kind: options.kind as SpanKind | undefined,
          attributes: { ...attributes, ...(options.attributes ?? {}) },
        },
        (span) => {
          if (current && current.sensitive.length > 0) {
            registerSensitiveValues(span, current.sensitive);
          }
          return fn(span as unknown as ClickHouseSpan);
        },
      );
    },
  };
}

/** Wrap a created client so method arguments supply the tracer wrapper's operation state. */
export function createTracedClickHouseClient(
  config: ClickHouseClientConfigOptions,
): ClickHouseClient {
  const client = createClient({ ...config, tracer: config.tracer ?? clickHouseTracer() });
  return new Proxy(client, {
    get(target, property, receiver) {
      if (typeof property === "string" && CLIENT_METHODS.has(property)) {
        return (params: unknown) => {
          const state = operationStateFor(property, params);
          const method = (target as unknown as Record<string, (input: unknown) => unknown>)[
            property
          ] as (input: unknown) => unknown;
          return operationState.run(state, () => method.call(target, params));
        };
      }
      const value = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
