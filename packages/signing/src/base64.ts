/**
 * Base64 and base64url helpers, runtime-neutral.
 *
 * Only `btoa`/`atob`, `TextEncoder`/`TextDecoder` and typed arrays — no `Buffer`, no `node:` imports. Both the
 * Workers runtime and Node provide these, which is what lets one module serve the edge and the API.
 */

/** URL-safe base64 without padding, as JWS/DSSE payloads and JWKS material require. */
export function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * Accepts base64url **and** standard base64 (unpadded or padded).
 *
 * Operators paste values from Vault, from `openssl`, and from Wrangler dashboards; all three formats circulate.
 * Refusing one of them produces a failure that looks like a bad key rather than a bad encoding.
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

/** Backwards-compatible alias: the name is about the *output* format, not the accepted input. */
export const fromBase64Url = fromBase64;

export function textToBase64Url(text: string): string {
  return toBase64Url(new TextEncoder().encode(text));
}

export function base64UrlToText(value: string): string {
  const bytes = fromBase64(value);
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
