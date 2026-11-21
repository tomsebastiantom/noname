# Key Management — one key, one purpose

**Status:** decided; both key families implemented
**Date:** 2026-11-21
**Context:** the platform now signs two different things — [edge identity assertions](RFC-EDGE-IDENTITY-ASSERTION.md)
and [release attestations](../2026-11-20/INTEGRITY-RECORD-DESIGN.md). Both use Ed25519. The obvious question is
whether they should share a key. They must not, and this records why so it is not re-argued.

---

## 1. Decision

1. **Keys are separated by purpose and trust boundary.** Never one key for both families.
2. **The cryptographic primitive is shared.** One Ed25519 implementation in `@noname/signing`, used by both.
3. **Envelopes stay distinct** because they are standards, not duplication: DSSE/in-toto for attestations, JWS-shape
   for assertions.
4. **Every key has a row in §3.** A new key without a row is an unfinished change.

## 2. Why not one key

OWASP's Key Management Cheat Sheet, following NIST SP 800-57:

> "a single key should be used for only one purpose (e.g., encryption, authentication, key wrapping, random number
> generation, or digital signatures)"

with three reasons that all apply here:

- **Different processes may weaken each other.** Two envelopes, two validity models, one secret.
- **Compromise blast radius doubles.** A leaked edge key would forge identities *and* release records.
- **Cryptoperiods conflict.** OWASP notes the key's required lifetime differs per use; ours differ by orders of
  magnitude — a 60-second assertion versus evidence that must verify for years.

The last point is decisive: any shared key forces a single rotation cadence, so either old attestations stop
verifying or the auth key is never rotated.

## 3. The inventory

| | Edge identity assertion | Release attestation |
|---|---|---|
| **Purpose** | Authenticate a request: who is this caller? | Prove provenance: what shipped, who approved it |
| **Key id** | `ed25519:<date>-<rand>` | `ed25519:<date>-<rand>` |
| **Algorithm** | Ed25519 | Ed25519 |
| **Scope** | One key per edge deployment | One key **per org** |
| **Custody** | Workers secret (`wrangler secret put`) | Vault: `orgs/<org>/attestation/signing` |
| **Signer** | The edge worker, per request | The API, when a release becomes `ready` / is approved |
| **Verifier** | Our API, online, via JWKS | A third party, offline, from the export bundle |
| **Public key publication** | `/.well-known/jwks.json` | Embedded `keySet` line in the bundle + public key stored on the record |
| **Validity** | 60 seconds, per request | The signature verifies indefinitely |
| **Signing cryptoperiod** | Rotate on a schedule (target ≤90 days) | For the org's lifetime; rotate on suspicion or offboarding |
| **Rotation overlap** | ≥ 24 h (new `kid` published before the old is retired) | Additive: old bundles keep their embedded keys |
| **Revocation** | Remove from JWKS — effective within the cache TTL | Delete the Vault entry at offboarding; existing bundles stay verifiable |
| **Compromise means** | Impersonation for ≤60 s, bounded by audience | Forged evidence for one tenant |
| **Falsifier** | Verifying an assertion with the attestation key, or vice versa | Same |

**When you add a key, add a row.** A key without a row has no stated purpose, which is how keys get reused.

## 4. Conventions (shared vocabulary)

- **`kid` format** — `ed25519:<YYYY-MM-DD>-<8 hex>`, produced by `createKeyId()`. The date is the generation day,
  which makes a rotation self-describing in logs and audit exports.
- **`validFrom` / `retireAt`** — ISO-8601 instants. `isKeyActive()` treats a malformed `validFrom` as *inactive*,
  never as valid.
- **"Stop signing" ≠ "revoke".** A retired key must not sign, but historical signatures must keep verifying.
  Deleting a key from the JWKS is revocation; setting `retireAt` is not.
- **Rotation overlap** — `ROTATION_OVERLAP_MS` (24 h) is a floor, chosen to exceed any verifier's cache plus
  staleness window, so no consumer can be holding a set that lacks the new key.

## 5. Envelopes — both, deliberately

| Family | Envelope | Why |
|---|---|---|
| Attestation | DSSE + in-toto Statement, canonical JSON | SLSA tooling and any security reviewer can read it; the payload is digested, so canonical bytes are mandatory |
| Assertion | Compact JWS (`base64url(header).base64url(payload).sig`) | Any runtime or language verifies it with a stock JWT library; the signature covers the transmitted bytes, so canonicalisation would be wrong here |

They differ because the requirements differ: an attestation is *re-read and re-digested* years later; an assertion
is *verified once, as sent*. Forcing one format on both would break one of them.

## 6. Shared code — `@noname/signing`

Owns: base64/base64url, Ed25519 import/sign/verify (PKCS#8, SPKI, JWK), key generation, `kid` creation, lifecycle
metadata types.

Does not own: envelopes, storage, policy, rotation execution, or Vault/Workers access. Those stay with the domain
that knows its own lifecycle.

The point of sharing is narrow and concrete: two independent Ed25519 paths are two places to get byte handling,
key formats or algorithms wrong. One path, two envelopes.

## 7. Consequences

- Two secrets to manage instead of one — each with a single, named failure mode.
- Two rotation runbooks, both documented at their point of use
  ([§7.2 of the assertion RFC](RFC-EDGE-IDENTITY-ASSERTION.md); Vault path in the integrity design's §0.1).
- A future third key family (for example, signed plugin bundles) adds a row and reuses the primitive — not a new
  crypto implementation and not a shared key.
