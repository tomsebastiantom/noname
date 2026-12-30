import {
  context,
  SpanKind,
  SpanStatusCode,
  trace,
  type Span,
  type Tracer,
} from "@opentelemetry/api";

/**
 * SQL spans for the postgres.js client Drizzle actually uses. `@opentelemetry/instrumentation-pg` only
 * patches node-postgres, and Drizzle's own built-in tracer is inactive unless its private OTel switch
 * is set, so neither produced query spans. Wrapping the client's `unsafe`/`begin`/`savepoint` methods
 * keeps the spans for every Drizzle query and transaction without changing the query API.
 */
const defaultTracer = trace.getTracer("noname-server.sql");
const MAX_QUERY_TEXT = 1000;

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

/** Placeholders and string/number literals are scrubbed; bind parameters are never read. */
export function sanitizeSqlQueryText(query: string): string {
  return query
    .replace(/'(?:[^']|'')*'/g, "'?'")
    .replace(/\$\d+/g, "?")
    .replace(/\b\d+(?:\.\d+)?\b/g, "?")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_QUERY_TEXT);
}

/** Pure naming/attribute derivation, pinning operation and table without any query literals. */
export function sqlSpanDescriptor(query: string): {
  name: string;
  attributes: Record<string, string>;
} {
  const operation = firstKeyword(query);
  const table = tableOf(query);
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

/**
 * postgres.js returns a thenable PendingQuery that also has `.values()`. Wrapping it in a proxy keeps
 * both consumption styles working and ends the span once, when the caller's consumption settles.
 */
function wrapPending(pending: unknown, span: Span, ended: { value: boolean }): unknown {
  if (!pending || (typeof pending !== "object" && typeof pending !== "function")) {
    if (!ended.value) {
      ended.value = true;
      span.end();
    }
    return pending;
  }
  return new Proxy(pending as object, {
    get(target, property) {
      if (property === "then") {
        const then = (target as { then: (...args: unknown[]) => unknown }).then;
        return (
          onFulfilled?: (value: unknown) => unknown,
          onRejected?: (reason: unknown) => unknown,
        ) =>
          then.call(
            target,
            (value: unknown) => {
              if (!ended.value) {
                ended.value = true;
                span.end();
              }
              return onFulfilled ? onFulfilled(value) : value;
            },
            (error: unknown) => {
              failSpan(span, error, ended);
              if (onRejected) return onRejected(error);
              throw error;
            },
          );
      }
      if (property === "values") {
        const values = (target as { values?: (...args: unknown[]) => Promise<unknown> }).values;
        if (typeof values !== "function") {
          return Reflect.get(target, property, target);
        }
        return (...args: unknown[]) =>
          values.apply(target, args).then(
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
      }
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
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
          return wrapPending(pending, span, ended);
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
