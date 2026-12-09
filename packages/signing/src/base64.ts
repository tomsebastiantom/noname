/**
 * Base64 and base64url helpers, runtime-neutral.
 *
 * Only `btoa`/`atob`, `TextEncoder`/`TextDecoder` and typed arrays — no `Buffer`, no `node:` imports. Both the
 * Workers runtime and Node provide these, which is what lets one module serve the edge and the API.
 *
 * Two decoders, because the two inputs have opposite requirements (SIG-02):
 * - **operator-pasted key material** — leniency is a feature: Vault, `openssl` and Wrangler dashboards all paste
 *   different alphabets and padding;
 * - **aggregate signature fields** — canonical is the requirement: a signature string that verifies under several
 *   encodings cannot be compared byte-wise, and any dedupe keyed on its text is bypassable.
 */

/** URL-safe base64 without padding, as JWS/DSSE payloads and JWKS material require. */
export function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export class InvalidBase64Error extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidBase64Error";
  }
}

/**
 * Lenient decode for **key material pasted by an operator**.
 *
 * Accepts base64url and standard base64, padded or not. Refusing one of them produces a failure that looks like a
 * bad key rather than a bad encoding. Do not use this on a signature field.
 */
export function fromBase64(value: string): Uint8Array {
  // Strip any existing padding first: operators paste padded and unpadded values interchangeably.
  const normalised = value.trim().replace(/-/g, "+").replace(/_/g, "/").replace(/=+$/, "");
  const padded = normalised + "=".repeat((4 - (normalised.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

/**
 * Strict decode for a **signature or JWS segment**: canonical base64url only — the URL-safe alphabet, no padding.
 *
 * Accepting `+/8=` here would mean one signature has many valid spellings; the bytes still verify, but the stored
 * string becomes non-comparable and a replay check keyed on its text is bypassed.
 */
export function fromBase64UrlStrict(value: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(value)) {
    throw new InvalidBase64Error("expected unpadded base64url (no padding, no + or /)");
  }
  if (value.length % 4 === 1) {
    throw new InvalidBase64Error("invalid base64url length");
  }
  const standard = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = standard + "=".repeat((4 - (standard.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

/** True when a string is already canonical base64url (what we write, so what we compare). */
export function isCanonicalBase64Url(value: string): boolean {
  return /^[A-Za-z0-9_-]*$/.test(value) && value.length % 4 !== 1;
}

export function textToBase64Url(text: string): string {
  return toBase64Url(new TextEncoder().encode(text));
}

export function base64UrlToText(value: string): string {
  const bytes = fromBase64UrlStrict(value);
  return new TextDecoder().decode(bytes);
}

/**
 * A real `ArrayBuffer` copy.
 *
 * WebCrypto's `BufferSource` wants an `ArrayBuffer`-backed view, while `Uint8Array` is generic over
 * `ArrayBufferLike`; copying also stops a caller mutating the bytes while the runtime is signing them.
 */
export function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return copy;
}
