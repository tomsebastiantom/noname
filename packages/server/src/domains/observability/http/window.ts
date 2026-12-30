import { ValidationError } from "../../../kernel/errors/domain-error";

export const OBSERVABILITY_MAX_WINDOW_DAYS = 30;
const DAY_MS = 86_400_000;

/** Parse a required concrete `from`/`to` window; bound it to 30 days and reject future `to`. */
export function parseObservabilityWindow(
  fromRaw: string,
  toRaw: string,
  now: Date = new Date(),
): { from: Date; to: Date } {
  const from = new Date(fromRaw);
  if (Number.isNaN(from.getTime())) {
    throw new ValidationError("from", "from must be a valid ISO timestamp");
  }
  const to = new Date(toRaw);
  if (Number.isNaN(to.getTime())) {
    throw new ValidationError("to", "to must be a valid ISO timestamp");
  }
  if (from > to) throw new ValidationError("from", "from must be before to");
  if (to.getTime() > now.getTime()) {
    throw new ValidationError("to", "to must not be in the future");
  }
  if (to.getTime() - from.getTime() > OBSERVABILITY_MAX_WINDOW_DAYS * DAY_MS) {
    throw new ValidationError(
      "from",
      `window must not exceed ${OBSERVABILITY_MAX_WINDOW_DAYS} days`,
    );
  }
  return { from, to };
}

/** Optional window for a trace detail; each bound is validated and the limits match the list. */
export function parseOptionalObservabilityWindow(
  fromRaw: string | undefined,
  toRaw: string | undefined,
  now: Date = new Date(),
): { from?: Date; to?: Date } {
  const fromText = fromRaw?.trim() ?? "";
  const toText = toRaw?.trim() ?? "";
  if (fromText && toText) return parseObservabilityWindow(fromText, toText, now);
  const from = fromText ? new Date(fromText) : undefined;
  if (from && Number.isNaN(from.getTime())) {
    throw new ValidationError("from", "from must be a valid ISO timestamp");
  }
  const to = toText ? new Date(toText) : undefined;
  if (to && Number.isNaN(to.getTime())) {
    throw new ValidationError("to", "to must be a valid ISO timestamp");
  }
  if (from && to && from > to) throw new ValidationError("from", "from must be before to");
  if (to && to.getTime() > now.getTime()) {
    throw new ValidationError("to", "to must not be in the future");
  }
  // One-sided detail windows are still bounded to the same 30-day maximum as the list reads.
  const derivedTo =
    from && !to ? new Date(from.getTime() + OBSERVABILITY_MAX_WINDOW_DAYS * DAY_MS) : to;
  const derivedFrom =
    to && !from ? new Date(to.getTime() - OBSERVABILITY_MAX_WINDOW_DAYS * DAY_MS) : from;
  return {
    ...(derivedFrom ? { from: derivedFrom } : {}),
    ...(derivedTo ? { to: derivedTo } : {}),
  };
}
