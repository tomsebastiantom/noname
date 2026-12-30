import { z } from "zod";

/**
 * Cursor pagination wire contract (RFC-API-PAGINATION §3).
 *
 * A growing collection accepts `limit` and an opaque forward `cursor`, and answers with exactly
 * `{ items, nextCursor }`. There is no offset, page number, total or guessed `hasMore` on the wire.
 * Position payloads and cursor crypto belong to the server kernel, not this package.
 */

/** Default page size for endpoints that do not choose a lower one. */
export const DEFAULT_PAGE_LIMIT = 50;

/** Every endpoint caps at this many rows, even if it asks for more. */
export const MAX_PAGE_LIMIT = 200;

/** Bound on an opaque cursor before it reaches the codec. Keeps query parsing cheap and explicit. */
export const MAX_PAGE_CURSOR_LENGTH = 2048;

/** The standard page envelope. Domain extras live beside these fields, never inside page metadata. */
export interface CursorPage<T> {
  items: T[];
  nextCursor: string | null;
}

export interface PageQueryConfig {
  /** Defaults to {@link DEFAULT_PAGE_LIMIT}; must be a positive integer no greater than `maxLimit`. */
  defaultLimit?: number;
  /** Defaults to {@link MAX_PAGE_LIMIT} and can never exceed it. */
  maxLimit?: number;
}

const positiveIntegerLimit = z
  .union([z.string(), z.number()])
  .refine(
    (value) =>
      typeof value === "string" ? /^[1-9]\d*$/.test(value) : Number.isInteger(value) && value > 0,
    { message: "limit must be a positive integer" },
  );

function resolveLimits(config: PageQueryConfig): { defaultLimit: number; maxLimit: number } {
  const maxLimit = config.maxLimit ?? MAX_PAGE_LIMIT;
  const defaultLimit = config.defaultLimit ?? DEFAULT_PAGE_LIMIT;
  if (!Number.isInteger(maxLimit) || maxLimit < 1 || maxLimit > MAX_PAGE_LIMIT) {
    throw new RangeError(`maxLimit must be an integer from 1 to ${MAX_PAGE_LIMIT}`);
  }
  if (!Number.isInteger(defaultLimit) || defaultLimit < 1 || defaultLimit > maxLimit) {
    throw new RangeError("defaultLimit must be a positive integer no greater than maxLimit");
  }
  return { defaultLimit, maxLimit };
}

/**
 * The two standard query fields, as a shape an endpoint spreads into its own query schema.
 *
 * `limit` is optional, defaults per endpoint, rejects non-positive/non-integer input, and **caps**
 * a valid larger value at the endpoint maximum. The parsed value is the effective limit actually
 * applied. `cursor` is only shape-checked here; the server cursor codec verifies its contents.
 */
export function pageQueryFields(config: PageQueryConfig = {}) {
  const { defaultLimit, maxLimit } = resolveLimits(config);
  return {
    limit: positiveIntegerLimit
      .transform((value) => Math.min(Number(value), maxLimit))
      .default(defaultLimit),
    cursor: z
      .string()
      .min(1, "cursor must not be empty")
      .max(MAX_PAGE_CURSOR_LENGTH, "cursor is too long")
      .optional(),
  };
}

/** A query schema for an endpoint with no domain filters. Extend it when filters are added. */
export function pageQuerySchema(config: PageQueryConfig = {}) {
  return z.object(pageQueryFields(config));
}

/**
 * The one page response shape. Strict on purpose: stale pagination fields such as `total`,
 * `offset`, `hasMore` or `nextBefore` fail a contract test instead of being silently stripped.
 * Endpoints with domain extras extend this object at the top level (`retention`, form counts, ...).
 */
export function cursorPageSchema<T extends z.ZodType>(itemSchema: T) {
  return z.strictObject({
    items: z.array(itemSchema),
    nextCursor: z.string().nullable(),
  });
}

/**
 * A keyset page that can also be walked backwards from a URL-owned cursor.
 *
 * `previousCursor` is a real position (the page's first row), never an offset or a history
 * bookmark: the server can serve the page before the current one after a reload or Back/Forward
 * without the client having visited it first. It is null on the first page.
 */
export function cursorPageWithPreviousSchema<T extends z.ZodType>(itemSchema: T) {
  return z.strictObject({
    items: z.array(itemSchema),
    nextCursor: z.string().nullable(),
    previousCursor: z.string().nullable(),
  });
}
