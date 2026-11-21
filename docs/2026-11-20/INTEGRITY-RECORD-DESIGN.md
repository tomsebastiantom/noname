# Integrity Record — How To Make "Provable" True

**Status:** P0–P4, P6 and P7 implemented 2026-11-20 (canonical encoding, attestation domain, `ready` invariant,
approval on promote, export bundle, per-org Ed25519 signing, audit-event hash chain); P5 deferred to
[RFC-RELEASE-RECORD-VERIFIER](RFC-RELEASE-RECORD-VERIFIER.md)
**Date:** 2026-11-20
**Context:** [MARKET-ENTRY-ANALYSIS §7](MARKET-ENTRY-ANALYSIS.md) — the release record is the one defensible half of the
platform, and it is the half we have not built.
**Scope:** what exists in code today, how the best OSS solves this problem, what we should adopt and skip, and a
two-week implementation plan.

## 0. Implementation log

| Phase | State | Where | Proof |
|---|---|---|---|
| P0 canonical bytes + digest | **done** | `packages/server/src/domains/attestation/canonical.ts` | 18 tests: key-order independence, `-0`/`1e21`, unicode literal, rejection of `Date`/`Map`/`undefined`/`NaN`/circular, domain separation |
| P1 attestation domain | **done** | `attestation/{schema,ports,service,adapters/postgres,index}.ts`, migration `0014_lethal_hairball.sql` | 8 tests: subject digests, idempotent build, per-org chain, org isolation, approval requires a build, verdict preserved |
| P2 `ready` implies a record | **done** | `release/service.ts` (`attest` hook), `bootstrap.ts` | 3 tests: attests while still `building`, stays `building` if attestation throws, never attests twice |
| P3 approval on promote | **done** | `release/pointer-service.ts`, `release/channel-service.ts` | 6 tests: approval precedes the pointer/ring write, names the tenant for platform releases, aborts the move if the record cannot be written, never re-approves a no-op |
| P4 export route | **done** | `attestation/bundle.ts`, `attestation/api.ts`, mounted at `/api/releases` | 4 route tests: JSONL shape, canonical payload round-trip, sequence ordering, chain head, 404 scoping |
| P5 verifier + docs | **deferred — specified in [RFC-RELEASE-RECORD-VERIFIER](RFC-RELEASE-RECORD-VERIFIER.md)** | `packages/verify/` (extract from `attestation/`) | RFC accepted; no code yet |
| P6 Ed25519 signing via Vault | **done** | `attestation/signing.ts`, columns in migration `0015` | 10 tests: DSSE PAE exact encoding, sign/verify round-trip, tamper and wrong-key rejection, Vault path + cache, missing/malformed key fails loudly |
| P7 audit-event hash chain | **done** | `evidence/chain.ts`, `evidence/schema.ts`, `evidence/adapters/postgres.ts`, migration `0016`, `scripts/backfill-audit-chain.ts` | 11 tests: link computation, field sensitivity, intact chain, edited event, deleted middle, reorder, forged predecessor, anchored mid-history slice — plus an explicit test that truncation is *not* detectable without an anchor |

### 0.1 Operating per-org signing (P6)

- **Where a key lives:** `<VAULT_PATH_PREFIX>/orgs/<org>/attestation/signing` (KV v2), holding
  `{ keyId, privateKeyPkcs8, publicKeySpki, validFrom }` — the shape `createOrgSigningKey()` produces.
- **When signing is on:** if `VAULT_ADDR` and `VAULT_TOKEN` are set, the server builds a Vault signer at boot. If
  they are not, it logs a warning and writes unsigned records — deliberate local-dev state, never a silent
  production one.
- **Failure mode:** with Vault configured, a missing or malformed org key **throws** instead of degrading to
  unsigned, so a release cannot reach `ready` under a false claim of signing.
- **Offboarding:** hand the client the `publicKeySpki` and the export bundle, then delete the Vault entry. The
  signature stays verifiable forever; the ability to mint new records for that org does not.
- **Rotation:** store the new key under the same path with a later `validFrom`. Old bundles keep verifying against
  the public key embedded in their own key set line; the verifier reports `SIGNED_WITH_EXPIRED_KEY` as a warning
  rather than a failure.

### 0.2 Audit chain (P7) — and exactly what it proves

Every audit event carries `{ sequence, prev_hash, hash }`, assigned under a per-org advisory lock inside the same
transaction as the insert. The hash covers the event's own fields plus the previous hash.

| It proves | It does not prove |
|---|---|
| An event was not edited after the fact | That no event was deleted from the **tail** |
| A middle event was not deleted (sequence gap) | That the database owner did not recompute the whole chain |
| The slice you have is contiguous from its anchor | That the log is complete, without an anchor |

Those two "does not" rows are why the verifier must carry an anchor — a head digest the customer keeps — before
anyone calls a record complete. The test suite asserts the truncation limitation rather than hiding it.

**Backfill:** `pnpm tsx scripts/backfill-audit-chain.ts` (dry run by default, `--apply` writes). It anchors on the
longest already-chained prefix, so it is resumable and idempotent, and it refuses to write a chain that does not
verify. Backfilled links are weaker evidence than live ones — the rows were not written under the chain — and are
recorded as such here so nobody later presents them as equivalent.

Decisions taken by default so P0–P2 could ship (change them before P3 if you disagree): digests stored as bare
lowercase hex in the statement while `release_artifacts` keeps its `sha256:`-prefixed form; `config` is a required
subject in practice but not enforced by a database constraint (a release may legitimately ship without a new bundler
config); the attestation table deliberately has **no foreign key** to `releases` so retention cannot delete evidence.

---

## 1. What is actually true in the code today

Verified by reading the source, not the design docs.

| Fact | Evidence |
|---|---|
| `releases` has `orgId`, `platformVersion`, `checksVersion`, `state` (`building`/`ready`/`retired`), `createdBy` | `packages/server/src/domains/release/schema.ts:19-35` |
| `release_artifacts` stores `kind`, `ref`, **`digest`**, unique per `(release, kind)` | `schema.ts:37-54` |
| Five artifact kinds: `client_bundle`, `server_image`, `worker_image`, `migration_set`, `config` | `schema.ts:5-11` |
| `validateCreateRelease` requires a non-empty digest ≥8 chars per artifact | `validation.ts:43-48` |
| `markReady` is a one-way `building → ready`, twice = conflict | `service.ts:32-41` |
| Gate verdict is **derived** from `platform.eval.run` evidence, never re-computed | `verdict.ts:79-127` |
| Verdict acknowledgement is recorded as an audit event with actor + reason | `verdict.ts:64-77` |
| `evidence_records.integrityHash` is a nullable column | `evidence/schema.ts:29` |
| `EvidenceRecordInput.integrityHash` is optional | `evidence/ports.ts:13` |
| **Nothing writes `integrityHash`** (grep: only idempotency, tickets, assets, receipts, flags compute hashes) | repo-wide grep, 2026-11-20 |
| No `domains/audit/`; audit events have no hash or chain fields | `evidence/schema.ts:104-128` |

**The gap is narrower than "audit is unbuilt" and wider than "one column".** The *inputs* exist (artifact digests,
versions, verdict, actor, timestamps). What is missing is:

1. a **canonical, reproducible manifest** that binds those inputs into one digest;
2. an **approval** that binds a named human to that digest;
3. **tamper evidence** — nothing today shows that a record was not edited or deleted after the fact;
4. an **export + offline verifier**, so a third party can check without our permission;
5. a **signature**, so the record cannot be forged by anyone with database access.

Items 1–2 are days. Items 3–5 are what make the word "provable" defensible.

---

## 2. What the buyer is actually asking

Five questions, in the order a client's IT department asks them. The record must answer all five from an artifact
alone — no access to our servers.

| # | Question | Answered by |
|---|---|---|
| Q1 | What exactly shipped to *this* tenant? | manifest `subject[]` with per-artifact digests, including `config` |
| Q2 | Is that what is running now? | digest comparison against the deployed image/bundle |
| Q3 | Who approved it, and what did they see? | approval attestation: actor, timestamp, verdict snapshot (`pass`/`unverified` + reason) |
| Q4 | Has anyone changed the record since? | signature over the envelope + hash chain to the previous release |
| Q5 | Was anything removed from the history? | chain continuity; an anchored head digest |

**Q5 is the one everybody forgets.** A signed manifest per release proves each release; it does not prove that
release #37 was not quietly deleted. That requires a chain, and an anchor outside our own database.

---

## 3. Prior art — how the serious projects solve it

### 3.1 The standard model: envelope → statement → predicate → bundle

SLSA's attestation model is the consensus shape for exactly this problem, and it decomposes cleanly:

- **Envelope** (authenticates): *"at a minimum, it MUST contain a message, a message type, and a signature."*
- **Statement** (binds to artifacts): `subject[]` (artifact + digest) and `predicate` (arbitrary metadata with an
  explicit type).
- **Predicate** (the payload): here, our release facts.
- **Bundle**: *"JSON Lines, see attestation bundle"*.
- Recommended suite: **DSSE** envelope, **in-toto** statement, predicate per use case.
  — [SLSA: attestation model](https://slsa.dev/spec/v1.0/attestation-model)

The separation matters practically: a policy engine can check `subject` digests without understanding our predicate,
and our predicate can evolve without changing the envelope.

### 3.2 SLSA provenance — the field layout worth copying

SLSA Provenance defines `buildDefinition` (build type, external/internal parameters, resolved dependencies) and
`runDetails` (builder id, invocation id, timestamps). Two lessons:

- **`builder.id` is a trust statement, not a label**: *"the transitive closure of all entities that are trusted to
  faithfully run the build and record the provenance."* Ours must name our release pipeline and version it.
- **Digests, not locators.** Every artifact reference carries `digest: {sha256: …}`; the `uri` is decoration.
  Our `release_artifacts.digest` already matches this shape.
  — [SLSA: provenance v1](https://slsa.dev/spec/v1.0/provenance)

We do **not** need SLSA levels or reproducible builds. We need the *shape*, because it is what a security reviewer
already knows how to read.

### 3.3 Sigstore Rekor — the answer to Q5

Rekor is *"an immutable, tamper-resistant ledger of metadata"*, built on a verifiable data structure; auditors
monitor for consistency so *"the log remains append-only and entries are never mutated or removed"*, and verifiers can
check inclusion proofs. — [Sigstore Rekor](https://docs.sigstore.dev/logging/overview/)

That is the mechanism that beats a database administrator. But it is also a second service, a public log, an
availability dependency, and a trust decision our agency buyer has not asked for.

**Decision: implement the chain now, anchor later.** A hash chain gives us Q5 *within* our system; an external anchor
(Rekor entry, a digest posted to the customer, or a daily emailed head) gives Q5 *against* our system. Ship the
cheap anchor first (the export contains the head digest; the customer can keep their copy), and make Rekor a
per-tenant option, not a dependency.

### 3.4 Hash-chained append-only logs — the pattern, not the product

The pattern is old and well understood (immudb, Trillian, Certificate Transparency all reduce to it):

```
entry_hash = sha256( domain_separator || prev_hash || canonical(entry) )
```

Properties: O(1) append, O(n) verify, deletion or edit of any entry breaks every subsequent hash, and the head hash
commits to the entire history. It needs no Merkle tree for our volumes — a linear chain verifies a year of releases in
milliseconds.

Known limitation, stated honestly: **someone with full database write access can rebuild the whole chain.** Only an
external anchor breaks that. This is why §7 separates "internally provable" from "externally provable".

Other prior art, and why we skip it:

| Project | Mechanism | Verdict |
|---|---|---|
| **in-toto** / DSSE | signed statements + PAE envelope | **Adopt** (format compatibility) |
| **SLSA** provenance | subject digests + builder identity | **Adopt the shape**, skip the levels |
| **Sigstore / Rekor** | transparency log, inclusion proofs | **Later**, per-tenant opt-in |
| **Trillian** | Merkle tree log server | **Skip** — a service to run, for a property a chain gives us |
| **TUF** | key rotation + rollback attack defence for update metadata | **Skip now** — relevant if we ship signed updates to customer servers; revisit then |
| **immudb** | embedded tamper-evident store | **Skip** — we already own Postgres; the chain is ~80 lines |
| **SBOM (SPDX/CycloneDX)** | artifact inventory | **Partial** — our `subject[]` is a digest inventory; a real SBOM is a later upsell |

---

## 4. The design

### 4.1 Two attestations, not one

A release is built by a machine and approved by a human, at different times. One record cannot honestly represent
both. So:

| Attestation | When | Predicate answers |
|---|---|---|
| **Build** | `building → ready` | what artifacts, their digests, versions, who/what created it |
| **Approval** | promote (pointer/channel move) | who approved, when, the verdict they saw, the build digest they approved |

The approval's `subject` is the build attestation's digest, which is what makes the hypergraph idea real: one signed
object points at another signed object, and neither can be edited without breaking the next.

### 4.2 Canonical bytes, or the digest is meaningless

`JSON.stringify` is not canonical: key order, number formatting and unicode escaping all vary. If two implementations
disagree on bytes, they disagree on the digest, and the record fails exactly when it is needed.

- Serialise with **RFC 8785 JSON Canonicalization Scheme** semantics (sorted keys, no insignificant whitespace,
  shortest number form). We only emit strings, integers and booleans in the manifest, which keeps this small.
- Prefix with a **domain separator** so a manifest digest can never be confused with another hash we produce:
  `sha256("noname/release-manifest/v1\n" || canonicalJSON)`.
- Store the canonical bytes' digest, and keep the canonical JSON in the row. Never re-serialise at verification time
  and hope it matches — verify against the stored bytes.

### 4.3 The build statement

```jsonc
{
  "_type": "https://in-toto.io/Statement/v1",
  "subject": [
    { "name": "client_bundle", "digest": { "sha256": "9f2c…" } },
    { "name": "server_image",  "digest": { "sha256": "41ab…" } },
    { "name": "worker_image",  "digest": { "sha256": "c07e…" } },
    { "name": "migration_set", "digest": { "sha256": "5d33…" } },
    { "name": "config",        "digest": { "sha256": "e8a1…" } }
  ],
  "predicateType": "https://noname.dev/attestation/release-build/v1",
  "predicate": {
    "releaseId": "…",
    "orgId": "…",
    "sequence": 41,
    "platformVersion": "1.4.0",
    "checksVersion": "2026-11-14",
    "artifacts": [
      { "kind": "client_bundle", "ref": "r2://bundles/…", "digest": "9f2c…" }
    ],
    "builder": { "id": "https://noname.dev/builder/release-api/v1", "version": "1.4.0" },
    "createdBy": "…",
    "createdAt": "2026-11-20T18:04:11Z",
    "previous": { "digest": "3b77…" }
  }
}
```

Two rules that are easy to get wrong:

1. **`config` is not optional.** A record without the config digest says nothing about what actually runs.
2. **`ref` is decoration.** Verification compares digests; the locator only helps a human find the bytes.

### 4.4 The chain

Per org, a strictly increasing `sequence`. Each manifest embeds `previous.digest`.

Serialisation of appends: take a Postgres advisory lock for the org inside the same transaction as the state change
(`pg_advisory_xact_lock(hashtext(org_id))`), then `SELECT … FOR UPDATE` the chain head. One writer per org, no gaps,
no forks.

### 4.5 Signing

- **Ed25519**, key per org, private key in **Vault** (we already use it for eval service accounts; see
  [`VAULT-AUTH.md`](../2026-11-07/VAULT-AUTH.md)).
- Sign the **DSSE PAE** encoding: `DSSEv1 <len(type)> <type> <len(payload)> <payload>`.
- Public key + `keyId` travel in the export bundle; key rotation keeps old public keys, marked by `validFrom`.
- Signature is over bytes; verification never needs our database.

### 4.6 The export bundle

`GET /api/releases/:id/record` → `application/jsonl` (the SLSA-recommended bundle format):

```
line 1: {"payloadType":"application/vnd.in-toto+json","payload":"<base64>","signatures":[{"keyid":"…","sig":"…"}]}
line 2: same, for the approval attestation
line 3: {"chain":{"sequence":41,"previous":"3b77…","head":"a1c9…"},"issuer":{"org":"…","builder":"…"}}
```

The response also carries a short `verify.md` section: the four steps, the digest algorithm, and a one-line command.
**If a buyer cannot verify it without us, it is not evidence — it is a PDF.**

### 4.7 The verifier

A zero-dependency Node script (published as `@noname/verify`, also vendored into the bundle):

1. Recompute the digest of each payload's canonical bytes.
2. Verify each DSSE signature against the embedded public key.
3. Check `approval.subject.digest === build.digest`.
4. Check `previous.digest` continuity against the supplied history.
5. Print `PASS`/`FAIL` per artifact, including the ones the caller supplies for comparison (`--artifact kind=path`).

Exit code non-zero on any failure, so it drops into a client's CI unchanged.

---

## 5. Implementation plan

Two weeks for one engineer; phases are independently shippable.

| Phase | Work | Files | Done when |
|---|---|---|---|
| **P0** (1d) | Canonical JSON + domain-separated digest util | `packages/shared/src/canonical-json.ts` + tests | Property tests: key order irrelevant, unicode/ints stable, known vectors pass |
| **P1** (2d) | `attestation` domain: schema, ports, service, `previous` chaining, advisory lock | `packages/server/src/domains/attestation/{schema,ports,service,index}.ts`; drizzle migration | A `ready` release always has a build attestation; creating one without artifacts fails |
| **P2** (1d) | Build attestation emitted inside `markReady` (same transaction) | `release/service.ts`, `release/index.ts`, `release/ports.ts` | Invariant test: cannot reach `ready` without an attestation row |
| **P3** (2d) | Approval attestation on pointer/channel move; verdict snapshot + actor | `release/pointer-service.ts`, `release/channel-service.ts` | Approval references the exact build digest; promoting a `block` verdict still fails |
| **P4** (2d) | Export route + permission | `release/api.ts`, `packages/auth` capability | `GET /api/releases/:id/record` returns valid JSONL for a tenant admin |
| **P5** (2d) | Verifier package + golden-file tests + docs page | `packages/verify/` | Verifier passes a good bundle, fails on each of: edited field, edited signature, broken chain, wrong artifact digest |
| **P6** (2d) | Ed25519 signing via Vault, key rotation, public key in bundle | `attestation/signing.ts`, Vault adapter | Bundle verifies with the embedded key and no server access |
| **P7** (2d) | Audit-event hash chain (`prev_hash`, `hash`) + backfill for existing rows | `evidence/schema.ts`, migration, insert path | Deleting one audit row makes chain verification fail at that sequence |

**Backfill strategy for existing data:** write a `legacy: true` build attestation for each existing `ready` release,
chain them in `created_at` order, and mark the chain's first entry `anchorType: "backfill"` with the timestamp. Never
pretend a backfilled record has the same provenance as a live one — the field exists so this cannot be quietly
laundered later.

---

## 6. Acceptance demo (what we show a buyer)

1. Show a release promoted to a tenant: manifest, artifact digests, approver, verdict.
2. Export the bundle; hand it over as a file.
3. In a **fresh container with no network and no database**, run the verifier → `PASS`.
4. Edit one byte of the config digest in the bundle → verifier → `FAIL` naming the artifact.
5. In a scratch DB, delete the approval row (or the whole release) → chain verification fails at that sequence.
6. Show the same record for a tenant whose verdict was `unverified`, including the acknowledgement reason — the
   honest case, which is the one a security reviewer trusts most.

Step 3 is the whole product. Everything else is how we get there.

---

## 7. Threat model — what this proves, and what it does not

| Property | Proved? | Why |
|---|---|---|
| These exact artifact digests were recorded together as a release | **Yes** | canonical statement + subject digests |
| The record has not been edited since signing | **Yes** | DSSE signature over canonical bytes |
| A named human approved *that* release, having seen *that* verdict | **Yes** | approval attestation + actor |
| No release was removed between #12 and #41 | **Yes, given the supplied history** | hash chain continuity |
| The record is genuine even if our database administrator is hostile | **No** | requires an external anchor (§3.3) |
| The artifacts were built from the source we claim | **No** | requires reproducible builds — out of scope |
| The artifacts are free of vulnerabilities | **No** | that is the eval gate's job, and it is recorded, not proven |

**Say this to buyers in exactly these terms.** The credible version — "we can prove what we released, who approved it,
and that the record hasn't changed; we cannot prove the build is reproducible without you supplying the source" — is
far stronger than an unbounded claim, because it survives an actual security review.

**Anchor roadmap:** (a) the export contains the head digest, and the customer keeps it — free, immediate;
(b) optionally publish the head to Rekor per org — a small adapter, real external proof; (c) reproducible builds — a
different project, only if a buyer demands it.

---

## 8. Open decisions

1. **Key custody.** Per-org Vault key (recommended) vs one platform key with per-org key ids. Per-org makes an
   offboarding export provable; one key is simpler to operate.
2. **Does the record include the layout/documents digest?** Arguably yes — "what shipped" to a tenant includes its
   content. Start with artifacts only; add `content` as a sixth subject kind once the layout catalogue is versioned
   (see [LAYOUT-CATALOGUE-RFC](../2026-11-16/LAYOUT-CATALOGUE-RFC.md)).
3. **Retention vs provability.** Retention prunes releases; a pruned release whose digest is still referenced by a
   tenant pointer must keep its *manifest* even if the artifacts are gone. Manifest retention should be
   `max(release retention, pointer history)`.
4. **Where the verifier lives publicly.** A copy in the repo is not evidence; publish the package and the format
   spec, so a client's engineer can read the algorithm without our permission.

---

## 9. Sources

- SLSA 1.0 attestation model — envelope/statement/predicate/bundle, DSSE + in-toto recommendation:
  <https://slsa.dev/spec/v1.0/attestation-model>
- SLSA 1.0 provenance — subject digests, `builder.id` semantics, `buildDefinition`/`runDetails`:
  <https://slsa.dev/spec/v1.0/provenance>
- Sigstore Rekor — immutable tamper-resistant ledger, inclusion proofs, append-only auditing:
  <https://docs.sigstore.dev/logging/overview/>
- RFC 8785 JSON Canonicalization Scheme: <https://www.rfc-editor.org/rfc/rfc8785>
- in-toto attestation framework: <https://in-toto.io/>
- DSSE (Dead Simple Signing Envelope): <https://github.com/secure-systems-lab/dsse>
- Reference only (not fetched this pass): immudb <https://immudb.io/>, Trillian
  <https://github.com/google/trillian>, TUF <https://theupdateframework.io/>.
- Code references are to this checkout as of 2026-11-20; `file:line` is the citation.
