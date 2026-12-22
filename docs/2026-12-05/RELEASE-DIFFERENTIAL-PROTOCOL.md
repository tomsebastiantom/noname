# Release differential protocol (E2) — result shapes, run/read, and the promotion refusal

> **Status:** implemented 2026-12-05 on `lane/L10` (base `8083e99b`), pending review/merge.
> **Backlog:** [`RFC-BACKLOG-VERIFIED`](../2026-12-04/RFC-BACKLOG-VERIFIED.md) row **E2**.
> **Normative RFC:** [`RFC-RELEASE-GATE`](../2026-11-07/RFC-RELEASE-GATE.md) §4 (diff), §5 (gate contract),
> §8 (Evidence), §9 (contracts/data), §10 (conformance), §11 P2.
> **Related:** E1 change detection ([`L3`](../progress/L3.md), merged) · eval catalogue
> ([`RFC-EVAL-SERVICE`](../2026-10-24/RFC-EVAL-SERVICE.md)) · promotion policy (`GATE-VERDICT`, 2026-11-12).

---

## 1. The gap this closes

E1 answered *which gates a release can affect* and made a skip attributable
(`sha256(spec)@releaseId@checksVersion`). It left the other half of the gate contract unimplemented:

- the gate verdict's four evidence families had no type on either side of the wire: `grep -r "DiffSummary"` found
  only the RFC itself;
- a gate decision could only ever be `unverified` over HTTP because there was no path for check results;
- nothing made a promotion refuse a release whose differential had failed. The wave loop consulted the per-tenant
  eval verdict (`verdict.ts`), not a release-level differential.

The result was a gate that could describe what it would check but could not carry what it saw, and a promotion
ladder whose first rung had no floor.

## 2. The four shapes (contract + domain)

| Shape | RFC | Answers | Gate |
|---|---|---|---|
| `DiffSummary` | §4 | candidate vs control on the same snapshot: `identical` / `expected` / `regression` / `unverifiable`, counts, allowlist version | `differential` |
| `ContractResult` | §9 | event/API contract checks (`contract.events`, `contract.routes`, `R1.resolve`) | `contracts` |
| `DataCheckResult` | §9 | migration rehearsal and data invariants, with before/after row counts | `migration` |
| `ConformanceResult` | §10 | readiness, env keys, migration state, image digest | `environment` |

The wire schemas live in [`packages/contracts/src/release.ts`](../../packages/contracts/src/release.ts); the domain
types and derivation live in
[`packages/server/src/domains/release/differential.ts`](../../packages/server/src/domains/release/differential.ts).
The two declarations are coupled at the route call site: the body the route parses is passed to the service that
expects the domain type, so a drift is a type error, not a silent coercion.

**Counts are derived, never supplied.** `DiffSummary.counts` is computed from `samples` by a zod transform on parse
and recomputed again by `normalizeDiffSummary` before storage. A producer cannot state a total that its
evidence does not imply — the same rule the verdict follows. Every array/string/detail field is bounded; an
envelope that could only be hand-edited or produced by a runaway runner is refused, not stored.

**`expected` is not `identical`.** An expected sample passes only with a non-empty allowlist version, a future
`allowlistExpiresAt`, and at least one recorded difference. A missing or expired allowlist folds `unverified`.

## 3. Deriving the verdict (fail closed)

One row per reported family, folded through the existing worst-wins gate verdict (E1). Four rules make "absent" and
"unknown" safe:

1. **A family that was not reported produces no outcome.** The plan's own `unverified`/`skipped` stands. Supplying
   nothing is never evidence of health.
2. **The declared check list is the denominator.** A family that is reported but omits a check the gate declares
   (`RELEASE_GATES[*].checks`) is `unverified`. A runner cannot pass a gate by reporting a convenient subset.
3. **Unknown evidence may never help, and may always hurt.** A check id the gate does not declare is `unverified`
   when it passes, and a `fail` when it fails. A duplicate check id is ambiguous and therefore `unverified`, unless
   one of the duplicates failed — then it blocks. A diff that names another candidate/control/checks version, or
   compares a release with itself, is `unverified`, because it answers a question about a different release.
4. **A must-verify boundary is never acknowledgeable (RFC §5 rule 3).** The `migration` and `contracts` gates are
   `mustVerify`. When required and detection did not prove them unchanged, an `unverified`/`skipped` result is
   rewritten to `fail` with the checks that should have run. A destructive migration set is additionally hard-blocked
   at every promotion path by `assertMigrationsPromotable`, unless the release is explicitly marked as the
   `contractRelease` step (D16).

`regression` → `fail`; `unverifiable` or an empty sample set → `unverified`; `identical`/allowlisted `expected` →
`pass` only when at least **24** samples were taken (RFC §13 Q1: 3 tenants × top 4 routes × 2 widths). A
regression decides before coverage, so an incomplete sample can never mask a real failure. Contract/data/
conformance: any `fail` → `fail`, any `unverified` → `unverified`, all declared pass → `pass`.

The resulting gate outcomes enter the **same fold as any other result**, so a regression blocks, a skip can never be
upgraded by a posted pass, and a failure reported for a gate the plan skipped still blocks (§5 rule 1).

## 4. The run

`POST /api/releases/:id/differential` (platform release only; routes in
[`http/api.ts`](../../packages/server/src/domains/release/http/api.ts)):

```json
{
  "controlReleaseId": "<baseline release>",
  "dryRun": false,
  "diff": { "controlReleaseId": "...", "candidateReleaseId": "...", "checksVersion": "...",
            "allowlistVersion": null, "allowlistExpiresAt": null, "samples": [ ... ] },
  "contracts": [ ... ], "data": [ ... ], "environment": [ ... ]
}
```

The body carries **observations, never a verdict** (§5 rule 4). The server detects changes (E1), skips the gates
with a skip key, folds only the reported families against the gates that must run, derives the decision, and records
one `platform.release.gate` Evidence row unless `dryRun`. A family left out stays unverified. A diff whose identity
disagrees with the release/control is a **400 before anything is written**; a self-comparison is a 409.

The domain also exposes a runner seam (`DifferentialExecutor`). When the composition root supplies one and the
request brings no evidence, the runner is invoked with **exactly the gates that have no skip key** — changed,
unknown, or a never-skippable precondition — plus the plan's skips so it can record reuse. A skipped gate is never
sent to a runner. The gate itself runs no browser, migration or cluster probe (RFC §5 rule 5: "the gate is not the
checks"). A runner's output is validated through the same structural reader **before** folding or storing, so a
buggy runner cannot append a row the reader would refuse.

`GET /api/releases/:id/differential` reads the latest decision with its evidence. It is the same record
`GET /api/releases/:id/gate` reads: **one store, one record per decision** (§8), not a differential table.

## 5. Persistence and the promotion refusal

The evidence travels in the decision's own `platform.release.gate` row (`data.differential`, plus §8's
`diffSummary` and `sample`), so retention, correlation and the evidence kernel do not need a second stream. The
writer validates the composed row through the reader **before** `appendRecord`: Evidence is append-only, so a row
the reader refuses would poison every later read and promotion of that release. The read path re-derives the
decision from the stored gates and then checks that the stored evidence supports it, symmetrically: a stored
`pass` whose own diff counts a regression, or a row that says `pass` for a family whose evidence is not passing,
is refused with `ContractError`. Stored gate checks (not the live catalogue) and the record's own timestamp are
used, so a later catalogue edit or an allowlist that has since expired does not reinterpret history.

Promotion paths — tenant pointer (including channel assignment), channel ring, and the server selector — consult
the recorded decisions through `createPromotionGate` before writing anything (and before the approval row, so a
blocked move leaves no "approved" evidence behind it). **The newest decision governs:**

- newest `pass` → certify; newest `block` → refuse, with `details.blockedBy` / `details.failingCheckIds`;
- newest `unverified` → certify only with a recorded acknowledgement of **that exact decision**; an older pass or
  an acknowledgement of an older decision cannot certify it. Must-verify gates have already been rewritten to
  `fail`, so a migration/contract boundary is never acknowledgeable;
- a **platform release with no decision** is refused (`missing` is not `pass`); a tenant release with no decision
  is not (E1's platform route never records one for it);
- a bounded window whose newest decision is unverified **fails closed**: a full window can hide an older decision,
  so a flood of unverified decisions cannot launder a block. Same-instant decisions are ordered by id.
- preview and rollback are never gated: a blocked candidate must remain rehearsable and a bad switch must remain
  reversible.

The acknowledgement request carries the `evidenceId` it signs (`POST /:id/gate/acknowledge {"evidenceId",
"reason"}`): the service looks the decision up by id, so a decision recorded between read and acknowledge cannot be
signed by accident. A `block` is never acknowledgeable and a `pass` needs none. Acknowledgements are read from the
newest 50 rows; a release with more than 50 acknowledgements and no matching one is treated as unacknowledged
(fail closed, documented below).

## 6. Decisions and precedent

| Decision | Alternatives | Why chosen | Rollback |
|---|---|---|---|
| The gate accepts posted observations and derives the verdict; a runner seam executes when none are posted | (a) gate runs checks itself; (b) route accepts a verdict; (c) no route, service-only | (a) contradicts §5 rule 5 and drags the eval browser into the release domain; (b) is forbidden by §5 rule 4; (c) leaves the delivered surface unexercisable. Precedent: **GitHub Checks API / rulesets** (CI posts check runs, GitHub derives mergeability), **SonarQube quality gate** (scanners post measures, the gate derives status), **OpenTelemetry collector** (receivers post observations, processors derive). | delete the routes; the domain API remains |
| Evidence embedded in the decision row | separate differential table | §8's cardinality is one record per decision; a second store needs its own retention, correlation and read path, and lets the two disagree. Precedent: GitHub stores check runs with the commit status it derives; Argo Rollouts keeps analysis measurements with the rollout. | drop `data.differential`; `parseStoredDifferential` returns null |
| Declared catalogue checks are the denominator; unknown check ids are unverified when passing and fail when failing | trust whatever the runner reports; ignore unknown ids | "report fewer checks" must not be a way to pass. Ignoring an unknown failure would launder a real observation into green. Precedent: **OPA default-deny**, **Kubernetes admission** (unrecognised input cannot widen the result). | accept unknown ids as extra signal only |
| Counts derived on parse and on write | require counts; trust counts; drop counts | A summary whose totals disagree with its samples is a lie regardless of intent; deriving makes it unrepresentable on both boundaries. | require the producer to compute them |
| **The newest decision governs** promotion: pass certifies, block refuses, unverified needs an acknowledgement of that exact decision | scan for the first pass (an older pass could certify a newer unverified); latest-only without ack | newest-governs with evidence-id keyed acknowledgements | §5 permits unverified only with a recorded acknowledgement; the newest decision is the current state, and an older pass certifying a newer no-evidence run is the fail-open the review found. Precedent: GitHub required status checks evaluate the latest commit. | scan for the first pass |
| A bounded promotion window whose newest decision is unverified **fails closed**, ordered by `recordedAt desc, id desc` | trust a full window; page indefinitely | refuse `history_exhausted`; deterministic tiebreak | a full window can hide an older block, and an unbounded scan is a DoS surface. | trust the window |
| Must-verify gates (`migration`, `contracts`) rewrite unverified/skipped to `fail` (RFC §5 rule 3) | treat them like any gate and require an acknowledgement; leave the rule to the caller | the RFC says those boundaries "must be verified"; an acknowledgement would make a contract/migration gap signable. Precedent: OPA default-deny; required-status checks that cannot be skipped. | drop `mustVerify` and require acks |
| `unverified` promotion requires a recorded acknowledgement of that exact decision | treat unverified as passable; acknowledgement keyed to the release | §5 permits `unverified` only with an explicit recorded acknowledgement. Keying by evidence id stops an old ack from certifying a newer gap. Precedent: GitHub "bypass" / SonarQube quality-gate override records actor + reason. | treat unverified as blocked |
| The acknowledgement carries the `evidenceId` it signs; the service resolves the decision by id | acknowledge whatever is latest at call time | require `evidenceId` | a decision recorded between read and acknowledge must not be signed by accident. | acknowledge latest |
| `expected` requires a live allowlist (version + expiry + differences); diffs below 24 samples are unverified | accept `expected` as identical; no minimum sample | a mislabelled `expected` sample silently upgrades a regression; an under-covered diff has not looked at the surface the RFC says to compare. Precedent: Scientist's allowlist; RFC §13 Q1's 3×4×2. | drop `expected` from the wire |
| The writer validates the composed row through the reader **before** `appendRecord` | validate only in the route after serialization; trust the writer | Evidence is append-only: a row the reader refuses would brick every later read/promotion of the release. Validating before the write makes that unrepresentable; the route also rejects a mismatched diff with 400. | validate after the append (unsafe) |
| Request schema rides on the route descriptor | edit the contracts barrel (hot file, not this lane); duplicate the schema in the route | one declaration, no hot-file edit, and the route's call site typechecks the body against the domain type. | move the schema to the barrel in the integration round |

## 7. Limits (stated, not hidden)

- **A differential-only decision cannot reach `pass`**: the changed `render`/`catalog` gates have no results on this
  route, so the decision is `unverified` at best. A clean pass needs the eval check results as well (E5/L15). What
  this route proves is the protocol and the refusal: a posted regression, contract, data or conformance failure
  blocks; it does **not** itself detect a dropped price. The browser check that produces the samples is E5/L15.
- **The check-then-write race is documented, not eliminated.** The promotion gate reads the latest decisions and
  then the pointer/selector is written; a decision recorded between the two would not be seen by that move. Closing
  it needs a compare-and-set on the pointer/selector keyed by the certifying decision id, which is a storage change
  outside this lane. The window is a single request round-trip and the gate refuses on read; recorded as a known
  limit rather than implied to be atomic.
- **The approval row does not yet carry the gate evidence id.** The hook receives `gateEvidenceId` (the promotion
  gate returns it), but the bootstrap-owned `approve` implementation records the tenant eval verdict and would need
  a one-line change (hot file) to persist it. Until then the refusal cites the id and the hook has it.
- **Promotion history is bounded to the newest 100 decisions** (configurable), ordered by `recordedAt` descending
  with `id` as the tiebreak applied in the domain (the evidence adapter orders by time only). Acknowledgements are
  read from the newest **50** rows: a release with more than 50 acks and no matching one is treated as
  unacknowledged and the promotion is refused (fail closed). Both bounds are reading limits, not the trust
  boundary - posting observations already requires platform write.
- **Destructive migration sets** are hard-blocked at every promotion path by `assertMigrationsPromotable`; the
  must-verify rule covers the gate-level evidence. `DataCheckResult` has no separate `destructive` flag because the
  classifier on the artifact is the authority.
- **Retention**: decisions and acknowledgements live in the evidence stream and follow its retention; no
  differential-specific retention policy was added.
