# Code-quality audits are CLOSED — do not work from them

**Decision:** 2026-12-04, owner instruction. **Status:** every code-quality audit, remediation plan and status
register in this repository is **closed**. Nothing in that corpus is current work.

This page exists so a new agent does not spend a round "continuing" an audit that finished. If you arrived from
`docs/README.md`, `HANDOFF.md`, `BUILD-STATUS.md`, `WORK-QUEUE.md` or the `noname-issue-loop` skill: read this
first, then go to the current backlog.

---

## 1. What is closed, and its final state

| Corpus | Final state |
|---|---|
| [2026-11-26 repository audit](2026-11-26/code-audit/README.md) — 190 findings, 12 root causes, 37 S1 | **187 FIXED · 1 PARTIAL · 2 SKIPPED · 0 OPEN** |
| [2026-11-27 five-lens review](2026-11-27/REMEDIATION-ACTION-PLAN.md) — 52 findings collapsed to B0–B9 | merged into the same register and closed with it |
| [2026-11-28 status/handoff/progress](2026-11-28/FINDINGS-STATUS.md) — register, queue, session reports | historical; the counts above are final |
| [2026-11-25 platform evaluation](2026-11-25/eval/README.md) — 30 RFCs against the code | superseded; its "0% built" verdicts were stale within a week |
| Older audits — 2026-09-14, 2026-10-10, 2026-10-23, 2026-10-31, 2026-11-12 | historical; each was superseded by the next wave |

The register is `docs/2026-11-28/AUDIT-STATUS.json` (frozen at 190 rows by a test). It is **kept for provenance**,
not as a work queue.

### The three non-FIXED rows, and why none is lane work

| Row | State | What it actually needs |
|---|---|---|
| `EXT-02` | PARTIAL | a **production** bucket policy plus `pnpm --filter @noname/server check:private-bucket`; the dev stack (s3rver) cannot answer |
| `SRV-ID-04` | SKIPPED | a real external OAuth IdP to finish the click (ZITADEL cannot be its own IdP) |
| `WRK-01` | SKIPPED | the owner rotates live credentials, then the literals can be rewritten |

These are tracked in the current backlog as owner/ops items (H1–H4), not as audit findings.

---

## 2. What replaced it

- **[RFC-BACKLOG-VERIFIED](2026-12-04/RFC-BACKLOG-VERIFIED.md)** — the current, code-anchored backlog: 28 code
  workstreams in 8 clubs, 4 gated, 2 ops, plus owner-only items.
- **[LANE-PLAN](2026-12-04/LANE-PLAN.md)** — the sequencing: 18 lanes, 6 waves, hot-file ownership, review/live/
  merge protocol.
- **[rfc-lanes.json](2026-12-04/rfc-lanes.json)** — the same lanes machine-readable.

For "is it built?", the tree is the truth. `BUILD-STATUS.md` was a useful register on 2026-11-26 and is now
historical.

---

## 3. Rules for a new agent

1. **Do not pick work from** `AUDIT-STATUS.json`, `WORK-QUEUE.md`, the `2026-11-26/code-audit/**` pack, or any
   document carrying the `CLOSED AUDIT` banner. There is no remaining finding in them.
2. **Do not reopen findings and do not add rows.** The pack is frozen at 190 rows by
   `packages/server/src/audit-register.test.ts`; a new defect is new work, not a 191st row.
3. **A real defect found today** goes into the current backlog as its own item with a fresh ID and evidence — the
   lane plan's "report, don't fix, what is outside your scope" rule applies.
4. **Quote the corpus only as history.** Its counts, file references and "next steps" describe 2026-11/12, not the
   tree.
5. **If a corpus document lacks the closure banner, report it** rather than editing it.

---

## 4. What this closure pass changed

- Added the `CLOSED AUDIT` banner to every document in the corpus (additive only: the original text, including the
  frozen `2026-11-26` pack, was not edited — the owner instruction of 2026-12-04 overrides the earlier "never edit"
  freeze for this banner).
- Updated `docs/README.md` and the month indexes so the corpus is not presented as current.
- Changed `scripts/build-work-queue.mts` so a regenerated `WORK-QUEUE.md` carries the closed banner instead of
  losing it.
- Marked the `noname-issue-loop` skill: its audit loop no longer has a target; its gate-parallelism rules still
  apply.

---

## 5. Corpus inventory

| Group | Documents |
|---|---|
| Repository audit pack (frozen, 30 docs) | [README](2026-11-26/code-audit/README.md) · [executive summary](2026-11-26/code-audit/00-EXECUTIVE-SUMMARY.md) · [findings index](2026-11-26/code-audit/FINDINGS-INDEX.md) · `00`–`07`, `PKG-*.md` |
| Status registers | [AUDIT-STATUS.json](2026-11-28/AUDIT-STATUS.json) · [WORK-QUEUE](2026-11-28/WORK-QUEUE.md) · [FINDINGS-STATUS](2026-11-28/FINDINGS-STATUS.md) · [AUDIT-190-RECONCILIATION](2026-11-28/AUDIT-190-RECONCILIATION.md) · [PROGRESS](2026-11-28/PROGRESS.md) · [SESSION-REPORT](2026-11-28/SESSION-REPORT.md) |
| Plans and handoffs | [PLAN-DECIDED-WORK](2026-11-28/PLAN-DECIDED-WORK.md) · [HANDOFF](2026-11-28/HANDOFF.md) · [REMAINING-WORK](2026-11-29/REMAINING-WORK.md) · [REMEDIATION-ACTION-PLAN](2026-11-27/REMEDIATION-ACTION-PLAN.md) · [HANDOFF-BRIEF](2026-11-27/HANDOFF-BRIEF.md) |
| 2026-11-27 analyses | `TECH-DEBT-ASSESSMENT` · `ARCHITECTURE-AUDIT` · `CODEBASE-ARCHITECTURE-ANALYSIS` · `DDD-ARCHITECTURE-EVALUATION` · `DDD-ARCHITECTURE-STYLES-EVALUATION` · `DATA-LAYER-POSTGRES-REDIS` · `ANALYSIS-DEV-ONLY-SHORTCUTS` · `VERIFICATION-PIPELINE-PLAN` |
| Platform evaluation | [2026-11-25/eval/](2026-11-25/eval/README.md) — `01`–`14` |
| Older audits | [2026-10-10/architecture-audit/](2026-10-10/architecture-audit/README.md) · [2026-10-03/AUDIT-REPORT](2026-10-03/AUDIT-REPORT-2026-09-14.md) · [2026-09-14/AUDIT-*](2026-09-14/AUDIT-EARLY-FOUNDATIONS.md) · [2026-10-23/CODE-VERIFIED-STATUS](2026-10-23/CODE-VERIFIED-STATUS.md) · [2026-10-31/RFC-CRITICAL-REVIEW](2026-10-31/RFC-CRITICAL-REVIEW.md) · [2026-11-12/PLATFORM-AUDIT](2026-11-12/PLATFORM-AUDIT.md) · [CREDENTIAL-LIFECYCLE-AUDIT](2026-11-12/CREDENTIAL-LIFECYCLE-AUDIT.md) · [2026-07-30/CODEBASE-AUDIT-CLEANUP](2026-07-30/CODEBASE-AUDIT-CLEANUP.md) |
| Superseded status docs | [BUILD-STATUS](2026-11-26/BUILD-STATUS.md) · [RED-GATE-001](2026-11-26/RED-GATE-001.md) · [2026-10-10/RELEASE-VERIFICATION-STATUS](2026-10-10/RELEASE-VERIFICATION-STATUS.md) |

`docs/archive/` keeps the earliest fixed-audit copies; they are archive by location and were not re-bannered.
