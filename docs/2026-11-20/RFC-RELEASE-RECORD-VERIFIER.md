# RFC — Release Record Verifier

**Status:** proposed — implementation deferred (P5 of [INTEGRITY-RECORD-DESIGN](INTEGRITY-RECORD-DESIGN.md))
**Date:** 2026-11-20
**Depends on:** P0–P4 (built), P6 signing (not started)
**Audience:** anyone who has to verify our record — a client's engineer, an auditor, or our own future self.

---

## 0. Why this is an RFC and not a script

The verifier is the only part of the integrity work that a third party runs **without us**. That makes it a
contract: if two implementations disagree about bytes, the record fails exactly when it is needed, and nobody is
in the room to debug it.

So the verifier has one job — *decide, offline, whether this bundle is internally consistent and whether its
signatures chain to a key the caller trusts* — and this document is the specification a second implementation can
be written from.

**The design goal, stated as a sentence we can put in front of a buyer:** a client's engineer can take one file,
run one command on a laptop with no network and no access to our systems, and get a pass or a named failure.

---

## 1. Scope

### In scope

- Verify one **release record bundle** (JSON Lines) produced by `GET /api/releases/:id/record`.
- Recompute every digest from the payload **bytes**, never from a re-serialised object.
- Check the internal chain: each attestation's `previous.digest` and each approval's `subject` digest.
- Verify DSSE signatures over the payload when present, against a caller-supplied trust anchor.
- Compare caller-supplied artifacts (files or digests) against the recorded subjects.
- Apply a verdict policy (a `block` verdict fails; `unverified` is a warning unless the caller demands a clean
  pass).
- Emit a machine-readable result and a stable exit code.

### Non-goals (say no explicitly)

- **Reproducible builds.** We attest what we released, not that it can be rebuilt from source.
- **Vulnerability scanning.** That is the eval gate's job; the record stores its verdict, it does not re-run it.
- **Proving the build ran on our infrastructure.** That needs a builder identity a third party trusts (SLSA
  level 3 territory); out of scope.
- **Proving content.** Content attestation is a separate design (see the market analysis §10).
- **Network access of any kind.** No OCSP, no CT log lookup, no phone-home. Offline or nothing.

---

## 2. Inputs

| Input | Required | Notes |
|---|---|---|
| bundle file (`.jsonl`) | yes | exactly the bytes from the export endpoint |
| trust anchor | for a *trusted* pass | a public key file or an allowlisted key id |
| artifacts | no | `--artifact client_bundle=./dist.tar.gz`, repeatable |
| expected head | no | `--expect-head <hex>`, for a value recorded earlier out-of-band |
| verdict policy | no | `--allow-unverified`, `--require-pass` |

---

## 3. Bundle format (normative)

The bundle is UTF-8, one JSON object per line, `\n` terminated, no trailing whitespace.

### 3.1 Envelope lines (one per attestation)

```jsonc
{
  "payloadType": "application/vnd.in-toto+json",
  "payload": "<base64 of the canonical payload bytes>",
  "signatures": [{ "keyid": "<hex or key reference>", "sig": "<base64>" }]   // [] before P6
}
```

Rules:

- `payload` is **base64 (RFC 4648, standard alphabet, padded)** of the canonical JSON bytes.
- `signatures` may be empty. An empty list is `UNSIGNED` — see §6. It is never a pass.
- An envelope carries no digest of its own. **The digest is derived from the payload**, by the reader. Any
  implementation that ships an `expectedDigest` field alongside the payload is non-conforming, because it invites
  verifying the field instead of the bytes.

### 3.2 Key set line (optional, self-asserted)

When any attestation is signed, one line follows the envelopes:

```jsonc
{ "keySet": [{ "keyId": "ed25519:…", "publicKey": "<base64 SPKI DER>" }],
  "note": "self-asserted public keys — a trusted pass requires an out-of-band anchor" }
```

It exists so a reader can check internal consistency without calling us. **It proves nothing about authorship**
(§4). A verifier MUST ignore it when `--trust-key` is supplied, and MUST NOT report a trusted pass on its basis.

### 3.3 Metadata line (last line)

```jsonc
{ "bundle": "noname.release-record/v1", "note": "metadata only — not covered by any digest", ... }
```

**The metadata line is untrusted.** It exists for humans and for disagreement detection. A verifier MUST derive
sequence, count and head from the envelopes, and MUST report (not fail on) a mismatch with this line.

### 3.3 Canonical bytes

Payloads are canonicalised with RFC 8785 (JCS) semantics, restricted to what our writer emits:

- plain objects and arrays only; no `Date`, `Map`, class instances;
- no `undefined`, functions, symbols or BigInt;
- numbers formatted by ECMAScript number-to-string (integers and simple decimals only in practice);
- object keys sorted by UTF-16 code units; strings escaped as JSON requires, non-ASCII preserved literally.

A verifier MUST canonicalise the parsed payload and compare the result **to the original bytes**. Equal → the
payload is canonical. Not equal → fail with `PAYLOAD_NOT_CANONICAL`, because a digest computed over non-canonical
bytes is not reproducible by the next implementation.

### 3.4 Digest and domain separation

```
digest = lowercase_hex( sha256( domain + canonical_bytes ) )

build     domain = "noname/release-manifest/v1\n"
approval  domain = "noname/release-approval/v1\n"
```

The kind is derived from `predicateType`:

| `predicateType` | kind | domain |
|---|---|---|
| `https://noname.dev/attestation/release-build/v1` | build | `noname/release-manifest/v1\n` |
| `https://noname.dev/attestation/release-approval/v1` | approval | `noname/release-approval/v1\n` |

Unknown `predicateType` → skip the envelope with a warning, do not fail: forward compatibility matters more than
completeness here, and an unknown type cannot be evaluated anyway.

---

## 4. Trust model — the part that is easy to get wrong

A bundle that carries its own public key proves **internal consistency**, not authorship. Anyone can generate a
self-consistent bundle and embed the key they signed it with.

So the verifier distinguishes three outcomes, and refuses to blur them:

| Outcome | Meaning |
|---|---|
| **PASS (trusted)** | signatures verified against a key the caller supplied out-of-band |
| **PASS (untrusted key)** | signatures verified against a key embedded in the bundle; consistent, authorship unproven |
| **UNSIGNED** | no signatures present; nothing about authorship can be concluded |

Exit codes keep this honest (§6). `--require-trusted` turns the middle row into a failure.

**Key pinning.** The anchor is a file containing one or more public keys with ids, or a single key id allowlist.
Rotation is expressed as multiple valid keys with `validFrom`; a verifier accepts a key that covers the
attestation's `approvedAt`/`createdAt`, and reports `SIGNED_WITH_EXPIRED_KEY` as a warning when it does not.

No revocation checking offline. Revocation is a distribution problem (the customer keeps a copy of the key at
handover), and pretending otherwise would be worse than stating it.

---

## 5. Verification algorithm (normative order)

Fail fast; stop at the first error class that makes later steps meaningless.

1. **Parse.** Every line is one JSON object; last line is metadata; the rest are envelopes. Empty bundle →
   `EMPTY_BUNDLE`.
2. **Decode.** Base64-decode each payload; invalid base64 → `PAYLOAD_NOT_BASE64`.
3. **Canonicalise.** Re-canonicalise and compare to bytes → `PAYLOAD_NOT_CANONICAL`.
4. **Identify.** Read `predicateType`; map to kind + domain; unknown → warn and skip.
5. **Digest.** Compute `digest` per §3.4.
6. **Sequence.** Within the bundle, `predicate.sequence` MUST strictly increase. (Per-release exports contain
   gaps by design; see §7.)
7. **Chain.**
   - every `predicate.previous.digest` MUST equal the digest of the preceding envelope **when that envelope is
     present in the bundle**;
   - for an approval, `subject[0].digest.sha256` MUST equal the digest of the build envelope;
   - a missing predecessor is `PARTIAL_CHAIN` (warning, not error), because a per-release export cannot contain
     it.
8. **Signatures.** For each envelope with `signatures`, verify the DSSE PAE pre-authentication encoding:

   ```
   PAE = "DSSEv1 " + len(payloadType) + " " + payloadType + " " + len(payload) + " " + payload
   ```

   where `len` is the byte length, decimal, ASCII. Verify over the **original payload bytes**. Ed25519.
   - no signatures anywhere → `UNSIGNED`
   - signature invalid → `SIGNATURE_INVALID`
   - valid but key not in anchor → `KEY_NOT_TRUSTED`
9. **Verdict policy.** Latest approval's `predicate.verdict.status`:
   - `block` → fail with `VERDICT_BLOCKED` (a bundle that records a blocked verdict must not pass);
   - `unverified` / `missing` → warning, or failure under `--require-pass`;
   - no approval envelope → `NO_APPROVAL` (warning; a build alone is a legitimate state).
10. **Artifacts.** For each `--artifact kind=path`, sha256 the file and compare to the build subject of that kind.
    `--artifact kind=sha256:<hex>` compares directly. Mismatch → `ARTIFACT_MISMATCH` naming the kind, the recorded
    digest and the observed one.
11. **Expected head.** If `--expect-head` was given, computed head must equal it → else `HEAD_MISMATCH`.
12. **Report.**

Steps 1–5 are pure function of the file. Nothing in the algorithm reads the clock, the network, or our servers.

---

## 6. Exit codes and output

| Code | Meaning |
|---|---|
| `0` | pass (trusted or, unless `--require-trusted`, untrusted-but-consistent) |
| `1` | integrity failure (any `FAIL`-class result above) |
| `2` | usage or I/O error (missing file, bad flag) |
| `3` | unsigned — integrity unestablished, not a failure of the file |
| `4` | signatures valid, key not trusted |

`3` and `4` are deliberately distinct from `1`: a client's CI should be able to say "this is authentic but I
don't trust the key" without conflating it with "this bundle was tampered with".

Human output: one line per envelope (`build  seq 1  5/5 artifacts  VERIFIED`), then a summary and the head digest.

Machine output (`--json`):

```jsonc
{
  "result": "pass | fail | unsigned | untrusted",
  "bundle": "noname.release-record/v1",
  "releaseId": "…",
  "attestations": [{ "sequence": 1, "kind": "build", "digest": "…", "signed": true }],
  "head": "…",
  "artifacts": [{ "kind": "client_bundle", "recorded": "…", "observed": "…", "match": true }],
  "findings": [{ "code": "PARTIAL_CHAIN", "severity": "warning", "detail": "…" }]
}
```

---

## 7. Known limitation: per-release export cannot prove absence

The current endpoint exports **one release's** attestations. That verifies *this* release and its approval, but it
cannot prove that releases #12–#40 were never deleted — the chain it can see starts mid-history.

Two options, both deferred:

- **`?scope=org`** — export the org's whole attestation chain, which makes continuity (and therefore deletion)
  checkable. Costs little: the chain is small (two rows per release) and already indexed by `(org_id, sequence)`.
- **Anchoring** — the customer keeps the head digest we hand them; a later bundle whose head does not descend from
  it is detectably forked. Cheap, manual, and surprisingly effective.

Until one of those ships, the verifier MUST report `PARTIAL_CHAIN` on every bundle rather than implying the
history is complete. This is the same discipline as `signed: false`: the tool tells the truth about what it
cannot know.

---

## 8. Test vectors

Ship a golden corpus with the package. Each case is a file plus the expected code:

| Case | Mutation | Expected |
|---|---|---|
| `good.jsonl` | — | `0` pass (untrusted key) / `0` with `--trust-key` |
| `tampered-artifact.jsonl` | edit one subject digest | `1` `PAYLOAD_NOT_CANONICAL` or digest/chain mismatch |
| `tampered-chain.jsonl` | edit `previous.digest` | `1` `CHAIN_BROKEN` |
| `reordered.jsonl` | swap two envelopes | `1` `SEQUENCE_OUT_OF_ORDER` |
| `truncated.jsonl` | drop the approval | `0` with `NO_APPROVAL` warning |
| `unsigned.jsonl` | strip signatures | `3` `UNSIGNED` |
| `wrong-key.jsonl` | sign with another key | `4` `KEY_NOT_TRUSTED` |
| `bad-signature.jsonl` | flip a sig byte | `1` `SIGNATURE_INVALID` |
| `blocked.jsonl` | verdict `block` | `1` `VERDICT_BLOCKED` |
| `relabelled.jsonl` | build payload with its `predicateType` changed to the approval type | `1` — the payload bytes change, so the digest no longer matches `previous.digest` / the approval subject (`CHAIN_BROKEN`); the domain separator keeps the two digest namespaces distinct even where bytes coincide |

**Correction (P6 implementation, 2026-11-20).** An earlier draft of this table said "build signed with the approval
domain → `SIGNATURE_INVALID`". That was wrong about the mechanism: DSSE signs the *payload bytes*, not the
domain-prefixed digest, so a domain swap is not detected by the signature. It is detected where it actually
matters — the digest used for chain linkage and subject binding — which is the row above. Domains remain
load-bearing; the test that proves it is a digest/chain test, not a signature test.

---

## 9. Packaging

- `@noname/verify`, **zero runtime dependencies**, Node ≥ 20, ESM plus a single bundled file for vendoring into a
  client's repo.
- The canonicaliser and statement builders are shared with the server, not re-implemented (single source of truth
  for bytes). This is the one place where duplication would be fatal.
- Published to npm and vendored in the bundle's accompanying `verify.md`, so a client can verify even if npm is
  unavailable to them.
- No telemetry, no update check, no network calls — auditable by reading one directory.

---

## 10. Open questions

1. **Trust anchor distribution.** A key file in the handover zip is honest and simple; Sigstore/Rekor would give
   public verifiability at the cost of a second service. Current leaning: key file now, Rekor optional per tenant
   later.
2. **`?scope=org` export** (§7) — the single highest-value addition to the verifier's usefulness.
3. **Browser/WASM verifier** — attractive for a client's dashboard; Ed25519 in WebCrypto is available, but it is a
   second implementation of the same rules, and duplicated byte-handling is exactly what this RFC exists to
   prevent. Defer.
4. **Signature set size** — one signature per attestation (ours) versus one per envelope plus a detached signature
   over the whole bundle. The current shape verifies attestation-by-attestation; a bundle-level signature would
   make "the file was not edited at all" a single check. Probably worth adding alongside, not instead.

---

## 11. Sources

- DSSE pre-authentication encoding: <https://github.com/secure-systems-lab/dsse>
- SLSA attestation model (envelope / statement / predicate / bundle): <https://slsa.dev/spec/v1.0/attestation-model>
- RFC 8785 JSON Canonicalization Scheme: <https://www.rfc-editor.org/rfc/rfc8785>
- RFC 4648 base64: <https://www.rfc-editor.org/rfc/rfc4648>
- Ed25519 (RFC 8032): <https://www.rfc-editor.org/rfc/rfc8032>
- Built phases and the record format: [INTEGRITY-RECORD-DESIGN.md](INTEGRITY-RECORD-DESIGN.md)
