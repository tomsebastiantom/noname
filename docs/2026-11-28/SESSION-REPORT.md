> **CLOSED AUDIT — deprecated 2026-12-04.** This document belongs to the code-quality audit programme, now closed.
> Do not pick work from it, do not reopen findings, and do not treat its status as current.
> Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.

---

# Session report — audit remediation

> Scope: the 2026-11-26 code-audit pack (190 findings) and the 2026-11-27 plan, against `C:\Workspace\noname`.
> Live status: [AUDIT-STATUS.json](AUDIT-STATUS.json) → generated register
> [AUDIT-190-RECONCILIATION.md](AUDIT-190-RECONCILIATION.md). This report is a narrative index, not a second source
> of truth: if it disagreees with the register, the register wins.
>
> Checkpoint: round 170 (2026-11-29). Earlier revisions of this file described round ~50; the numbers below were
> recomputed from the register rather than carried forward.

## Headline

- **190 findings reconciled, 0 unverified** — every row carries `file:line` evidence or the reason it is parked.
- **66 fixed · 46 partial · 78 open.** Partials name their remainder in the register.
- Two safety items remain open and are **owner decisions**, not engineering: `SRV-ID-02` (tuple ids) and `WRK-01`
  (committed credentials) — §13 and §14 of `FINDINGS-STATUS.md`.
- **28 parked decisions** with options and a recommendation (§13–§37 plus ①③④⑤⑥), collected at the end of this file.
- Verification is mechanical: `pnpm -r typecheck`, `pnpm check` (Biome, whole tree), package suites
  (`server` + `client` + `workers` + `contracts`), and `node scripts/verify-ui.mjs` — a **live browser gate with six
  acceptance paths** against the running stack. Every code commit in this phase lists the gates it passed and names
  the test that fails on its parent.

## Fixed by family

| Family | Fixed | Partial | Open | Notes |
|---|---|---|---|---|
| `SRV-CX` (commerce execution) | 9 | 2 | 1 | refund/follow-up ordering, receipt retention parked (§25) |
| `SRV-CM` (comms) | 6 | 2 | 4 | retry path, notify gating; service split parked (§32) |
| `BSDK` (browser SDK) | 6 | 2 | 2 | opt-out, buffers, identity, teardown, flag status |
| `EVAL` | 5 | 3 | 3 | cache reuse, validation; credential minting parked (§31) |
| `DOC` | 5 | 0 | 1 | schema versioning still open |
| `LAY` | 5 | 0 | 1 | layout defaults registry |
| `AUTH` | 4 | 1 | 3 | dead resolver, error taxonomy (`AUTH-06`, `AUTH-03`) |
| `SRV-DO` (documents/evidence) | 4 | 4 | 4 | evidence hash, chain verifier; retention parked (§19) |
| `SRV-EX` | 4 | 3 | 5 | timeout disposal, verification |
| `FIX` | 4 | 0 | 0 | fixtures: ownership, triggers, email frame |
| `SRV-ID` (identity) | 3 | 5 | 3 | **safety `SRV-ID-02` open (decision §13)** |
| `EXT` | 3 | 2 | 7 | merge precedence, lifecycle teardown, fetch bounds |
| `WRK` (edge) | 3 | 0 | 7 | cache key, auth outcome; identity envelope next |
| `CON` (contracts) | 0 | 6 | 0 | envelope, flags, edge parse + drift test |
| `SEED` | 1 | 4 | 1 | idempotency, drift detection |
| `SHD`, `VER`, `CAT`, `CLI`, `CLI2`, `SIG` | 0–2 each | — | rest | mostly architectural slices, see register |

## What this phase actually changed (themes)

1. **The boundary is the contract.** Client responses now parse where a schema exists (`apiFetchDataParsed`), the
   envelope is a schema (`apiSuccessData`, `apiErrorSchema`), and the edge response schema is **strict** so an added
   field fails a test. `CON-01/03/04/06`.
2. **Errors say which error.** Opt-out is a state not an exception (`BSDK-03`), a rejected token is not an anonymous
   caller (`AUTH-03`), a failed flag load is not "no flags" (`BSDK-07`), and analytics is off the serving path
   (`SRV-DO-02`).
3. **One owner per fact.** Session identity (`BSDK-05`), field-type behaviour (`DOC-03`), money (`VER-07`), catalog
   merge precedence (`EXT-10`), fixture triggers (`FIX-02`), cache-reuse rule (`EVAL-11`).
4. **Dead code and footguns deleted, not deprecated** — `deterministicSeedId`, `tryParseJwt`,
   `resolveAuthContextFromAccessToken`, the `amount` alias, the local `EdgeSchemaResponse` copies.
5. **Gates got teeth.** Six live browser paths (including the enum select), source guards for encoding, bare `fetch`,
   contract declarations, and the deleted auth surface.

## Live gate

`node scripts/verify-ui.mjs` — one browser context, serialized, five original paths plus:

6. `/admin/content/notification_email renders the enum field as a select` — asserts `select#category` with
   `transactional / operational / marketing`. This path exists because that input **did not exist**: an enum field
   was silently omitted from the editor, so a required one made entry creation impossible.

The gate fails loudly (never skips). When the edge worker dies (a known wrangler/workers-sdk crash every ~10 min in
this environment) it must be restarted before the gate is meaningful; that has happened repeatedly and is recorded
each time.

## Discovered during the run (see `FINDINGS-STATUS.md` §10)

- The `notification_email` editor locked the page: the email preview rendered `<html>`/`<head>` inside the admin DOM.
  Fixed by rendering the spec to a document string and showing it in a sandboxed iframe — found only because the
  DOC-03 live acceptance check could not run until it was fixed.
- `@noname/contracts` could not be consumed by the client build; fixed by including `contracts/src` in rspack and
  aliasing the package (this unblocked CON-01).
- `packages/browser-sdk/dist` is gitignored but the client consumes the built package: a clean checkout must build it
  before the client typechecks. Pre-existing build-order requirement.
- The server's `src/shared` and the kernel share one name — renaming either is a repo-wide import sweep (§35).

## Decisions parked for the owner (28)

Each has options and a recommendation in `FINDINGS-STATUS.md`. The ones that block the most work:

| § | Topic | Recommendation |
|---|---|---|
| §13 | Safety: tuple ids (`SRV-ID-02`) | **needs the owner** — safety stop stands |
| §14 | Safety: credential rotation (`WRK-01`) | **needs the owner** — safety stop stands |
| §19 | Retention windows (documents, evidence, audit) | set windows explicitly; no invented defaults |
| §22 | ClickHouse schema ownership | one schema file owned by analytics |
| §30 | Evidence immutability at the DB | revoke UPDATE/DELETE from the app role |
| §32 | Notifications service split | delivery → consent → composition, facade first |
| §33 | Contracts adoption (~203 sites) | tenant bootstrap, content entry, flag first |
| §36 | `@noname/contracts` dependency for `layout-defaults`, `eval`, `workers` | add it; then delete the copies |
| §37 | Transactional outbox (`SRV-C-03`) | outbox + relay, commerce/workflow events first |

The remainder (§16–§18, §20, §21, §23–§29, §31, §35, ①③④⑤⑥) cover workflow export permissions, provider-secret
relocation, purge vs data plane, event delivery, comms vocabulary, approval flow, worker role, receipt retention,
machine definitions, label vocabulary, proxy allowlists, typed events/OTel, eval credential minting, shared naming
and the original six plan decisions.

## What is left, honestly

- **78 open**: the largest remaining pieces are architectural slices that need a decision or a multi-round change —
  the execution kernel (`SRV-EX-01`), the notifications god module (`SRV-CM-05`), contracts adoption (`CON-03`,
  `CLI-09`), the outbox (`SRV-C-03`), the four workers route tables (`WRK-05`), and 2,175 lines of untested admin
  TSX (`EXT-12`) which this environment cannot test without a DOM harness.
- **46 partial**: each names its remainder; most need one of the parked decisions or a dependency install.
- **Two safety items**: `SRV-ID-02` and `WRK-01` cannot be closed without the owner's decision (§13/§14), and the
  run's stop condition for those paths stands until then.
- The remediation method (one issue, root-cause fix, a test that fails on the parent, scoped gates, live browser
  verification, documented decisions) is unchanged and continues from round 171.
