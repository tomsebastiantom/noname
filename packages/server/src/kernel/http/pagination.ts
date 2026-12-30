import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import {
  type CursorPage,
  MAX_PAGE_CURSOR_LENGTH,
  MAX_PAGE_LIMIT,
  type PageQueryConfig,
  pageQuerySchema,
} from "@noname/contracts";
import type { Context } from "hono";
import { DomainError } from "../errors/domain-error";

export interface LimitOffset {
  limit?: number;
  offset?: number;
}

export interface ParseLimitOffsetOptions {
  defaultLimit?: number;
  defaultOffset?: number;
  maxLimit?: number;
}

/** Parse `limit` and `offset` query params with sane bounds. */
export function parseLimitOffset(c: Context, options: ParseLimitOffsetOptions = {}): LimitOffset {
  const { defaultLimit, defaultOffset = 0, maxLimit = 500 } = options;

  const limitRaw = c.req.query("limit");
  const offsetRaw = c.req.query("offset");

  let limit: number | undefined;
  if (limitRaw !== undefined && limitRaw !== "") {
    const parsed = Number(limitRaw);
    if (!Number.isFinite(parsed) || parsed < 1) {
      limit = defaultLimit;
    } else {
      limit = Math.min(Math.floor(parsed), maxLimit);
    }
  } else if (defaultLimit !== undefined) {
    limit = defaultLimit;
  }

  let offset: number | undefined;
  if (offsetRaw !== undefined && offsetRaw !== "") {
    const parsed = Number(offsetRaw);
    offset = Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : defaultOffset;
  } else if (defaultOffset > 0) {
    offset = defaultOffset;
  }

  return { limit, offset };
}

/**
 * Named validation failure for `limit` (RFC-API-PAGINATION §3).
 *
 * It keeps the ValidationError envelope conventions (`Validation failed for <field>: <message>`
 * and `details: { field, message }`, HTTP 400) while carrying the stable, client-matchable code
 * `INVALID_PAGE_LIMIT`.
 */
export class InvalidPageLimitError extends DomainError {
  constructor(message = "limit must be a positive integer") {
    super(`Validation failed for limit: ${message}`, "INVALID_PAGE_LIMIT", 400, {
      field: "limit",
      message,
    });
    this.name = "InvalidPageLimitError";
  }
}

export type InvalidCursorReason =
  "malformed" | "unknown_version" | "tampered" | "wrong_kind" | "wrong_query";

const CURSOR_MESSAGES: Record<InvalidCursorReason, string> = {
  malformed: "cursor is malformed",
  unknown_version: "cursor version is not supported",
  tampered: "cursor is invalid or has been modified",
  wrong_kind: "cursor belongs to a different collection",
  wrong_query: "cursor does not match the current filters, search or sort",
};

/**
 * Named validation failure for a cursor that is corrupt, tampered with, of an unknown/key-rotated
 * version, or bound to another collection/filter/search/sort. Never a fallback to page one.
 */
export class InvalidCursorError extends DomainError {
  readonly reason: InvalidCursorReason;

  constructor(reason: InvalidCursorReason, message = CURSOR_MESSAGES[reason]) {
    super(`Validation failed for cursor: ${message}`, "INVALID_CURSOR", 400, {
      field: "cursor",
      reason,
      message,
    });
    this.name = "InvalidCursorError";
    this.reason = reason;
  }
}

/**
 * Server-side cursor key/codec configuration is missing or invalid. This is our deployment fault,
 * never a client-shaped 400, so it stays inside the error taxonomy as a named 500.
 */
export class CursorConfigurationError extends DomainError {
  constructor(message: string) {
    super(message, "CURSOR_CONFIG_INVALID", 500);
    this.name = "CursorConfigurationError";
  }
}

/** Primitive sort-key values; domains map Dates to ISO strings/epoch numbers before encoding. */
export type CursorValue = string | number | boolean | null;

/** The self-contained keyset position of the last row returned on a page. */
export type CursorPosition = readonly CursorValue[];

export interface CursorBinding {
  /** Stable collection/endpoint kind, e.g. `workflows.runs`. */
  kind: string;
  /** `pageCursorFingerprint()` of the normalized filters/search/sort. Never includes `limit`. */
  fingerprint: string;
}

export interface CursorCodec {
  encode<TPosition extends CursorPosition>(input: CursorBinding & { position: TPosition }): string;
  decode<TPosition extends CursorPosition = CursorPosition>(
    token: string,
    binding: CursorBinding,
  ): TPosition;
}

export interface CursorKeyConfig {
  /** Readable key version in the token prefix. Kept separate from the payload format version. */
  version: string;
  /**
   * 32 bytes, or text: 64 hex characters, a base64/base64url encoding of 32 bytes, or a
   * passphrase of at least 32 characters (derived to 32 bytes with SHA-256).
   */
  secret: string | Uint8Array;
}

export interface CursorCodecOptions {
  /** Old and new keys may coexist during rotation; the active version encrypts new tokens. */
  keys: readonly CursorKeyConfig[];
  /** Required when more than one key is supplied. Every supplied key can decrypt its old tokens. */
  activeKeyVersion?: string;
}

const CURSOR_TOKEN_PREFIX = "pc1";
const CURSOR_PAYLOAD_VERSION = 1;
const CURSOR_IV_LENGTH = 12;
const CURSOR_TAG_LENGTH = 16;
const CURSOR_KEY_VERSION_RE = /^[A-Za-z0-9_-]{1,32}$/;
const CURSOR_BODY_RE = /^[A-Za-z0-9_-]+$/;
const CURSOR_FINGERPRINT_RE = /^[0-9a-f]{64}$/;
const CURSOR_CONTROL_CHARS_RE = new RegExp(
  `[${String.fromCharCode(0)}-${String.fromCharCode(0x1f)}${String.fromCharCode(0x7f)}]`,
);
const CURSOR_MAX_POSITION_ITEMS = 32;
const CURSOR_MAX_STRING_LENGTH = 1024;

export const PAGE_CURSOR_KEYS_ENV = "PAGINATION_CURSOR_KEYS";
export const PAGE_CURSOR_ACTIVE_KEY_ENV = "PAGINATION_CURSOR_ACTIVE_KEY";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertKind(kind: string): string {
  if (
    typeof kind !== "string" ||
    kind.length === 0 ||
    kind.length > 128 ||
    kind.trim() !== kind ||
    CURSOR_CONTROL_CHARS_RE.test(kind)
  ) {
    throw new TypeError("cursor kind must be a non-empty printable string of at most 128 chars");
  }
  return kind;
}

function assertFingerprint(fingerprint: string): string {
  if (typeof fingerprint !== "string" || !CURSOR_FINGERPRINT_RE.test(fingerprint)) {
    throw new TypeError("cursor fingerprint must be 64 lowercase hex characters");
  }
  return fingerprint;
}

/** Validate an opaque position tuple at the codec boundary. */
function validatePosition(value: unknown): CursorPosition {
  if (!Array.isArray(value) || value.length === 0 || value.length > CURSOR_MAX_POSITION_ITEMS) {
    throw new TypeError(
      `cursor position must be a tuple of 1..${CURSOR_MAX_POSITION_ITEMS} primitive values`,
    );
  }
  for (const part of value) {
    if (part === null || typeof part === "boolean") continue;
    if (typeof part === "number" && Number.isFinite(part)) continue;
    if (typeof part === "string" && part.length <= CURSOR_MAX_STRING_LENGTH) {
      continue;
    }
    throw new TypeError(
      `cursor position values must be finite numbers, strings up to ${CURSOR_MAX_STRING_LENGTH} chars, booleans or null`,
    );
  }
  return value as CursorPosition;
}

function normalizeKeySecret(secret: string | Uint8Array, version: string): Buffer {
  if (typeof secret !== "string") {
    if (!(secret instanceof Uint8Array) || secret.byteLength !== 32) {
      throw new CursorConfigurationError(`cursor key "${version}" must be exactly 32 bytes`);
    }
    return Buffer.from(secret);
  }
  const text = secret.trim();
  if (/^[0-9a-fA-F]{64}$/.test(text)) return Buffer.from(text, "hex");
  if (/^[A-Za-z0-9+/_-]+={0,2}$/.test(text)) {
    const decoded = Buffer.from(text, "base64url");
    if (decoded.length === 32) return decoded;
  }
  if (text.length >= 32) return createHash("sha256").update(text, "utf8").digest();
  throw new CursorConfigurationError(
    `cursor key "${version}" must be 32 bytes, 64 hex chars, base64url of 32 bytes, or a passphrase of at least 32 chars`,
  );
}

function cursorAad(keyVersion: string): Buffer {
  return Buffer.from(`${CURSOR_TOKEN_PREFIX}:${keyVersion}`, "utf8");
}

/**
 * AES-256-GCM cursor codec.
 *
 * Token layout: `pc1.<keyVersion>.<base64url(iv | tag | ciphertext)>`. The encrypted payload
 * contains the payload format version, collection kind, position tuple and query fingerprint.
 * The query binding (including `limit`, which is deliberately excluded) is not in the token at all;
 * the caller supplies the expected kind/fingerprint on decode. Old keys stay decrypt-only during
 * rotation. A missing/invalid key configuration throws; it never falls back to a hardcoded key.
 */
export function createCursorCodec(options: CursorCodecOptions): CursorCodec {
  if (!options || !Array.isArray(options.keys) || options.keys.length === 0) {
    throw new CursorConfigurationError("cursor codec requires at least one key");
  }
  const keys = new Map<string, Buffer>();
  for (const item of options.keys) {
    if (!CURSOR_KEY_VERSION_RE.test(item.version)) {
      throw new CursorConfigurationError(
        "cursor key version must be 1..32 characters of letters, digits, underscore or hyphen",
      );
    }
    if (keys.has(item.version))
      throw new CursorConfigurationError(`duplicate cursor key version "${item.version}"`);
    keys.set(item.version, normalizeKeySecret(item.secret, item.version));
  }
  const onlyKey = options.keys.length === 1 ? options.keys[0] : undefined;
  const activeKeyVersion = options.activeKeyVersion ?? onlyKey?.version;
  if (!activeKeyVersion) {
    throw new CursorConfigurationError(
      "cursor codec activeKeyVersion is required when more than one key is supplied",
    );
  }
  const activeKey = keys.get(activeKeyVersion);
  if (!activeKey)
    throw new CursorConfigurationError(
      `cursor active key version "${activeKeyVersion}" is not configured`,
    );

  return {
    encode<TPosition extends CursorPosition>(
      input: CursorBinding & { position: TPosition },
    ): string {
      const kind = assertKind(input.kind);
      const fingerprint = assertFingerprint(input.fingerprint);
      const position = validatePosition(input.position);
      const plaintext = Buffer.from(
        JSON.stringify({
          v: CURSOR_PAYLOAD_VERSION,
          k: kind,
          p: position,
          f: fingerprint,
        }),
        "utf8",
      );
      const iv = randomBytes(CURSOR_IV_LENGTH);
      const cipher = createCipheriv("aes-256-gcm", activeKey, iv, {
        authTagLength: CURSOR_TAG_LENGTH,
      });
      cipher.setAAD(cursorAad(activeKeyVersion));
      const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
      const tag = cipher.getAuthTag();
      const body = Buffer.concat([iv, tag, ciphertext]).toString("base64url");
      const token = `${CURSOR_TOKEN_PREFIX}.${activeKeyVersion}.${body}`;
      if (token.length > MAX_PAGE_CURSOR_LENGTH) {
        throw new RangeError(
          `cursor token exceeds the ${MAX_PAGE_CURSOR_LENGTH}-character wire bound`,
        );
      }
      return token;
    },

    decode<TPosition extends CursorPosition = CursorPosition>(
      token: string,
      binding: CursorBinding,
    ): TPosition {
      const expectedKind = assertKind(binding.kind);
      const expectedFingerprint = assertFingerprint(binding.fingerprint);
      if (
        typeof token !== "string" ||
        token.length === 0 ||
        token.length > MAX_PAGE_CURSOR_LENGTH
      ) {
        throw new InvalidCursorError("malformed");
      }
      const parts = token.split(".");
      if (parts.length !== 3) throw new InvalidCursorError("malformed");
      const [prefix, keyVersion, body] = parts;
      if (prefix !== CURSOR_TOKEN_PREFIX) {
        throw new InvalidCursorError("unknown_version");
      }
      if (!keyVersion || !CURSOR_KEY_VERSION_RE.test(keyVersion)) {
        throw new InvalidCursorError("malformed");
      }
      const key = keys.get(keyVersion);
      if (!key)
        throw new InvalidCursorError("unknown_version", "cursor key version is not supported");
      if (!body || !CURSOR_BODY_RE.test(body)) throw new InvalidCursorError("malformed");
      const raw = Buffer.from(body, "base64url");
      if (raw.toString("base64url") !== body) throw new InvalidCursorError("malformed");
      if (raw.length <= CURSOR_IV_LENGTH + CURSOR_TAG_LENGTH) {
        throw new InvalidCursorError("malformed");
      }
      const iv = raw.subarray(0, CURSOR_IV_LENGTH);
      const tag = raw.subarray(CURSOR_IV_LENGTH, CURSOR_IV_LENGTH + CURSOR_TAG_LENGTH);
      const ciphertext = raw.subarray(CURSOR_IV_LENGTH + CURSOR_TAG_LENGTH);
      let plaintext: Buffer;
      try {
        const decipher = createDecipheriv("aes-256-gcm", key, iv, {
          authTagLength: CURSOR_TAG_LENGTH,
        });
        decipher.setAAD(cursorAad(keyVersion));
        decipher.setAuthTag(tag);
        plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
      } catch {
        throw new InvalidCursorError("tampered");
      }
      let payload: unknown;
      try {
        payload = JSON.parse(plaintext.toString("utf8"));
      } catch {
        throw new InvalidCursorError("malformed");
      }
      if (!isRecord(payload)) throw new InvalidCursorError("malformed");
      if (payload.v !== CURSOR_PAYLOAD_VERSION) {
        throw new InvalidCursorError("unknown_version");
      }
      if (
        typeof payload.k !== "string" ||
        typeof payload.f !== "string" ||
        !Array.isArray(payload.p)
      ) {
        throw new InvalidCursorError("malformed");
      }
      if (payload.k !== expectedKind) throw new InvalidCursorError("wrong_kind");
      if (payload.f !== expectedFingerprint) throw new InvalidCursorError("wrong_query");
      let position: CursorPosition;
      try {
        position = validatePosition(payload.p);
      } catch {
        throw new InvalidCursorError("malformed");
      }
      return position as TPosition;
    },
  };
}

function canonicalJson(value: unknown, stack: Set<object>): string {
  if (value === null) return "null";
  if (typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new TypeError("cursor fingerprint input must contain only finite numbers");
    }
    return JSON.stringify(value);
  }
  if (typeof value !== "object") {
    throw new TypeError("cursor fingerprint input must be JSON-compatible");
  }
  if (stack.has(value)) throw new TypeError("cursor fingerprint input must not be circular");
  stack.add(value);
  let result: string;
  if (Array.isArray(value)) {
    result = `[${value.map((item) => canonicalJson(item, stack)).join(",")}]`;
  } else {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) {
      throw new TypeError("cursor fingerprint input must contain only plain objects and arrays");
    }
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort();
    result = `{${keys
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key], stack)}`)
      .join(",")}}`;
  }
  stack.delete(value);
  return result;
}

/**
 * Canonical SHA-256 binding for the **normalized** filters, search and sort of a page query.
 *
 * Object key order and omitted `undefined` fields do not change the result; array order does.
 * Pass `{ filters, search, sort }` (or the domain's normalized equivalent). Never pass `limit` or
 * `cursor`: limit may change between pages, and the cursor cannot include itself.
 */
export function pageCursorFingerprint(normalizedQuery: unknown): string {
  return createHash("sha256")
    .update(canonicalJson(normalizedQuery, new Set()), "utf8")
    .digest("hex");
}

export interface PageBuilderOptions extends CursorBinding {
  codec: CursorCodec;
}

/**
 * Build `{ items, nextCursor }` from a store query that fetched at most `limit + 1` rows.
 *
 * `nextCursor` is produced only when the extra row exists, and only from the last **returned**
 * row. A full page, short page, empty page or final page all return factual metadata; a guessed
 * cursor from `rows.length === limit` is impossible here.
 */
export function pageFromRows<T, TPosition extends CursorPosition>(
  rows: readonly T[],
  limit: number,
  positionOf: (row: T) => TPosition,
  options: PageBuilderOptions,
): CursorPage<T> {
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_LIMIT) {
    throw new RangeError(`page limit must be an integer from 1 to ${MAX_PAGE_LIMIT}`);
  }
  if (rows.length > limit + 1) {
    throw new RangeError("pageFromRows expects at most limit + 1 rows");
  }
  const items = rows.slice(0, limit);
  if (rows.length <= limit) return { items, nextCursor: null };
  const boundary = items[items.length - 1];
  if (boundary === undefined) return { items, nextCursor: null };
  return {
    items,
    nextCursor: options.codec.encode({
      kind: options.kind,
      fingerprint: options.fingerprint,
      position: positionOf(boundary),
    }),
  };
}

export type PageQueryOptions = PageQueryConfig;

export interface PageQuery {
  /** The effective limit after endpoint capping, never above {@link MAX_PAGE_LIMIT}. */
  limit: number;
  maxLimit: number;
  /** True when a valid larger requested limit was capped to `maxLimit`. */
  capped: boolean;
  /** Opaque wire cursor, or null for the first page. */
  cursor: string | null;
}

/**
 * Parse the standard `limit`/`cursor` query fields from a Hono request.
 *
 * Parsing goes through the shared contract schema. Invalid limits throw `InvalidPageLimitError`;
 * an empty or over-bound cursor throws `InvalidCursorError`; neither falls back to a default page.
 * Domain filters are parsed separately by the endpoint's own contract schema.
 */
export function parsePageQuery(c: Pick<Context, "req">, options: PageQueryOptions = {}): PageQuery {
  const rawLimit = c.req.query("limit");
  const rawCursor = c.req.query("cursor");
  const parsed = pageQuerySchema(options).safeParse({ limit: rawLimit, cursor: rawCursor });
  if (!parsed.success) {
    const limitIssue = parsed.error.issues.find((issue) => issue.path[0] === "limit");
    if (limitIssue) throw new InvalidPageLimitError();
    throw new InvalidCursorError("malformed");
  }
  const maxLimit = options.maxLimit ?? MAX_PAGE_LIMIT;
  const requested = rawLimit === undefined ? parsed.data.limit : Number(rawLimit);
  return {
    limit: parsed.data.limit,
    maxLimit,
    capped: rawLimit !== undefined && requested > parsed.data.limit,
    cursor: parsed.data.cursor ?? null,
  };
}

export interface PageRequestOptions extends PageBuilderOptions, PageQueryConfig {}

export interface PageWindow<TPosition extends CursorPosition = CursorPosition> {
  limit: number;
  maxLimit: number;
  capped: boolean;
  /** Decoded keyset position, or null for the first page. Raw ciphertext never leaves HTTP. */
  position: TPosition | null;
}

/**
 * One-step Hono request parser: validate the page query and decode/verify the cursor against the
 * collection kind and normalized-query fingerprint. Cursors are positions only and never replace
 * authentication, org scoping or row permission filters.
 */
export function parsePageRequest<TPosition extends CursorPosition = CursorPosition>(
  c: Pick<Context, "req">,
  options: PageRequestOptions,
): PageWindow<TPosition> {
  const query = parsePageQuery(c, options);
  const position =
    query.cursor === null
      ? null
      : options.codec.decode<TPosition>(query.cursor, {
          kind: options.kind,
          fingerprint: options.fingerprint,
        });
  return {
    limit: query.limit,
    maxLimit: query.maxLimit,
    capped: query.capped,
    position,
  };
}

/** Which side of a keyset boundary a page request reads: display-forward or display-backward. */
export type PageDirection = "after" | "before";

/**
 * A bidirectional keyset cursor position: the direction plus the boundary row's sort key.
 *
 * `after` walks forward in display order (the "next" page); `before` walks backward to the page
 * that precedes the boundary. Both directions are real server positions, so a URL-owned cursor
 * can restore a page after reload or Back/Forward without the client replaying history.
 */
export type DirectedCursorPosition<TKey extends CursorPosition = CursorPosition> = readonly [
  PageDirection,
  ...TKey,
];

export function splitDirectedCursorPosition(raw: CursorPosition): {
  direction: PageDirection;
  key: CursorPosition;
} {
  const [direction, ...rest] = raw;
  if (direction !== "after" && direction !== "before") {
    throw new InvalidCursorError("malformed");
  }
  if (rest.length === 0) throw new InvalidCursorError("malformed");
  return { direction, key: rest };
}

export interface PageWithPrevious<T> {
  items: T[];
  nextCursor: string | null;
  previousCursor: string | null;
}

/**
 * Build a keyset page in both directions.
 *
 * `fetchRows` returns rows nearest the requested boundary first: for `after` that is display
 * order, for `before` that is reverse display order. The helper reverses a backward page into
 * display order and mints both real cursors:
 * - `nextCursor` is the boundary after the page's last row when another row exists outward, or
 *   when the page was reached backwards (the row the caller came from still exists).
 * - `previousCursor` is the boundary before the page's first row when the caller came from a
 *   cursor, or when the backward fetch proved there are newer rows beyond this page.
 * A first page has no previous cursor. No offsets, no client-side history.
 */
export async function fetchCursorPageWithPrevious<
  T,
  TKey extends CursorPosition = CursorPosition,
>(options: {
  limit: number;
  position: DirectedCursorPosition<TKey> | null;
  fetchRows: (input: { direction: PageDirection; key: TKey | null; limit: number }) => Promise<T[]>;
  positionOf: (row: T) => TKey;
  codec: CursorCodec;
  kind: string;
  fingerprint: string;
}): Promise<PageWithPrevious<T>> {
  const { limit } = options;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_LIMIT) {
    throw new RangeError(`page limit must be an integer from 1 to ${MAX_PAGE_LIMIT}`);
  }
  const indexSafeLimit = limit;
  const position = options.position;
  const direction: PageDirection = position === null ? "after" : position[0];
  const key = position === null ? null : (position.slice(1) as unknown as TKey);
  const rows = await options.fetchRows({ direction, key, limit: indexSafeLimit + 1 });

  const nearest = rows.slice(0, indexSafeLimit);
  const items = direction === "before" ? [...nearest].reverse() : nearest;
  const hasMoreOutward = rows.length > indexSafeLimit;

  const encode = (dir: PageDirection, row: T): string =>
    options.codec.encode({
      kind: options.kind,
      fingerprint: options.fingerprint,
      position: [dir, ...options.positionOf(row)] as CursorPosition,
    });

  if (items.length === 0) return { items, nextCursor: null, previousCursor: null };
  const first = items[0] as T;
  const last = items[items.length - 1] as T;
  if (direction === "before") {
    return {
      items,
      nextCursor: encode("after", last),
      previousCursor: hasMoreOutward ? encode("before", first) : null,
    };
  }
  return {
    items,
    nextCursor: hasMoreOutward ? encode("after", last) : null,
    previousCursor: position !== null ? encode("before", first) : null,
  };
}

/**
 * Runtime key configuration for the shared cursor codec.
 *
 * Environment:
 *   PAGINATION_CURSOR_KEYS='{"1":"<32-byte secret>","2":"<32-byte secret>"}'
 *   PAGINATION_CURSOR_ACTIVE_KEY=2
 *
 * Secrets may be 64 hex chars, base64/base64url of 32 bytes, or a passphrase of at least 32
 * characters. During rotation keep the old key in the map and point the active key at the new
 * version; encoded tokens carry the key version so old cursors still decrypt. Missing/invalid
 * configuration throws instead of inventing a key.
 */
export function cursorCodecFromEnv(
  env: Readonly<Record<string, string | undefined>> = process.env,
): CursorCodec {
  const rawKeys = env[PAGE_CURSOR_KEYS_ENV]?.trim();
  if (!rawKeys) {
    throw new CursorConfigurationError(
      `${PAGE_CURSOR_KEYS_ENV} is required: a JSON object mapping cursor key versions to secrets`,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawKeys);
  } catch {
    throw new CursorConfigurationError(`${PAGE_CURSOR_KEYS_ENV} must be valid JSON`);
  }
  if (!isRecord(parsed)) {
    throw new CursorConfigurationError(
      `${PAGE_CURSOR_KEYS_ENV} must be a JSON object mapping version to secret`,
    );
  }
  const keys: CursorKeyConfig[] = [];
  for (const [version, secret] of Object.entries(parsed)) {
    if (typeof secret !== "string" || secret.trim().length === 0) {
      throw new CursorConfigurationError(
        `${PAGE_CURSOR_KEYS_ENV} secret for key "${version}" must be a non-empty string`,
      );
    }
    keys.push({ version, secret });
  }
  if (keys.length === 0)
    throw new CursorConfigurationError(`${PAGE_CURSOR_KEYS_ENV} must contain at least one key`);
  const activeKeyVersion = env[PAGE_CURSOR_ACTIVE_KEY_ENV]?.trim() || undefined;
  if (!activeKeyVersion && keys.length > 1) {
    throw new CursorConfigurationError(
      `${PAGE_CURSOR_ACTIVE_KEY_ENV} is required when ${PAGE_CURSOR_KEYS_ENV} contains more than one key`,
    );
  }
  return createCursorCodec({
    keys,
    ...(activeKeyVersion ? { activeKeyVersion } : {}),
  });
}

/**
 * One lazily-resolved deployment codec for one consumer (a service instance, route registration or
 * request). The resolved codec lives in this closure, never in module state: composition and tests
 * can inject another codec, and a fresh consumer starts from the current environment.
 *
 * The first encode/decode resolves `cursorCodecFromEnv()`, so a first/final page with no cursor
 * never requires key material.
 */
export function lazyCursorCodecFromEnv(): CursorCodec {
  let resolved: CursorCodec | null = null;
  const resolve = (): CursorCodec => {
    if (!resolved) resolved = cursorCodecFromEnv();
    return resolved;
  };
  return {
    encode: (input) => resolve().encode(input),
    decode: (token, binding) => resolve().decode(token, binding),
  };
}
