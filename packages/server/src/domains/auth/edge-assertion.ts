import {
  EDGE_ASSERTION_HEADER,
  type EdgeAssertionClaims,
  importEdgePublicKey,
  verifyEdgeAssertion,
} from "@noname/auth";
import type { Context } from "hono";

/**
 * Origin side of the edge identity assertion (docs/2026-11-21/RFC-EDGE-IDENTITY-ASSERTION.md, stage 2).
 *
 * The origin holds only public keys, so a compromised API server can consume identities but cannot mint one.
 * Verification is stateless: keys are imported once and cached, no network call and no database read per
 * request — the check is a signature verification.
 *
 * Configuration is a **key set**, not one key, so rotation is additive: publish the new `kid` alongside the old
 * one, deploy, then drop the old entry. A single key would make rotation a flag day.
 */

export const ASSERTED_IDENTITY_KEY = "assertedIdentity" as const;

export type EdgeAssertionConfig = {
  /** kid → SPKI DER base64. More than one entry is a rotation in progress. */
  keys: ReadonlyMap<string, string>;
  issuer: string;
  audience: string;
};

const importedKeys = new Map<string, CryptoKey>();

export function edgeAssertionConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): EdgeAssertionConfig | null {
  const keysJson = env.EDGE_ASSERTION_PUBLIC_KEYS?.trim();
  const issuer = env.EDGE_ASSERTION_ISSUER?.trim();
  const audience = env.EDGE_ASSERTION_AUDIENCE?.trim();
  if (!keysJson || !issuer || !audience) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(keysJson);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;

  const keys = new Map<string, string>();
  for (const [kid, spki] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof spki === "string" && spki.trim()) keys.set(kid, spki.trim());
  }
  if (keys.size === 0) return null;

  return { keys, issuer, audience };
}

function keyIdFromToken(token: string): string | null {
  const [headerPart] = token.split(".");
  if (!headerPart) return null;
  try {
    const padded = headerPart.replace(/-/g, "+").replace(/_/g, "/");
    const json = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));
    const header = JSON.parse(json) as { kid?: unknown };
    return typeof header.kid === "string" ? header.kid : null;
  } catch {
    return null;
  }
}

async function publicKeyFor(kid: string, spkiBase64: string): Promise<CryptoKey> {
  const cached = importedKeys.get(kid);
  if (cached) return cached;
  const key = await importEdgePublicKey(spkiBase64);
  importedKeys.set(kid, key);
  return key;
}

export type AssertionCheck =
  | { ok: true; claims: EdgeAssertionClaims }
  | { ok: false; reason: string };

/**
 * Verifies a presented assertion against the configured key set.
 *
 * Unknown `kid` is a rejection, not a fallback: accepting a key we do not know would defeat the point.
 */
export async function verifyAssertionHeader(
  token: string,
  config: EdgeAssertionConfig,
  options: { now?: number } = {},
): Promise<AssertionCheck> {
  const kid = keyIdFromToken(token);
  if (!kid) return { ok: false, reason: "bad_header" };

  const spki = config.keys.get(kid);
  if (!spki) return { ok: false, reason: "unknown_key_id" };

  const key = await publicKeyFor(kid, spki);
  const result = await verifyEdgeAssertion(token, key, {
    issuer: config.issuer,
    audience: config.audience,
    keyId: kid,
    ...(options.now !== undefined ? { now: options.now } : {}),
  });

  return result.ok ? { ok: true, claims: result.claims } : { ok: false, reason: result.reason };
}

/** The asserted identity attached to this request, if the edge provided a valid one. */
export function getAssertedIdentity(c: Context): EdgeAssertionClaims | null {
  return (c.get(ASSERTED_IDENTITY_KEY) as EdgeAssertionClaims | undefined) ?? null;
}

/** Test seam: imported keys are cached for the process. */
export function resetAssertionKeyCache(): void {
  importedKeys.clear();
}

export { EDGE_ASSERTION_HEADER };
