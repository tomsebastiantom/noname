import {
  context,
  SpanKind,
  SpanStatusCode,
  trace,
  type Span,
  type Tracer,
} from "@opentelemetry/api";
import { collectSensitiveValues, registerSensitiveValues } from "./span-attributes";

/**
 * SQL spans for the postgres.js client Drizzle actually uses. `@opentelemetry/instrumentation-pg` only
 * patches node-postgres, and Drizzle's own built-in tracer is inactive unless its private OTel switch
 * is set, so neither produced query spans. Wrapping the client's `unsafe`/`begin`/`savepoint` methods
 * keeps the spans for every Drizzle query and transaction without changing the query API.
 */
const defaultTracer = trace.getTracer("noname-server.sql");
const MAX_QUERY_TEXT = 1000;
const SELECT_LIKE = new Set(["SELECT", "WITH", "SHOW", "EXPLAIN", "VALUES"]);

function firstKeyword(query: string): string {
  const match = /^\s*\(*\s*([A-Za-z]+)/.exec(query);
  return match?.[1]?.toUpperCase() ?? "SQL";
}

function tableOf(query: string): string | undefined {
  const match =
    /\b(?:from|into|update|join)\s+("?[A-Za-z_][A-Za-z0-9_$]*"?(?:\."?[A-Za-z_][A-Za-z0-9_$]*"?)?)/i.exec(
      query,
    );
  return match?.[1]?.replace(/"/g, "");
}

/** Pure operation/table derivation, also reused for ClickHouse query spans. */
export function describeSqlStatement(query: string): { operation: string; table?: string } {
  return { operation: firstKeyword(query), table: tableOf(query) };
}

/**
 * Literal values are replaced before numeric placeholders so an escaped quote inside an E''/plain
 * string or a dollar-quoted body can never survive into exported text. Bind parameters are never read.
 */
export function sanitizeSqlQueryText(query: string): string {
  return query
    .replace(/\$\$[\s\S]*?\$\$/g, "'?'")
    .replace(/\$([A-Za-z_][A-Za-z0-9_]*)\$[\s\S]*?\$\1\$/g, "'?'")
    .replace(/\bE'(?:\\.|''|[^'\\])*'/gi, "'?'")
    .replace(/'(?:\\.|''|[^'\\])*'/g, "'?'")
    .replace(/\$\d+/g, "?")
    .replace(/\b\d+(?:\.\d+)?\b/g, "?")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_QUERY_TEXT);
}

/** Extract literals so a server error that echoes a literal can be redacted before export. */
export function sqlLiteralValues(query: string): string[] {
  const values: string[] = [];
  const add = (value: string | undefined): void => {
    if (value !== undefined && value.length > 0) values.push(value);
  };
  for (const match of query.matchAll(/\$\$([\s\S]*?)\$\$/g)) add(match[1]);
  for (const match of query.matchAll(/\$([A-Za-z_][A-Za-z0-9_]*)\$([\s\S]*?)\$\1\$/g)) {
    add(match[2]);
  }
  for (const match of query.matchAll(/\bE'((?:\\.|''|[^'\\])*)'/gi)) {
    add(match[1]?.replace(/\\(.)/g, "$1").replace(/''/g, "'"));
  }
  for (const match of query.matchAll(/(?<![Ee])'((?:\\.|''|[^'\\])*)'/g)) {
    add(match[1]?.replace(/\\(.)/g, "$1").replace(/''/g, "'"));
  }
  return values;
}

/** Pure naming/attribute derivation, pinning operation and table without any query literals. */
export function sqlSpanDescriptor(query: string): {
  name: string;
  attributes: Record<string, string>;
} {
  const { operation, table } = describeSqlStatement(query);
  return {
    name: table ? `SQL ${operation} ${table}` : `SQL ${operation}`,
    attributes: {
      "db.system": "postgresql",
      "db.operation": operation,
      ...(table ? { "db.sql.table": table } : {}),
      "db.query.text": sanitizeSqlQueryText(query),
    },
  };
}

function errorType(error: unknown): string {
  if (error && typeof error === "object" && "code" in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && code.length > 0) return code;
  }
  return error instanceof Error ? error.name : "Error";
}

function failSpan(span: Span, error: unknown, ended: { value: boolean }): void {
  if (ended.value) return;
  ended.value = true;
  span.setAttribute("error.type", errorType(error));
  span.recordException(error instanceof Error ? error : new Error(String(error)));
  span.setStatus({ code: SpanStatusCode.ERROR });
  span.end();
}

function recordRows(span: Span, operation: string, value: unknown): void {
  if (!Array.isArray(value)) return;
  if (SELECT_LIKE.has(operation)) {
    span.setAttribute("db.rows_returned", value.length);
    return;
  }
  const count = (value as { count?: unknown }).count;
  if (typeof count === "number") {
    span.setAttribute("db.rows_affected", count);
    if (value.length > 0) span.setAttribute("db.rows_returned", value.length);
  } else {
    span.setAttribute("db.rows_returned", value.length);
  }
}

/**
 * postgres.js returns a Promise-subclass Query whose consumption methods are `.then`/`.catch`/
 * `.finally`/`.execute()`/`.forEach()`/`.cursor()` and whose `.values()` is a chainable modifier that
 * returns the query itself. The proxy preserves every chainable method on the proxy and ends the
 * span exactly once when the underlying promise settles through any consumption form.
 */
function wrapPending(
  pending: unknown,
  span: Span,
  ended: { value: boolean },
  operation: string,
): unknown {
  if (!pending || (typeof pending !== "object" && typeof pending !== "function")) {
    if (!ended.value) {
      ended.value = true;
      span.end();
    }
    return pending;
  }

  const target = pending as {
    then: (
      onFulfilled?: (value: unknown) => unknown,
      onRejected?: (error: unknown) => unknown,
    ) => Promise<unknown>;
  } & Record<PropertyKey, unknown>;
  const finishWithValue = (value: unknown): void => {
    if (ended.value) return;
    ended.value = true;
    recordRows(span, operation, value);
    span.end();
  };
  const fail = (error: unknown): void => failSpan(span, error, ended);
  let observing = false;
  const observe = (): void => {
    if (observing) return;
    observing = true;
    // Ignore the observer's own rejection: the caller's own consumption still receives the error.
    target.then(
      (value: unknown) => finishWithValue(value),
      (error: unknown) => {
        fail(error);
        return undefined;
      },
    );
  };

  const wrappedCursor = (iterator: unknown): unknown => {
    if (!iterator || typeof iterator !== "object") return iterator;
    const source = iterator as { [Symbol.asyncIterator]?: () => unknown };
    const getIterator = source[Symbol.asyncIterator];
    if (typeof getIterator !== "function") return iterator;
    return {
      [Symbol.asyncIterator]: () => {
        const inner = getIterator.call(iterator) as {
          next: () => Promise<{ done?: boolean; value?: unknown }>;
          return?: () => Promise<{ done?: boolean; value?: unknown }>;
        };
        return {
          next: async () => {
            try {
              const result = await inner.next();
              if (result.done) finishWithValue(undefined);
              return result;
            } catch (error) {
              fail(error);
              throw error;
            }
          },
          return: async () => {
            try {
              const result = inner.return ? await inner.return() : { done: true };
              finishWithValue(undefined);
              return result;
            } catch (error) {
              fail(error);
              throw error;
            }
          },
        };
      },
    };
  };

  const proxy: unknown = new Proxy(target, {
    get(raw, property) {
      if (property === "then") {
        return (
          onFulfilled?: (value: unknown) => unknown,
          onRejected?: (reason: unknown) => unknown,
        ) =>
          target.then(
            (value: unknown) => {
              finishWithValue(value);
              return onFulfilled ? onFulfilled(value) : value;
            },
            (error: unknown) => {
              fail(error);
              if (onRejected) return onRejected(error);
              throw error;
            },
          );
      }
      if (property === "catch") {
        return (onRejected?: (reason: unknown) => unknown) =>
          target.then(
            (value: unknown) => {
              finishWithValue(value);
              return value;
            },
            (error: unknown) => {
              fail(error);
              if (onRejected) return onRejected(error);
              throw error;
            },
          );
      }
      if (property === "finally") {
        return (onFinally?: () => unknown) => {
          const settled = target.then(
            (value: unknown) => {
              finishWithValue(value);
              return value;
            },
            (error: unknown) => {
              fail(error);
              throw error;
            },
          );
          return onFinally ? settled.finally(onFinally) : settled;
        };
      }
      if (property === "execute") {
        const execute = raw.execute;
        if (typeof execute !== "function") {
          return Reflect.get(raw, property, raw);
        }
        return (...args: unknown[]) => {
          const result = execute.apply(raw, args);
          observe();
          return result === raw ? proxy : result;
        };
      }
      if (
        property === "values" ||
        property === "raw" ||
        property === "simple" ||
        property === "describe"
      ) {
        const modifier = raw[property];
        if (typeof modifier !== "function") {
          return Reflect.get(raw, property, raw);
        }
        return (...args: unknown[]) => {
          const result = modifier.apply(raw, args);
          return result === raw ? proxy : result;
        };
      }
      if (property === "forEach") {
        const forEach = raw.forEach;
        if (typeof forEach !== "function") {
          return Reflect.get(raw, property, raw);
        }
        return (...args: unknown[]) => {
          const result = forEach.apply(raw, args);
          observe();
          return result === raw ? proxy : result;
        };
      }
      if (property === "cursor") {
        const cursor = raw.cursor;
        if (typeof cursor !== "function") {
          return Reflect.get(raw, property, raw);
        }
        return (...args: unknown[]) => {
          const result = cursor.apply(raw, args) as unknown;
          if (result === raw) {
            observe();
            return proxy;
          }
          return wrappedCursor(result);
        };
      }
      const value = Reflect.get(raw, property, raw);
      return typeof value === "function" ? value.bind(raw) : value;
    },
  });
  return proxy;
}

function traceTransaction<T extends object>(
  target: T,
  method: "begin" | "savepoint",
  args: unknown[],
  tracer: Tracer,
): unknown {
  const operation = method === "begin" ? "BEGIN" : "SAVEPOINT";
  const span = tracer.startSpan(`SQL ${operation}`, {
    kind: SpanKind.CLIENT,
    attributes: { "db.system": "postgresql", "db.operation": operation },
  });
  const ended = { value: false };
  const transactionContext = trace.setSpan(context.active(), span);
  const callbackIndex = args.findIndex((arg) => typeof arg === "function");
  if (callbackIndex >= 0) {
    const callback = args[callbackIndex] as (...callbackArgs: unknown[]) => unknown;
    args[callbackIndex] = (...callbackArgs: unknown[]) => {
      if (callbackArgs[0] && typeof callbackArgs[0] === "object") {
        callbackArgs[0] = tracePostgresClient(callbackArgs[0] as object, tracer);
      }
      return context.with(transactionContext, () => callback(...callbackArgs));
    };
  }
  try {
    const result = context.with(transactionContext, () =>
      (target as Record<string, (...input: unknown[]) => unknown>)[method]!.apply(target, args),
    );
    return Promise.resolve(result).then(
      (value: unknown) => {
        if (!ended.value) {
          ended.value = true;
          span.end();
        }
        return value;
      },
      (error: unknown) => {
        failSpan(span, error, ended);
        throw error;
      },
    );
  } catch (error) {
    failSpan(span, error, ended);
    throw error;
  }
}

/**
 * Returns the same client shape with spans around query and transaction execution. `tracer` is
 * injectable for tests; production uses the module tracer.
 */
export function tracePostgresClient<T extends object>(
  client: T,
  tracer: Tracer = defaultTracer,
): T {
  return new Proxy(client, {
    get(target, property, receiver) {
      if (property === "unsafe") {
        return (query: unknown, params?: unknown) => {
          if (typeof query !== "string") {
            const value = Reflect.get(target, property, target);
            return typeof value === "function" ? value.apply(target, [query, params]) : value;
          }
          const descriptor = sqlSpanDescriptor(query);
          const span = tracer.startSpan(descriptor.name, {
            kind: SpanKind.CLIENT,
            attributes: descriptor.attributes,
          });
          const sensitive = new Set<string>();
          collectSensitiveValues(params, sensitive);
          for (const literal of sqlLiteralValues(query)) sensitive.add(literal);
          registerSensitiveValues(span, sensitive);
          const ended = { value: false };
          let pending: unknown;
          try {
            pending = context.with(trace.setSpan(context.active(), span), () => {
              const unsafe = Reflect.get(target, property, target) as (
                ...input: unknown[]
              ) => unknown;
              return unsafe.call(target, query, params);
            });
          } catch (error) {
            failSpan(span, error, ended);
            throw error;
          }
          return wrapPending(pending, span, ended, descriptor.attributes["db.operation"] ?? "SQL");
        };
      }
      if (property === "begin" || property === "savepoint") {
        return (...args: unknown[]) => traceTransaction(target, property, args, tracer);
      }
      const value = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
