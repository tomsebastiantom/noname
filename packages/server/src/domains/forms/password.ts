import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { type FormSettings, isFormPasswordSecret } from "@noname/documents";
import { noteSwallowed } from "../../platform/swallowed";
import { FORM_ACCESS_TTL_SECONDS, readFormAccessClaims, verifyFormAccessToken } from "./tokens";

/**
 * The form password gate (RFC-FORM-003 §5.3): hashing, the cookie's shape, and the one "may this request see the
 * form" decision.
 *
 * **What is stored is a hash, and the parameters travel with it.** The precedent is Keycloak's resource/client
 * secrets: a credential is never recoverable from storage, a random salt per instance means two forms with the same
 * password do not share a digest, and the cost parameters live beside the digest so a later deployment can raise the
 * cost without invalidating every existing gate. `scrypt` (not argon2) because `node:crypto` ships it: no native
 * dependency, no build step, and the RFC's "one credential surface, no new service" is satisfied by the runtime.
 *
 * **What crosses the wire is a token, not the password.** A visitor proves the password once; the route mints a
 * short-lived HMAC-signed token (30 minutes, scoped to this org + form, signed with the same secret as the capture
 * links) and sets it as an HttpOnly cookie. `render`/`submit`/`partial` verify the claim, never the password, so the
 * password never travels again — and no credential is ever logged, because nothing here writes one to a log.
 *
 * Verification is deliberately **fail-closed on a malformed stored secret**: a gate that cannot be checked must not
 * open. It is also constant-time on the digest (`timingSafeEqual`), and the caller rate-limits attempts per address,
 * because a hash does not stop an online guess.
 */

/** scrypt cost. 2^14 × 8 × 1 ≈ 16 MB and ~50–90 ms per check: costly enough to matter, cheap enough for a page load. */
export const SCRYPT_PARAMS = { n: 16_384, r: 8, p: 1, keylen: 32 } as const;

/** `node:crypto`'s default maxmem (32 MB) is below what `N=16384, r=8` needs; set it explicitly. */
const SCRYPT_MAXMEM = 64 * 1024 * 1024;

/** 16 random bytes: two forms (or two resets of one form) must never share a salt. */
const SALT_BYTES = 16;

/** The stored shape, named from the contract rather than re-declared (`documents` owns the definition). */
export type FormPasswordSecret = NonNullable<FormSettings["password"]>;

/** The cookie's name prefix, keyed by slug below: one browser can hold several unlocked forms without collisions. */
export const FORM_ACCESS_COOKIE_PREFIX = "noname_form_access_";

/**
 * How long one proof of the password lasts — declared where the token's `exp` is minted (`tokens.ts`) and read here so
 * the cookie's `Max-Age` and the claim cannot disagree.
 *
 * Short on purpose: the gate protects a link that may be forwarded, so an hour-long cookie would keep a forwarded
 * link open after the visitor who knew the password walked away. Thirty minutes covers filling in a long form and is
 * short enough that a leaked cookie is stale by the time it is used.
 */
export { FORM_ACCESS_TTL_SECONDS };

/** The form's cookie name, keyed by **slug**: the route knows the slug before it resolves the row. */
export function formAccessCookieName(slug: string): string {
  return `${FORM_ACCESS_COOKIE_PREFIX}${slug}`;
}

/**
 * Hash a plaintext password for storage.
 *
 * Called by the one write path (`PATCH /api/forms/:id/settings`), never by a read. The plaintext exists in memory for
 * the length of this call and is never stored, echoed, audited or logged.
 */
export function hashFormPassword(password: string): FormPasswordSecret {
  const salt = randomBytes(SALT_BYTES);
  const hash = scryptSync(password, salt, SCRYPT_PARAMS.keylen, {
    N: SCRYPT_PARAMS.n,
    r: SCRYPT_PARAMS.r,
    p: SCRYPT_PARAMS.p,
    maxmem: SCRYPT_MAXMEM,
  });
  return {
    algorithm: "scrypt",
    salt: salt.toString("base64"),
    hash: hash.toString("base64"),
    n: SCRYPT_PARAMS.n,
    r: SCRYPT_PARAMS.r,
    p: SCRYPT_PARAMS.p,
    keylen: SCRYPT_PARAMS.keylen,
  };
}

/**
 * Does `candidate` match the stored digest?
 *
 * False for an unsupported algorithm, a malformed digest and a mismatched length — a gate that cannot be checked is
 * closed. `timingSafeEqual` compares the derived keys, so a wrong password costs the same as a right one (the caller
 * still rate-limits: constant time does not stop an online dictionary).
 */
/**
 * Is this value the **hashed** secret the API writes?
 *
 * The guard is `@noname/documents`' (the same one the storage gate uses), re-checked here because verification is a
 * security boundary in its own right: a `keylen: 0` digest derives a zero-length buffer, and comparing two empty
 * buffers with `timingSafeEqual` returns true for **any** candidate — a row edited by hand would then open the form.
 * One rule, called from both places, rather than a second interpretation of the shape.
 */
export function verifyFormPassword(secret: unknown, candidate: string): boolean {
  // Fail closed on anything the shape guard does not recognise: an unsupported algorithm, a bad salt or digest, a
  // non-power-of-two cost, or a key length of zero.
  if (!isFormPasswordSecret(secret)) return false;
  const stored = secret;
  let expected: Buffer;
  try {
    expected = Buffer.from(stored.hash, "base64");
  } catch (cause) {
    noteSwallowed("forms.password.digest", cause);
    return false;
  }
  let derived: Buffer;
  try {
    derived = scryptSync(candidate, Buffer.from(stored.salt, "base64"), stored.keylen, {
      N: stored.n,
      r: stored.r,
      p: stored.p,
      maxmem: SCRYPT_MAXMEM,
    });
  } catch (cause) {
    // Parameters the runtime refuses (a corrupted row, a cost above the memory cap): refuse the attempt, do not throw
    // a 500 at a visitor. The message carries no secret — the cause is the runtime's, the candidate is not in it.
    noteSwallowed("forms.password.derive", cause);
    return false;
  }
  if (derived.length !== expected.length) return false;
  return timingSafeEqual(derived, expected);
}

/**
 * A stable, non-secret fingerprint of a stored digest.
 *
 * What the access token binds to, so **rotating the password invalidates every token minted under the old one**. The
 * alternative — a token that only names the form — leaves a leaked cookie working for the rest of its 30 minutes after
 * an operator reacts to the leak, which is precisely when rotation is supposed to mean something. It is a hash of the
 * hash: revealing it (it travels inside a signed token) says nothing an attacker can use, and the token is HMAC-signed
 * over the whole payload anyway.
 */
export function formAccessFingerprint(secret: FormPasswordSecret): string {
  return createHash("sha256")
    .update(`${secret.algorithm}:${secret.salt}:${secret.hash}`)
    .digest("base64url")
    .slice(0, 22);
}

/**
 * May this request see the form?
 *
 * Three answers, and the order matters:
 * 1. no stored gate → yes (the common case, one optional-chained read);
 * 2. a gate and no token → no;
 * 3. a gate and a token → the token's claim decides (org, form, **the digest it was minted for**, and expiry, with a
 *    constant-time signature comparison).
 *
 * A malformed stored secret still answers "no": presence is the gate, so an unverifiable row must close, not open —
 * and a secret no verifier can check has no fingerprint to match, which closes it by the same rule.
 */
export function formAccessSatisfied(
  secret: FormPasswordSecret | undefined,
  token: string | undefined,
  scope: { orgId: string; formId: string; now?: Date },
): boolean {
  if (!secret) return true;
  if (!token) return false;
  // An unverifiable stored secret has no fingerprint: `formAccessFingerprint` below would happily hash garbage and a
  // token minted over that garbage would match. Refuse before either.
  if (!isFormPasswordSecret(secret)) return false;
  return verifyFormAccessToken(token, { ...scope, fingerprint: formAccessFingerprint(secret) });
}

/** The claims a live token carries, or null when it does not open this form (same checks as the boolean above). */
export function formAccessClaims(
  secret: FormPasswordSecret | undefined,
  token: string,
  scope: { orgId: string; formId: string; now?: Date },
): { exp: number } | null {
  if (!secret || !isFormPasswordSecret(secret)) return null;
  return readFormAccessClaims(token, { ...scope, fingerprint: formAccessFingerprint(secret) });
}

/**
 * The `Set-Cookie` value for a successful unlock.
 *
 * `HttpOnly` (script cannot read it — the page needs the token the response body carries, not this cookie),
 * `SameSite=Lax` (a cross-site POST must not carry it), `Path=/` (the capability path is not under the form's slug),
 * and `Secure` whenever the page is served over https, so the token never travels in clear text on a real origin while
 * a plain-http dev origin still works.
 *
 * The name is per slug, and **the slug is sanitised into it**: a cookie name is a header fragment, and interpolating a
 * path parameter into a header is header injection. The value is also quoted-free by construction (base64url + a dot),
 * and the token's own claim is scoped to the org and form — a cookie name is not an authorization.
 */
export function formAccessCookie(input: {
  slug: string;
  token: string;
  maxAgeSeconds?: number;
  secure?: boolean;
}): string {
  const maxAge = Math.max(0, Math.floor(input.maxAgeSeconds ?? FORM_ACCESS_TTL_SECONDS));
  const attributes = [
    `${formAccessCookieName(input.slug)}=${input.token}`,
    "Path=/",
    `Max-Age=${maxAge}`,
    "HttpOnly",
    "SameSite=Lax",
  ];
  if (input.secure ?? process.env.NODE_ENV === "production") attributes.push("Secure");
  return attributes.join("; ");
}

/** Read one cookie out of a `Cookie` header without a cookie-parser dependency (one header, one split). */
export function readCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    if (part.slice(0, index).trim() !== name) continue;
    const value = part.slice(index + 1).trim();
    return value.length > 0 ? value : undefined;
  }
  return undefined;
}
