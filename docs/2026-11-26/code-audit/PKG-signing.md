> **CLOSED AUDIT — deprecated 2026-12-04.** This document belongs to the code-quality audit programme, now closed.
> Do not pick work from it, do not reopen findings, and do not treat its status as current.
> Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.

---

# `@noname/signing` — audit

> **Scope:** 5 files, 321 non-blank lines (4 source / 213; 1 test / 108) under `packages/signing/src`.
> **Date:** 2026-11-26. **Status:** analysis only; no code changed.
> Read with: [rubric](01-SEVERITY-RUBRIC-AND-TAXONOMY.md) · [root causes](02-SYSTEMIC-ROOT-CAUSES.md)

## 1. Contract — what this package is for

`@noname/signing` is the **runtime-neutral crypto primitive layer for both key families**: Ed25519 sign/verify and
key import/export ([`ed25519.ts:1-14`](../../../packages/signing/src/ed25519.ts:1)), base64/base64url codecs
([`base64.ts:1-6`](../../../packages/signing/src/base64.ts:1)), and the `kid`/lifecycle vocabulary
([`keys.ts:1-10`](../../../packages/signing/src/keys.ts:1)). Its stated reason to exist: *"One implementation for
both key families — edge identity assertions and release attestations — because two independent Ed25519 paths are
two places to get byte handling, key formats or algorithms wrong"* ([`ed25519.ts:5-8`](../../../packages/signing/src/ed25519.ts:5)).

- **Public surface** ([`index.ts:1-27`](../../../packages/signing/src/index.ts:1)): `fromBase64` / `fromBase64Url`
  / `toBase64Url` / `textToBase64Url` / `base64UrlToText` / `toArrayBuffer`; `ED25519`, `generateKeyPair`,
  `importPrivateKeyPkcs8`, `importPublicKeySpki`, `importPublicKeyJwk`, `signBytes`, `verifyBytes`,
  `exportPublicJwk`; `createKeyId`, `isKeyActive`, `isValidKeyId`, `KEY_ID_PREFIX`, `KeyPurpose`, `KeyRecord`,
  `ROTATION_OVERLAP_MS`.
- **Consumers:** exactly two — [`auth/edge-assertion.ts:1-11`](../../../packages/auth/src/edge-assertion.ts:1)
  (JWS for the edge identity assertion) and
  [`server/domains/attestation/signing.ts:1-10`](../../../packages/server/src/domains/attestation/signing.ts:1)
  (DSSE for release attestations), plus the client bundler alias in `rspack.config.mjs`.
- **Zero dependencies, zero `node:` imports** ([`package.json:14-18`](../../../packages/signing/package.json:14)):
  it runs in Node, Workers and the browser.
- **Must never do:** manage keys (storage, rotation side effects, policy — stated at
  [`keys.ts:8-9`](../../../packages/signing/src/keys.ts:8)), or decide *what* to sign.

**What does it sign?** It signs **arbitrary bytes**; the caller supplies them. Edge assertions pass the JWS
signing input `header.payload` ([`edge-assertion.ts:91-98`](../../../packages/auth/src/edge-assertion.ts:91));
release attestations pass the DSSE pre-authentication encoding
([`signing.ts:66-74`](../../../packages/server/src/domains/attestation/signing.ts:66)). The package does not
serialize a payload, which is the subject of `SIG-01`.

## 2. Findings

| ID | Sev | Class | Smell | Evidence | Root cause |
|---|---|---|---|---|---|
| `SIG-01` | S2 | AX | Leaky abstraction: the package owns the signature, not the bytes | [`index.ts:1-27`](../../../packages/signing/src/index.ts:1) | LRC-G1 |
| `SIG-02` | S3 | SEC | One lenient codec serves both key paste and signature verification | [`base64.ts:21-34`](../../../packages/signing/src/base64.ts:21) | LRC-G2 |
| `SIG-03` | S3 | SM | Speculative generality: 4 of 5 key-lifecycle exports have no consumer | [`keys.ts:12-62`](../../../packages/signing/src/keys.ts:12) | LRC-G3 |
| `SIG-04` | S4 | DDD | Ubiquitous-language drift: three spellings of the algorithm name | `"ed25519"` vs `"Ed25519"` | LRC-G4 |

## 3. Findings in detail

### `SIG-01` — The package owns the signature but not the bytes, and the only canonicalizer in the repo is Node-only
- **Symptom:** two signers and a future verifier must agree on exact bytes, but the byte-serialization contract
  lives outside this package — in a module that cannot run in the runtime the package targets. The package's
  header claims one implementation for both families; that is true for Ed25519, false for the payload format.
- **Evidence:** [`index.ts:1-27`](../../../packages/signing/src/index.ts:1) exports no canonicalizer and no digest.
  The only canonical JSON implementation is
  [`packages/server/src/platform/canonical-json.ts:1`](../../../packages/server/src/platform/canonical-json.ts:1) —
  `import { createHash } from "node:crypto"` — a Node-only import, used by
  [`attestation/canonical.ts:1-6`](../../../packages/server/src/domains/attestation/canonical.ts:1) and
  [`evidence/chain.ts:1`](../../../packages/server/src/domains/evidence/chain.ts:1). The DSSE PAE *format* — the
  other half of "what bytes are signed" — also lives outside the package, in the server domain:
  [`signing.ts:66-74`](../../../packages/server/src/domains/attestation/signing.ts:66). The release signer's own
  comment plans a consumer that would expose the gap: *"shared with tests now and with `@noname/verify` later"*
  ([`signing.ts:102`](../../../packages/server/src/domains/attestation/signing.ts:102)).
- **Is there a two-sided divergence today? No — and that is the point of the comparison.** The brief's hypothesis
  was that `signing.ts` canonicalizes differently from `shared/canonical-json.ts`. It does not canonicalize at
  all: `signPayload` signs `dssePae(DSSE_PAYLOAD_TYPE, payload)` over caller-supplied bytes
  ([`signing.ts:88-100`](../../../packages/server/src/domains/attestation/signing.ts:88)), and the edge assertion
  signs the transmitted base64url parts, which the verifier consumes verbatim
  ([`edge-assertion.ts:134-139`](../../../packages/auth/src/edge-assertion.ts:134)) — JWS needs no
  canonicalization because the signed bytes *are* the wire bytes. There is therefore **one** canonicalizer, not
  two, and no divergence to file as S1. Its conformance on the five axes the brief asks about:

  | Axis | Implementation ([`canonical-json.ts:17-68`](../../../packages/server/src/platform/canonical-json.ts:17)) | RFC 8785 (JCS) |
  |---|---|---|
  | Sorting | `Object.keys(record).sort()` — JS default is UTF-16 code units | Matches (JCS sorts by UTF-16 code units) |
  | Unicode normalization | none applied; non-ASCII emitted literally | Correct (JCS forbids normalization); test at `canonical.test.ts:21-23` |
  | Numbers | `JSON.stringify(value)` after rejecting non-finite | Matches ES `Number::toString`, incl. `-0` → `"0"`, `1e21` → `"1e+21"`; tested `canonical.test.ts:29-35` |
  | `null` / `undefined` | `null` → `"null"`; `undefined` throws | Correct (JCS has no `undefined`); tested `canonical.test.ts:48-53` |
  | Key escaping | `JSON.stringify(key)` (same escaping as values) | Matches for control chars and lone surrogates (ES2019 well-formed `JSON.stringify`) |

  The one implementation is JCS-conformant **for its restricted domain** (plain objects/arrays only, no `Date`,
  `Map`, `NaN`). That is a strength worth keeping (see §4).
- **Root cause:** **LRC-G1** — the package's boundary was drawn at "crypto operation" rather than "signature
  semantics", so the format layer (JCS, DSSE PAE) grew in the consumers, and the only copy of the format is
  Node-bound.
- **Impact now:** nothing is broken; the risk is structural and one consumer away. A `@noname/verify` (or a
  customer-facing verifier, or the edge verifying attestations) cannot import the canonicalizer without either a
  Node runtime or a re-implementation — which is exactly the two-implementations failure the package exists to
  prevent.
- **Impact at 10×:** attestations are verified outside the API (a customer, the platform operator console, a
  worker), and the JCS implementation is copied with a subtle difference; a signature then verifies on one side
  only.
- **Fix:** move `canonicalizeJson`/`sha256Hex`/`digestOf` into `@noname/signing` before a second verifier exists.
  It is a mechanical move: replace `createHash("sha256")` with `crypto.subtle.digest("SHA-256", …)` (already the
  package's only crypto dependency) and keep `server/src/shared/canonical-json.ts` as a re-export, exactly as
  `attestation/canonical.ts` already does. Publish the DSSE PAE helper there too. Add the RFC 8785 test vectors.
  Invariant: *the package that signs owns every byte it signs.*
- **OSS precedent:** DSSE specifies the pre-authentication encoding and in-toto specifies the statement
  serialization — the signature framework owns the bytes; callers never hand it a JSON blob. That is the
  structural property to reproduce.
- **Effort / risk:** M / med (moves code used by the audit chain); **Depends on:** nothing.
- **Do not:** add a second canonicalizer in `@noname/signing` while leaving the server copy — that creates the
  divergence instead of preventing it.

### `SIG-02` — The same lenient codec decodes operator key material and machine signatures
- **Symptom:** signature fields are not canonical: several distinct strings decode to the same signature bytes, so
  a stored signature string cannot be compared byte-wise, and any dedupe or replay check keyed on its encoding is
  bypassed.
- **Evidence:** [`base64.ts:21-31`](../../../packages/signing/src/base64.ts:21) accepts base64url **and** standard
  base64, with or without padding (strips padding, converts `-_` to `+/`), normalized under
  [`base64.ts:33-34`](../../../packages/signing/src/base64.ts:33) as `fromBase64Url = fromBase64`. The test makes
  the leniency explicit: `fromBase64("+/8=")`, `fromBase64("-_8")` and `fromBase64("+/8")` all yield
  `[0xfb, 0xff]` ([`signing.test.ts:20-25`](../../../packages/signing/src/signing.test.ts:20)). The same function
  decodes the signature during verification:
  [`signing.ts:113`](../../../packages/server/src/domains/attestation/signing.ts:113) (`fromBase64(input.signature)`)
  and [`edge-assertion.ts:137`](../../../packages/auth/src/edge-assertion.ts:137) (`fromBase64(signaturePart)`).
- **Root cause:** **LRC-G2** — one helper serves two inputs with opposite requirements: operator-pasted key
  material (leniency is a feature, documented at [`base64.ts:15-20`](../../../packages/signing/src/base64.ts:15))
  and a machine signature field (uniqueness is the requirement).
- **Impact now:** cryptographic verification stays correct; the damage is representational — a signature can be
  re-encoded and the record still verifies, so a byte comparison of the recorded string is unsafe and any
  "same signature" check is wrong.
- **Impact at 10×:** as soon as attestations are stored/compared by more than one service, two encodings of one
  signature become two distinct records or a bypassed replay check.
- **Fix:** split `fromBase64Lenient` (keys, operator input) from `fromBase64UrlStrict` (signatures: reject `+`,
  `/` and `=`, and assert `toBase64Url(decoded) === input`); use the strict form in both verify paths. Invariant:
  *a signature field has exactly one accepted encoding.*
- **OSS precedent:** JWS (RFC 7515 §2) defines base64url without padding so the signature field is canonical;
  accepting alternatives is a deliberate deviation that shifts the burden to every consumer.
- **Effort / risk:** S / low; **Depends on:** nothing.
- **Do not:** make the decoder strict everywhere — the lenient path exists for a real operator problem.

### `SIG-03` — Four of the five key-lifecycle exports have no consumer, so nothing enforces the lifecycle they describe
- **Symptom:** the package models `validFrom` / `retireAt` / rotation overlap and `kid` validity, but no code
  consults any of it. A key past `retireAt` still verifies, and a hand-made `kid` is accepted anywhere a string is.
- **Evidence:** consumers of `keys.ts` exports outside the package: `createKeyId` → **1**
  ([`signing.ts:80`](../../../packages/server/src/domains/attestation/signing.ts:80)); `isKeyActive`,
  `isValidKeyId`, `KeyRecord`, `ROTATION_OVERLAP_MS` → **0**
  (`git grep -l <name> -- packages` excluding `packages/signing/` → only the package's own test). The module's
  own justification is *"the vocabulary, so that `validFrom` means the same thing everywhere"*
  ([`keys.ts:8-10`](../../../packages/signing/src/keys.ts:8)) and *"Whether a key may sign now"*
  ([`keys.ts:43-46`](../../../packages/signing/src/keys.ts:43)) — while the only production key loader fills
  `validFrom` from Vault and never checks it:
  [`signing.ts:175-181`](../../../packages/server/src/domains/attestation/signing.ts:175) falls back to
  `new Date(0).toISOString()` and `signPayload` signs regardless.
- **Root cause:** **LRC-G3** — a vocabulary module was written ahead of its enforcement point; there is no key
  store that owns `KeyRecord`s, so the predicates have nothing to be applied to.
- **Impact now:** rotation is a Vault operation with no verification-side effect; `isValidKeyId` cannot reject a
  malformed `kid` because nothing calls it (the origin instead filters JWKS entries by `kty`/`crv`,
  [`server/src/domains/auth/edge-assertion.ts:139-143`](../../../packages/server/src/domains/auth/edge-assertion.ts:139)).
- **Impact at 10×:** the first real key-rotation incident discovers that "retired" is a comment, not a control —
  the failure mode `KEY-MANAGEMENT.md` exists to prevent.
- **Fix:** decide the owner: either delete the lifecycle half until a key store exists, or make it the
  enforcement point — a `KeyRecord` set consulted by the verifier (reject `retireAt`-expired keys for *new*
  signatures while still verifying historical ones, which is the distinction the file documents). Invariant:
  *a lifecycle field is either enforced or absent.*
- **OSS precedent:** key-management guidance (NIST SP 800-57 cryptoperiods) exists because a key's validity
  window is a control that must be checked at use, not documented; the pattern transfers as "the verifier reads
  the key record", not as a data model.
- **Effort / risk:** S / med; **Depends on:** `SIG-01` if the record moves.
- **Do not:** keep the exports "for the future" — `SIG-03` is the same failure as `SHD-03` in a security module.

### `SIG-04` — Three spellings of one algorithm name across the packages that must compare them
- **Symptom:** the same algorithm is `"Ed25519"`, `"ed25519"` and the `kid` prefix `"ed25519:"`. Any comparison
  between an attestation record and a JWK fails, and the type system cannot see it because the literals live in
  different packages.
- **Evidence:** [`ed25519.ts:14`](../../../packages/signing/src/ed25519.ts:14) `export const ED25519 = "Ed25519"`;
  [`keys.ts:12`](../../../packages/signing/src/keys.ts:12) `KEY_ID_PREFIX = "ed25519"`;
  [`keys.ts:31`](../../../packages/signing/src/keys.ts:31) `algorithm: "Ed25519"`;
  [`signing.ts:30`](../../../packages/server/src/domains/attestation/signing.ts:30)
  `SIGNING_ALGORITHM = "ed25519"` — and `AttestationSignature.publicKey` records the SPKI while the JWK path
  advertises `alg: "Ed25519"` ([`ed25519.ts:92`](../../../packages/signing/src/ed25519.ts:92)).
- **Root cause:** **LRC-G4** — each key family coined its own constant; there is no exported algorithm identifier
  that a record, a JWK and a `kid` all derive from.
- **Impact now:** cosmetic until code compares them; `AttestationSignature`/`OrgSigningKey` already persist
  `"ed25519"` ([`signing.ts:32-40`](../../../packages/server/src/domains/attestation/signing.ts:32)), so the first
  verifier that checks `record.algorithm === jwk.alg` rejects every valid attestation.
- **Impact at 10×:** the drift hardens into stored data, and fixing it needs a migration.
- **Fix:** one exported identifier (`ED25519 = "Ed25519"` already exists) plus
  `type Algorithm = typeof ED25519`, with `KeyRecord.algorithm` and the attestation record typed from it; keep
  `KEY_ID_PREFIX` derived (`ED25519.toLowerCase()`) so the `kid` shape follows. Invariant: *the algorithm name has
  one definition and one case.*
- **OSS precedent:** JOSE's `alg` registry values are case-sensitive identifiers, and `jose` exposes a single
  `alg` string per algorithm precisely so records and JWKs cannot disagree.
- **Effort / risk:** S / low; **Depends on:** `SIG-01` (same files move).
- **Do not:** normalize with `.toLowerCase()` at comparison sites — that hides the drift and keeps three sources.

## 4. What is already right (protect it)

- **No manual signature comparison, so no timing-safety problem exists.** Verification is
  `crypto.subtle.verify` ([`ed25519.ts:46-62`](../../../packages/signing/src/ed25519.ts:46)); the package never
  compares bytes or secrets itself. This is the correct answer to "timing-safe compare" — there is nothing to
  compare in JS.
- **Algorithm confusion is structurally prevented.** `signBytes`/`verifyBytes` hardcode `{ name: ED25519 }` and
  take a `CryptoKey`, so no caller can select an algorithm from attacker input
  ([`ed25519.ts:41-62`](../../../packages/signing/src/ed25519.ts:41)). At the token layers, the JWT verifier uses
  an explicit RS/ES allowlist and rejects `none` ([`verify.ts:136-141`](../../../packages/auth/src/jwt/verify.ts:136));
  the edge assertion requires `header.alg === "Ed25519"` before verifying
  ([`edge-assertion.ts:130`](../../../packages/auth/src/edge-assertion.ts:130)).
- **Key handling is separated by purpose and never exported private.** `generateKeyPair` returns PKCS#8 + SPKI —
  the encodings Workers accept ([`ed25519.ts:64-81`](../../../packages/signing/src/ed25519.ts:64)); the private
  key is non-extractable on import ([`ed25519.ts:16-24`](../../../packages/signing/src/ed25519.ts:16));
  `exportPublicJwk` omits `d`, asserted by the test
  ([`signing.test.ts:60-61`](../../../packages/signing/src/signing.test.ts:60)).
- **Key-id handling at the one production verifier is correct:** the origin reads `kid` from the header, looks it
  up in a JWKS whose entries are filtered to `kty === "OKP" && crv === "Ed25519"`, and passes `keyId: kid` into
  verification ([`server edge-assertion.ts:204-218`](../../../packages/server/src/domains/auth/edge-assertion.ts:204),
  filter at [`edge-assertion.ts:130`](../../../packages/server/src/domains/auth/edge-assertion.ts:130)).
  Note the auth-side option is optional-by-type (`if (options.keyId && …)`), so the guarantee comes from the
  caller, not the API — see §6.
- **`verifyBytes` returns `false` instead of throwing on malformed input**
  ([`ed25519.ts:46-62`](../../../packages/signing/src/ed25519.ts:46)), tested
  ([`signing.test.ts:79-86`](../../../packages/signing/src/signing.test.ts:79)) — the opposite of the auth-layer
  defect recorded as `AUTH-04`.
- **The test suite covers the properties that matter:** tampered payload, foreign key, JWK round-trip, unicode
  through base64, malformed `kid`, and the retirement boundary
  ([`signing.test.ts:37-131`](../../../packages/signing/src/signing.test.ts:37)).

## 5. Enforcement (make it stay fixed)

1. **JCS conformance vectors.** Once `canonicalizeJson` moves here, add the RFC 8785 Appendix B vectors (number
   formatting, key ordering, escaping) as a test in `packages/signing/src/canonical.test.ts`; a vector mismatch is
   the only thing that catches a cross-language verifier drift (`SIG-01`).
2. **Producer/verifier byte equality.** A test that signs a statement with `signPayload`, then verifies it with
   bytes produced *only* by the exported canonicalizer + PAE — no server-local helper — so a divergence between
   signer and verifier fails (`SIG-01`).
3. **Strict signature codec.** `packages/signing/src/base64.test.ts`: `fromBase64UrlStrict(toBase64Url(bytes))`
   round-trips exactly, and rejects `"+/8="`, `"-_8"` and `"+/8"` for the signature path (`SIG-02`).
4. **Dead-export check for a security module.** `knip` (or a 20-line consumer script) failing on 0-consumer
   exports, with `packages/signing` in scope; `isKeyActive`/`isValidKeyId`/`KeyRecord`/`ROTATION_OVERLAP_MS` fail
   it today (`SIG-03`). A security module must not carry speculative API.
5. **One algorithm identifier.** A test asserting `KeyRecord.algorithm` and the attestation record's `algorithm`
   are assignable from `typeof ED25519`, plus a lint rule banning the literal `"ed25519"` outside `keys.ts`
   (`SIG-04`).

## 6. Not verified

- **`@noname/verify` does not exist yet.** `SIG-01` argues from the planned consumer
  ([`signing.ts:102`](../../../packages/server/src/domains/attestation/signing.ts:102)) and from the Node-only
  import in the canonicalizer; no cross-runtime verifier was exercised. One-step check: try to import
  `server/src/shared/canonical-json.ts` from `packages/workers` — it will fail on `node:crypto`.
- **Whether any external verifier re-implements JCS.** No consumer outside this repo was inspected, so the
  "two implementations" risk is prospective, not demonstrated.
- **Whether `retireAt` is enforced anywhere outside this repo** (Vault policy, operator runbook) — not inspected;
  the code shows no enforcement, which is what `SIG-03` claims.
- **The `keyId` option in `verifyEdgeAssertion` is optional by type** (`options.keyId && …`,
  [`edge-assertion.ts:131`](../../../packages/auth/src/edge-assertion.ts:131)): the one production caller passes
  it, so the check is active today, but a second caller could omit it and accept any `kid`. Recorded here because
  it is a verification-safety property; the finding itself belongs to `@noname/auth` (see `AUTH-04`/`AUTH-06`
  scope) and is not filed twice.
- **Performance of the JS base64 loops** (`toBase64Url`/`fromBase64` build strings char by char) at attestation
  volume was not measured; attestations are per-release, not per-request, so this is informational only.
