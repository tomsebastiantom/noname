import type { AssetReadGrant } from "../../../kernel/documents/ports";
import { DomainError } from "../../../kernel/errors/domain-error";

/**
 * The authorisation half of `EXT-02`.
 *
 * A private asset URL is a capability: whoever holds it reads the bytes for its TTL. So minting one is an
 * *authorised* act, and the grant is the thing that says the act happened. It cannot be forged by object
 * literal: only `grantAssetRead` registers a grant, and the registry is a `WeakSet` the minting path checks.
 * A route obtains a grant only after its permission check (`denyUnless`) has passed; a caller that reaches
 * the signing port without one gets a 403 domain error instead of a URL.
 */
const grantedReads = new WeakSet<AssetReadGrant>();

export interface GrantAssetReadInput {
  orgId: string;
  /** Who is reading — the authenticated actor id, for the audit trail of the mint. */
  actorId: string;
}

/** Called by an HTTP route *after* its permission check. Never call this to satisfy a type error. */
export function grantAssetRead(input: GrantAssetReadInput): AssetReadGrant {
  const orgId = input.orgId?.trim();
  const actorId = input.actorId?.trim();
  if (!orgId || !actorId) {
    throw new DomainError(
      "asset read grant requires an organisation and an actor",
      "FORBIDDEN",
      403,
      {
        reason: "missing-grant-subject",
      },
    );
  }
  const grant: AssetReadGrant = Object.freeze({
    orgId,
    actorId,
    source: "asset.read" as const,
  });
  grantedReads.add(grant);
  return grant;
}

export function isAssetReadGrant(value: unknown): value is AssetReadGrant {
  return typeof value === "object" && value !== null && grantedReads.has(value as AssetReadGrant);
}

/**
 * The minting path's gate. A signed URL without a registered grant is a bug in the caller, never a
 * degraded-but-working state: it throws a domain error rather than signing.
 */
export function requireAssetReadGrant(value: unknown): AssetReadGrant {
  if (!isAssetReadGrant(value)) {
    throw new DomainError(
      "refusing to mint an asset URL without an authorisation grant",
      "FORBIDDEN",
      403,
      { reason: "ungranted-asset-url-mint" },
    );
  }
  return value;
}
