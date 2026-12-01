import {
  canonicalizeJson,
  digestOf as digestWithDomain,
  sha256Hex,
} from "../../platform/utils/canonical-json";

/**
 * Release-specific digest surface.
 *
 * The byte-level canonicalisation lives in `shared/canonical-json.ts` because the audit chain uses the same
 * bytes. This module keeps the release domain's vocabulary — its domain separator and its default — so call
 * sites do not each have to remember the string.
 */
export { canonicalizeJson, sha256Hex };

/** Domain separator for build statements (the approval domain lives in `statement.ts`). */
export const RELEASE_MANIFEST_DOMAIN = "noname/release-manifest/v1\n";

/** Digest of a canonical structure, defaulting to the release manifest domain. */
export function digestOf(value: unknown, domain: string = RELEASE_MANIFEST_DOMAIN): string {
  return digestWithDomain(value, domain);
}
