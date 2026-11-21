/**
 * Key identifiers and lifecycle metadata — the conventions shared by both key families.
 *
 * One `kid` shape (`ed25519:<date>-<random>`) means the verifier, the JWKS, the Vault record and an operator's
 * notes all agree without a lookup table. The date is the generation day, which makes a rotation self-describing
 * in logs and in an audit export.
 *
 * This module deliberately does not manage keys: no storage, no rotation side effects, no policy. It is the
 * vocabulary, so that "validFrom" means the same thing everywhere.
 */

export const KEY_ID_PREFIX = "ed25519";

/** `ed25519:2026-11-21-ab12cd34` — generation day plus a short random suffix. */
export function createKeyId(now: Date = new Date()): string {
  const day = now.toISOString().slice(0, 10);
  const suffix = crypto.randomUUID().replace(/-/g, "").slice(0, 8);
  return `${KEY_ID_PREFIX}:${day}-${suffix}`;
}

export function isValidKeyId(value: string): boolean {
  return /^ed25519:\d{4}-\d{2}-\d{2}-[0-9a-f]{8}$/.test(value);
}

/** The two key families. A third value is a decision, not a default. */
export type KeyPurpose = "edge-identity" | "release-attestation";

export type KeyRecord = {
  kid: string;
  purpose: KeyPurpose;
  algorithm: "Ed25519";
  /** Public key, SPKI base64. There is no private material in a record, by design. */
  publicKeySpki: string;
  /** ISO-8601 instant from which the key may be used. */
  validFrom: string;
  /**
   * ISO-8601 instant after which the key must not be used for signing. Verification of historical signatures may
   * continue — that is the difference between "stop signing" and "revoke".
   */
  retireAt?: string;
};

/**
 * Whether a key may sign now. Retired keys and not-yet-valid keys are both "no", and both are distinguishable
 * from a revoked key (which is simply absent from the set).
 */
export function isKeyActive(
  key: Pick<KeyRecord, "validFrom" | "retireAt">,
  at: Date = new Date(),
): boolean {
  const now = at.getTime();
  if (Number.isNaN(Date.parse(key.validFrom)) || Date.parse(key.validFrom) > now) return false;
  if (key.retireAt && Date.parse(key.retireAt) <= now) return false;
  return true;
}

/**
 * Overlap window convention: a rotated key is published at least one full cache/staleness cycle before the old one
 * is retired, so no verifier can be holding a set that lacks the new key. Expressed as a duration because that is
 * what rotation runbooks schedule against.
 */
export const ROTATION_OVERLAP_MS = 24 * 60 * 60 * 1000;
