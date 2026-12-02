import { context, trace } from "@opentelemetry/api";
import { currentRequestId } from "../kernel/http/request-context";

/**
 * Structured server logging with correlation ids (SRV-C-09).
 *
 * The request id already travelled on responses and in three audit rows, but no log line carried it, so a user report could not be joined
 * to anything. One shape: level, message, requestId, traceId/spanId when a span is active, then caller fields.
 */
export type LogLevel = "info" | "warn" | "error";

export interface LogFields {
  [key: string]: unknown;
}

/**
 * `info` maps to `console.log` because that is what the platform's call sites already wrote to; `warn`/`error` keep their channels.
 * The switch is exhaustive: a typo in the level is a compile error rather than a silently mis-levelled line.
 */
function emit(level: LogLevel, ...args: unknown[]): void {
  switch (level) {
    case "error":
      console.error(...args);
      return;
    case "warn":
      console.warn(...args);
      return;
    case "info":
      console.log(...args);
      return;
    default: {
      const unreachable: never = level;
      void unreachable;
    }
  }
}

function correlation(): Record<string, string> {
  const requestId = currentRequestId();
  const spanContext = trace.getSpan(context.active())?.spanContext();
  return {
    ...(requestId === undefined ? {} : { requestId }),
    ...(spanContext === undefined
      ? {}
      : { traceId: spanContext.traceId, spanId: spanContext.spanId }),
  };
}

export function logLine(level: LogLevel, message: string, fields: LogFields = {}): void {
  emit(level, JSON.stringify({ level, message, ...correlation(), ...fields }));
}

/**
 * Drop-in for `console.log/warn/error`: same arguments, plus one trailing context object carrying the correlation ids.
 *
 * Replacing the callee rather than rewriting each call keeps multi-line and variadic sites intact, which is what made the platform
 * migration mechanical.
 */
export function logRaw(level: LogLevel, ...args: unknown[]): void {
  const ids = correlation();
  if (Object.keys(ids).length === 0) emit(level, ...args);
  else emit(level, ...args, JSON.stringify(ids));
}

export const logInfo = (message: string, fields?: LogFields): void =>
  logLine("info", message, fields);
export const logWarn = (message: string, fields?: LogFields): void =>
  logLine("warn", message, fields);
export const logError = (message: string, fields?: LogFields): void =>
  logLine("error", message, fields);
