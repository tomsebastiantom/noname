/**
 * Runtime-neutral encrypted session cookie codec.
 *
 * One AEAD (AES-256-GCM) implementation shared by the auth origin (which creates the cookie at completed login)
 * and the edge BFF (which is the sole decrypt/refresh/reissue owner). It uses only WebCrypto and portable
 * base64 helpers, so Bun, Node 20+ and Cloudflare Workers execute the same code.
 *
 * The cookie is confidential and integrity-protected: nothing in it is readable or trustworthy without the key.
 * The request host and surface are authenticated as AEAD associated data, so a cookie copied to another host does
 * not decrypt there even though `__Host-` only constrains where a browser sends it.
 */

export const SESSION_COOKIE_NAME = "__Host-nn_session";
export const SESSION_CSRF_COOKIE_NAME = "__Host-nn_csrf";
export const SESSION_COOKIE_SURFACE = "web";
export const SESSION_COOKIE_VERSION = 1;

/** Chunk size chosen so name + attributes + value stay under the ~4 KiB per-cookie browser limit. */
const CHUNK_SIZE = 3000;
export const MAX_SESSION_COOKIE_CHUNKS = 8;
const IV_BYTES = 12;

export interface SessionKey {
  kid: string;
  key: Uint8Array;
}

export interface SessionKeyring {
  current: SessionKey;
  /** Accepted for decrypt only during a key rotation overlap. */
  previous?: SessionKey;
}

export interface SessionCookieData {
  /** Wire format version; must equal SESSION_COOKIE_VERSION. */
  v: typeof SESSION_COOKIE_VERSION;
  /** Key id that encrypted this value; must match the envelope header and the AAD. */
  kid: string;
  uid: string;
  orgId: string;
  accessToken: string;
  accessExpiresAt: number;
  refreshToken: string;
  /** Local policy cap on refreshes; a rejected refresh is the authority. */
  refreshExpiresAt: number;
  absoluteExpiresAt: number;
  idleExpiresAt: number;
  lastSeenAt: number;
  csrf: string;
}

export type SessionDecodeFailure = "malformed" | "unknown_kid" | "auth_failed" | "expired";

export type SessionDecodeResult =
  | { ok: true; payload: SessionCookieData }
  | { ok: false; reason: SessionDecodeFailure; detail?: string };

export interface SessionCookieRead {
  kind: "ok" | "none" | "malformed";
  value?: string;
  detail?: string;
}

const KID_RE = /^[A-Za-z0-9._:-]{1,64}$/;

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCodePoint(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64Decode(value: string): Uint8Array<ArrayBuffer> | null {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  try {
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

function parseConfiguredKey(value: unknown, label: string): SessionKey {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`SESSION_COOKIE_KEYS.${label} must be {kid, key}`);
  }
  const record = value as { kid?: unknown; key?: unknown };
  const kid = typeof record.kid === "string" ? record.kid.trim() : "";
  if (!KID_RE.test(kid)) {
    throw new Error(`SESSION_COOKIE_KEYS.${label}.kid must match ${KID_RE.source}`);
  }
  const key = typeof record.key === "string" ? base64Decode(record.key.trim()) : null;
  if (!key || key.length !== 32) {
    throw new Error(`SESSION_COOKIE_KEYS.${label}.key must be a base64 32-byte AES-256 key`);
  }
  return { kid, key };
}

/**
 * Parse `SESSION_COOKIE_KEYS`:
 * `{"current":{"kid":"...","key":"<base64 32 bytes>"},"previous":{"kid":"...","key":"..."}}`.
 * Missing or invalid configuration fails closed; a previous key is optional.
 */
export function parseSessionCookieKeys(raw: string | undefined): SessionKeyring {
  if (!raw?.trim()) {
    throw new Error("SESSION_COOKIE_KEYS is required (base64 AES-256 keys, never committed)");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    throw new Error("SESSION_COOKIE_KEYS must be valid JSON");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("SESSION_COOKIE_KEYS must be an object");
  }
  const record = parsed as { current?: unknown; previous?: unknown };
  const current = parseConfiguredKey(record.current, "current");
  const previous = record.previous ? parseConfiguredKey(record.previous, "previous") : undefined;
  if (previous && previous.kid === current.kid) {
    throw new Error("SESSION_COOKIE_KEYS previous key id must differ from current");
  }
  return { current, ...(previous ? { previous } : {}) };
}

/** Lower-case the Host header; rejects empty values rather than binding to an empty host. */
export function normalizeSessionHost(host: string): string {
  const normalized = host.split(",")[0]?.trim().toLowerCase().replace(/\.$/, "");
  if (!normalized) throw new Error("session host is required");
  return normalized;
}

function buildAad(input: { kid: string; host: string; surface: string }): Uint8Array {
  const host = normalizeSessionHost(input.host);
  if (!input.surface.trim()) throw new Error("session surface is required");
  return new TextEncoder().encode(
    `noname-session;v=${SESSION_COOKIE_VERSION};kid=${input.kid};surface=${input.surface.trim()};host=${host}`,
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function validNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

export function isValidSessionCookieData(value: unknown): value is SessionCookieData {
  if (!isRecord(value)) return false;
  if (value.v !== SESSION_COOKIE_VERSION) return false;
  if (typeof value.kid !== "string" || !KID_RE.test(value.kid)) return false;
  for (const field of ["uid", "orgId", "accessToken", "refreshToken", "csrf"] as const) {
    if (typeof value[field] !== "string" || !value[field]) return false;
  }
  for (const field of [
    "accessExpiresAt",
    "refreshExpiresAt",
    "absoluteExpiresAt",
    "idleExpiresAt",
    "lastSeenAt",
  ] as const) {
    if (!validNumber(value[field])) return false;
  }
  return true;
}

function keyForKid(keyring: SessionKeyring, kid: string): SessionKey | null {
  if (keyring.current.kid === kid) return keyring.current;
  if (keyring.previous?.kid === kid) return keyring.previous;
  return null;
}

async function importKey(key: Uint8Array): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", bufferSource(key), { name: "AES-GCM" }, false, [
    "encrypt",
    "decrypt",
  ]);
}

/** WebCrypto's DOM types require an ArrayBuffer-backed view; copy a view whose buffer type is wider. */
function bufferSource(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  if (
    bytes.buffer instanceof ArrayBuffer &&
    bytes.byteOffset === 0 &&
    bytes.byteLength === bytes.buffer.byteLength
  ) {
    return bytes as Uint8Array<ArrayBuffer>;
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
}

export interface SessionCookieContext {
  host: string;
  surface?: string;
}

/**
 * Encrypt a session payload with the current key. The resolved payload's `kid` is the current key id.
 */
export async function encryptSessionCookieData(
  payload: SessionCookieData,
  keyring: SessionKeyring,
  context: SessionCookieContext,
): Promise<string> {
  const key = keyring.current;
  const body: SessionCookieData = { ...payload, v: SESSION_COOKIE_VERSION, kid: key.kid };
  if (!isValidSessionCookieData(body)) {
    throw new Error("Invalid session payload");
  }
  const surface = context.surface ?? SESSION_COOKIE_SURFACE;
  const iv = bufferSource(crypto.getRandomValues(new Uint8Array(IV_BYTES)));
  const ciphertext = await crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv: bufferSource(iv),
      additionalData: bufferSource(buildAad({ kid: key.kid, host: context.host, surface })),
    },
    await importKey(key.key),
    new TextEncoder().encode(JSON.stringify(body)),
  );
  return `${SESSION_COOKIE_VERSION}.${key.kid}.${base64UrlEncode(iv)}.${base64UrlEncode(new Uint8Array(ciphertext))}`;
}

/**
 * Authenticate, decrypt and validate a cookie value. Never leaks whether the failure was due to a tampered
 * ciphertext beyond the fixed reason code; callers must not log the value or payload.
 */
export async function decryptSessionCookie(
  rawValue: string,
  keyring: SessionKeyring,
  context: SessionCookieContext & { now?: number },
): Promise<SessionDecodeResult> {
  const now = context.now ?? Date.now();
  const value = rawValue.trim();
  const parts = value.split(".");
  if (parts.length !== 4 || parts[0] !== String(SESSION_COOKIE_VERSION)) {
    return { ok: false, reason: "malformed" };
  }
  const [, kid, ivPart, ciphertextPart] = parts as [string, string, string, string];
  const key = keyForKid(keyring, kid);
  if (!key) return { ok: false, reason: "unknown_kid" };
  const iv = base64Decode(ivPart);
  const ciphertext = base64Decode(ciphertextPart);
  if (!iv || iv.length !== IV_BYTES || !ciphertext) {
    return { ok: false, reason: "malformed" };
  }
  const surface = context.surface ?? SESSION_COOKIE_SURFACE;
  let plaintext: ArrayBuffer;
  try {
    plaintext = await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: bufferSource(iv),
        additionalData: bufferSource(buildAad({ kid, host: context.host, surface })),
      },
      await importKey(key.key),
      bufferSource(ciphertext),
    );
  } catch {
    return { ok: false, reason: "auth_failed" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(plaintext)) as unknown;
  } catch {
    return { ok: false, reason: "malformed" };
  }
  if (
    !isValidSessionCookieData(parsed) ||
    parsed.kid !== kid ||
    parsed.v !== SESSION_COOKIE_VERSION
  ) {
    return { ok: false, reason: "auth_failed" };
  }
  if (now >= parsed.absoluteExpiresAt) {
    return { ok: false, reason: "expired", detail: "absolute" };
  }
  if (now >= parsed.refreshExpiresAt) {
    return { ok: false, reason: "expired", detail: "refresh" };
  }
  if (now >= parsed.idleExpiresAt) {
    return { ok: false, reason: "expired", detail: "idle" };
  }
  return { ok: true, payload: parsed };
}

function splitCookies(cookieHeader: string | undefined): Map<string, string> {
  const cookies = new Map<string, string>();
  if (!cookieHeader) return cookies;
  for (const part of cookieHeader.split(";")) {
    const piece = part.trim();
    if (!piece) continue;
    const separator = piece.indexOf("=");
    if (separator <= 0) continue;
    const name = piece.slice(0, separator).trim();
    if (name && !cookies.has(name)) cookies.set(name, piece.slice(separator + 1).trim());
  }
  return cookies;
}

const CHUNK_RE = /^(\d+)\.(\d+)\.([\s\S]+)$/;
const NUMBERED_CHUNK_RE = /^__Host-nn_session_(\d+)$/;

function parseChunkPart(
  value: string | undefined,
): { index: number; total: number; part: string } | null {
  if (!value) return null;
  const match = CHUNK_RE.exec(value);
  if (!match) return null;
  const index = Number.parseInt(match[1] ?? "", 10);
  const total = Number.parseInt(match[2] ?? "", 10);
  const part = match[3] ?? "";
  if (
    !Number.isFinite(index) ||
    !Number.isFinite(total) ||
    total < 1 ||
    total > MAX_SESSION_COOKIE_CHUNKS
  ) {
    return null;
  }
  if (index < 0 || index >= total || part.length === 0) return null;
  return { index, total, part };
}

/** Parse the browser's `Cookie` header into the assembled ciphertext. */
export function readSessionCookieHeader(cookieHeader: string | undefined): SessionCookieRead {
  const cookies = splitCookies(cookieHeader);
  const baseValue = cookies.get(SESSION_COOKIE_NAME);
  const numbered = [...cookies.keys()].filter((name) => NUMBERED_CHUNK_RE.test(name));
  if (!baseValue && numbered.length === 0) return { kind: "none" };
  if (!baseValue) return { kind: "malformed", detail: "missing base session cookie" };
  const base = parseChunkPart(baseValue);
  if (!base || base.index !== 0)
    return { kind: "malformed", detail: "invalid base session cookie" };
  if (base.total === 1) return { kind: "ok", value: base.part };
  const parts = new Array<string>(base.total);
  parts[0] = base.part;
  for (let index = 1; index < base.total; index += 1) {
    const parsed = parseChunkPart(cookies.get(`${SESSION_COOKIE_NAME}_${index}`));
    if (!parsed || parsed.total !== base.total || parsed.index !== index) {
      return { kind: "malformed", detail: `missing session cookie chunk ${index}` };
    }
    parts[index] = parsed.part;
  }
  return { kind: "ok", value: parts.join("") };
}

/** True when the request carries any part of the session cookie (used for CSRF/origin gating). */
export function hasSessionCookie(cookieHeader: string | undefined): boolean {
  const cookies = splitCookies(cookieHeader);
  if (cookies.has(SESSION_COOKIE_NAME)) return true;
  return [...cookies.keys()].some((name) => NUMBERED_CHUNK_RE.test(name));
}

/** Split an encrypted value into cookie pairs: base name `__Host-nn_session` plus numbered continuation chunks. */
export function encodeSessionCookieChunks(
  ciphertext: string,
): Array<{ name: string; value: string }> {
  if (!ciphertext) throw new Error("session ciphertext is required");
  const parts: string[] = [];
  for (let offset = 0; offset < ciphertext.length; offset += CHUNK_SIZE) {
    parts.push(ciphertext.slice(offset, offset + CHUNK_SIZE));
  }
  if (parts.length > MAX_SESSION_COOKIE_CHUNKS) {
    throw new Error("session payload exceeds the maximum cookie chunks");
  }
  return parts.map((part, index) => ({
    name: index === 0 ? SESSION_COOKIE_NAME : `${SESSION_COOKIE_NAME}_${index}`,
    value: `${index}.${parts.length}.${part}`,
  }));
}

function sessionCookieAttributes(maxAgeSeconds: number, httpOnly: boolean): string {
  const maxAge = Math.max(0, Math.floor(maxAgeSeconds));
  return `Path=/; ${httpOnly ? "HttpOnly; " : ""}Secure; SameSite=Lax; Max-Age=${maxAge}`;
}

function presentedChunkIndexes(cookieHeader: string | undefined): number[] {
  const cookies = splitCookies(cookieHeader);
  const indexes: number[] = [];
  for (const name of cookies.keys()) {
    const match = NUMBERED_CHUNK_RE.exec(name);
    if (match) indexes.push(Number.parseInt(match[1] ?? "", 10));
  }
  return indexes.filter((index) => Number.isFinite(index));
}

/** Value of the readable CSRF companion cookie, or null. */
export function readCsrfCookie(cookieHeader: string | undefined): string | null {
  const value = splitCookies(cookieHeader).get(SESSION_CSRF_COOKIE_NAME);
  return value && value.trim() ? value.trim() : null;
}

/**
 * Build the `Set-Cookie` headers for a session:
 * - `__Host-nn_session` (+ numbered chunks when the ciphertext exceeds one cookie), HttpOnly, Secure,
 *   SameSite=Lax, Path=/, no Domain;
 * - `__Host-nn_csrf` companion (readable by same-origin script so it can echo the token in a header), and
 * - clearing headers for numbered chunks a previous larger cookie left behind.
 */
export function buildSessionSetCookieHeaders(
  ciphertext: string,
  maxAgeSeconds: number,
  csrfToken: string,
  presentedCookieHeader?: string,
): string[] {
  if (!csrfToken.trim()) throw new Error("csrf token is required");
  const chunks = encodeSessionCookieChunks(ciphertext);
  const headers = chunks.map(
    (chunk) => `${chunk.name}=${chunk.value}; ${sessionCookieAttributes(maxAgeSeconds, true)}`,
  );
  headers.push(
    `${SESSION_CSRF_COOKIE_NAME}=${csrfToken}; ${sessionCookieAttributes(maxAgeSeconds, false)}`,
  );
  const used = new Set(chunks.map((chunk) => chunk.name));
  for (const index of presentedChunkIndexes(presentedCookieHeader)) {
    const name = `${SESSION_COOKIE_NAME}_${index}`;
    if (used.has(name)) continue;
    headers.push(`${name}=; ${sessionCookieAttributes(0, true)}`);
  }
  return headers;
}

/** `Set-Cookie` headers that clear the session and CSRF cookies (all chunks presented by the request). */
export function buildSessionClearCookieHeaders(presentedCookieHeader?: string): string[] {
  const headers = [`${SESSION_COOKIE_NAME}=; ${sessionCookieAttributes(0, true)}`];
  for (const index of presentedChunkIndexes(presentedCookieHeader)) {
    headers.push(`${SESSION_COOKIE_NAME}_${index}=; ${sessionCookieAttributes(0, true)}`);
  }
  headers.push(`${SESSION_CSRF_COOKIE_NAME}=; ${sessionCookieAttributes(0, false)}`);
  return headers;
}

/** Cookie Max-Age from the payload's own deadlines (idle, refresh cap and absolute). */
export function sessionCookieMaxAgeSeconds(payload: SessionCookieData, now: number): number {
  const deadline = Math.min(
    payload.idleExpiresAt,
    payload.absoluteExpiresAt,
    payload.refreshExpiresAt,
  );
  return Math.max(0, Math.floor((deadline - now) / 1000));
}
