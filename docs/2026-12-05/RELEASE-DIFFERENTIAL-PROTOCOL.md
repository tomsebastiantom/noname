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
evidence does not imply — the same rule the verdict follows.

## 3. Deriving the verdict (fail closed)

One row per reported family, folded through the existing worst-wins gate verdict (E1). Three rules make "absent"
and "unknown" safe:

1. **A family that was not reported produces no outcome.** The plan's own `unverified`/`skipped` stands. Supplying
   nothing is never evidence of health.
2. **The declared check list is the denominator.** A family that is reported but omits a check the gate declares
   (`RELEASE_GATES[*].checks`) is `unverified`. A runner cannot pass a gate by reporting a convenient subset.
3. **Unknown evidence may never help, and may always hurt.** A check id the gate does not declare is `unverified`
   when it passes, and a `fail` when it fails. A duplicate check id is ambiguous and therefore `unverified`, unless
   one of the duplicates failed — then it blocks. A diff that names another candidate/control/checks version is
   `unverified`, because it answers a question about a different release.

`regression` → `fail`; `unverifiable` or an empty sample set → `unverified`; `identical`/`expected` → `pass`.
Contract/data/conformance: any `fail` → `fail`, any `unverified` → `unverified`, all declared pass → `pass`.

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
            "allowlistVersion": null, "samples": [ ... ] },
  "contracts": [ ... ], "data": [ ... ], "environment": [ ... ]
}
```

The body carries **observations, never a verdict** (§5 rule 4). The server detects changes (E1), skips the gates
with a skip key, folds only the reported families against the gates that must run, derives the decision, and records
one `platform.release.gate` Evidence row unless `dryRun`. A family left out stays unverified.

The domain also exposes a runner seam (`DifferentialExecutor`). When the composition root supplies one and the
request brings no evidence, the runner is invoked with **exactly the gates that have no skip key** — changed,
unknown, or a never-skippable precondition — plus the plan's skips so it can record reuse. A skipped gate is never
sent to a runner. The gate itself runs no browser, migration or cluster probe (RFC §5 rule 5: "the gate is not the
checks").

`GET /api/releases/:id/differential` reads the latest decision with its evidence. It is the same record
`GET /api/releases/:id/gate` reads: **one store, one record per decision** (§8), not a differential table.

## 5. Persistence and the promotion refusal

The evidence travels in the decision's own `platform.release.gate` row (`data.differential`), so retention,
correlation and the evidence kernel do not need a second stream. The read path re-derives the decision from the
stored gates and then checks that the stored evidence supports it: a stored `pass` whose own diff counts a
regression, or evidence naming another release, is refused with `ContractError` rather than echoed.

Promotion paths — tenant pointer, channel ring, and the server selector — consult the recorded decisions through
`createPromotionGate` before writing anything (and before the approval row, so a blocked move leaves no "approved"
evidence behind it):

- a newer `pass` supersedes older decisions;
- any newer `block` refuses the promotion, with `details.failingCheckIds` naming what failed;
- a newer `unverified` does **not** clear an older block: only a pass is evidence of a better state, which is what
  stops a re-run with nothing verified from laundering a known regression;
- a release with **no** decision is not refused (`missing` is a separate policy; the RFC allows `unverified`
  promotion only with a recorded acknowledgement, which is not implemented here).
- preview and rollback are never gated: a blocked candidate must remain rehearsable and a bad switch must remain
  reversible.

## 6. Decisions and precedent

| Decision | Alternatives | Why chosen | Rollback |
|---|---|---|---|
| The gate accepts posted observations and derives the verdict; a runner seam executes when none are posted | (a) gate runs checks itself; (b) route accepts a verdict; (c) no route, service-only | (a) contradicts §5 rule 5 and drags the eval browser into the release domain; (b) is forbidden by §5 rule 4; (c) leaves the delivered surface unexercisable. Precedent: **GitHub Checks API / rulesets** (CI posts check runs, GitHub derives mergeability), **SonarQube quality gate** (scanners post measures, the gate derives status), **OpenTelemetry collector** (receivers post observations, processors derive). | delete the routes; the domain API remains |
| Evidence embedded in the decision row | separate differential table | §8's cardinality is one record per decision; a second store needs its own retention, correlation and read path, and lets the two disagree. Precedent: GitHub stores check runs with the commit status it derives; Argo Rollouts keeps analysis measurements with the rollout. | drop `data.differential`; `parseStoredDifferential` returns null |
| Declared catalogue checks are the denominator; unknown check ids are unverified when passing and fail when failing | trust whatever the runner reports; ignore unknown ids | "report fewer checks" must not be a way to pass. Ignoring an unknown failure would launder a real observation into green. Precedent: **OPA default-deny**, **Kubernetes admission** (unrecognised input cannot widen the result). | accept unknown ids as extra signal only |
| Counts derived on parse and on write | require counts; trust counts; drop counts | A summary whose totals disagree with its samples is a lie regardless of intent; deriving makes it unrepresentable on both boundaries. | require the producer to compute them |
| Promotion reads decision history: newer pass clears, newer block blocks, unverified does not clear | latest decision only; any historical block blocks forever | latest-only lets an empty gate re-run clear a regression (fail-open). Any-historical-block would make a fixed release unpromotable without deleting evidence. Precedent: **GitHub required status checks** are evaluated on the latest commit, while a failed required check keeps blocking until a newer run passes. | use `latest` only |
| Request schema rides on the route descriptor | edit the contracts barrel (hot file, not this lane); duplicate the schema in the route | one declaration, no hot-file edit, and the route's call site typechecks the body against the domain type. | move the schema to the barrel in the integration round |

## 7. Limits (stated, not hidden)

- **A differential-only decision cannot reach `pass`**: the changed `render`/`catalog` gates have no results on this
  route, so the decision is `unverified` at best. A clean pass needs the eval check results as well (E5/L15). The
  route is sufficient for the P2 acceptance ("a dropped price appears as a regression and blocks").
- **The acknowledgement path for `unverified`** is not implemented, so promotion is refused only on `block`.
- **The approval row still records the tenant eval verdict**, not the gate decision id (that is the bootstrap-owned
  `approve` hook, a hot file). The promotion refusal cites the gate evidence id; wiring it into the approval row is
  a named handoff.
- **Promotion history is bounded to the newest 20 decisions** and ordered by the evidence store's `recordedAt`
  descending. Two decisions written in the same instant could tie (pre-existing store behaviour); the bound is a
  reading limit, not the trust boundary — the trust boundary for a posted observation is the platform write
  permission.
- **Retention**: decisions live in the evidence stream and follow its retention; no differential-specific retention
  policy was added.
