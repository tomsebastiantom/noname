> **CLOSED AUDIT — deprecated 2026-12-04.** This document belongs to the code-quality audit programme, now closed.
> Do not pick work from it, do not reopen findings, and do not treat its status as current.
> Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.

---

# Repository-wide architecture, code-smell and DDD audit — 2026-11-26

> **Status 2026-12-04 — CLOSED.** The 190 findings were worked through in a separate live register and closed at
> **187 FIXED / 1 PARTIAL / 2 SKIPPED / 0 OPEN**. This pack stays frozen at 190 rows for provenance; the register
> is `docs/2026-11-28/AUDIT-STATUS.json`. Do not infer status from this document and do not reopen a finding here.
> Closure record: [docs/AUDITS-CLOSED.md](../../AUDITS-CLOSED.md).

**Goal:** every package in the workspace analysed for bad architecture patterns, code smells, DDD
conformance (server) and long-term scalability; each finding traced to a **root cause**, each root cause
given a **holistic fix**, and each fix checked against how mature open-source systems solve the same
structural problem. **Analysis only — no source code was changed.**

**Status: complete.** 36 documents, **190 findings** (S1 37 · S2 94 · S3 54 · S4 5), reduced to **12
systemic mechanisms**. Every relative link in this folder resolves (1,439 checked mechanically); every
finding carries a `path:line` citation, or sits in its document's *Not verified* section. 23 findings were
re-read against source by the lead, and the two counts that were wrong were corrected in place — see
[`07-VERIFICATION-LOG.md`](07-VERIFICATION-LOG.md).

Read in this order:

1. [`00-EXECUTIVE-SUMMARY.md`](00-EXECUTIVE-SUMMARY.md) — the verdict, the ten that matter, and the first
   four hours of work.
2. [`02-SYSTEMIC-ROOT-CAUSES.md`](02-SYSTEMIC-ROOT-CAUSES.md) — the twelve mechanisms. Fix here, not at
   the symptom.
3. [`06-REMEDIATION-PLAN.md`](06-REMEDIATION-PLAN.md) — sequenced phases, each with a gate.
4. The package document for whatever you are about to change.

## Method

- Static analysis of the tracked tree (`git ls-files`): **1,289** TypeScript files, **137,846** lines,
  65 tables, 29 migrations.
- The server (76k lines, 26 domains) is split into **six** area documents; every other package has one
  document (client and two server areas needed a `part2` to stay under the size cap).
- Rules for evidence, severity, root-cause discipline and the document template:
  [`01-SEVERITY-RUBRIC-AND-TAXONOMY.md`](01-SEVERITY-RUBRIC-AND-TAXONOMY.md).
- Findings are grouped by **root cause**, not by file. Package documents list instances; the systemic
  document names the mechanism and the single fix.
- Runtime behaviour that was not exercised is labelled `static-only`. No load test, no build, no exploit
  was run.
- Prior art in this repository was treated as evidence, not truth: the 2026-10-10 architecture audit, the
  2026-11-26 client analyses and the boundary records were re-checked against code.

### Two measurements were corrected during review

Both corrections are recorded in place rather than silently fixed, and both are the reason Phase 1 of the
plan requires `scripts/audit/` to reproduce every count:

1. "245 of 542 files with encoding corruption" was a PowerShell default-encoding artifact; the real count
   is **5 files** — corrected in [`PKG-server-01-composition.md`](PKG-server-01-composition.md) (`SRV-C-12`).
2. "509 route registrations" counted unrelated `.get(`/`.delete(` calls; the real figure is **~300**
   (278 strict / 297 broad) — corrected in [`02-SYSTEMIC-ROOT-CAUSES.md`](02-SYSTEMIC-ROOT-CAUSES.md) (`RC-7`).

## Cross-cutting documents

| # | Document | What it answers |
|---|---|---|
| 00 | [Executive summary](00-EXECUTIVE-SUMMARY.md) | What is wrong, how bad, what to do first |
| 01 | [Rubric & taxonomy](01-SEVERITY-RUBRIC-AND-TAXONOMY.md) | How findings were judged, counted and written |
| 02 | [Systemic root causes](02-SYSTEMIC-ROOT-CAUSES.md) | The twelve generator mechanisms, each with one fix |
| 03 | [DDD conformance — server](03-DDD-CONFORMANCE-SERVER.md) | Bounded contexts, aggregates, invariants, events, target model |
| 04 | [Scalability & long-term risk](04-SCALABILITY-LONGTERM.md) | Twelve walls at 10×/100×, races, cost drivers |
| 05 | [OSS reference patterns](05-OSS-REFERENCE-PATTERNS.md) | How mature projects solve each class, and what not to copy |
| 06 | [Remediation plan](06-REMEDIATION-PLAN.md) | Phases, gates, effort, S1→phase map, schedule |
| 07 | [Verification log](07-VERIFICATION-LOG.md) | What the lead re-checked in source, the two corrected counts, and what rests on an unexercised fact |
| — | [Findings index](FINDINGS-INDEX.md) | All 190 findings in one table, with a tick box per row |

## Package documents

| Package | Document | Findings | S1 | S2 | S3 | S4 |
|---|---|---|---|---|---|---|
| `server` — composition, shared, cross-domain | [PKG-server-01](PKG-server-01-composition.md) ([part 2](PKG-server-01-composition-part2.md)) | 12 | 2 | 4 | 5 | 1 |
| `server` — identity & tenancy | [PKG-server-02](PKG-server-02-identity-tenancy.md) | 11 | 3 | 6 | 2 | 0 |
| `server` — content & experience | [PKG-server-03](PKG-server-03-content-experience.md) ([part 2](PKG-server-03-content-experience-part2.md)) | 12 | 3 | 8 | 1 | 0 |
| `server` — comms & integrations | [PKG-server-04](PKG-server-04-comms-integrations.md) | 12 | 4 | 5 | 3 | 0 |
| `server` — execution (workflows, machines, agent) | [PKG-server-05](PKG-server-05-execution.md) | 12 | 3 | 7 | 2 | 0 |
| `server` — data, analytics, release, eval | [PKG-server-06](PKG-server-06-data-and-release.md) ([part 2](PKG-server-06-data-and-release-part2.md)) | 12 | 4 | 6 | 2 | 0 |
| `client` | [PKG-client](PKG-client.md) ([part 2](PKG-client-part2.md)) | 10 | 1 | 8 | 1 | 0 |
| `catalog` | [PKG-catalog](PKG-catalog.md) | 9 | 2 | 3 | 4 | 0 |
| `extensions` | [PKG-extensions](PKG-extensions.md) | 12 | 2 | 6 | 4 | 0 |
| `verticals` | [PKG-verticals](PKG-verticals.md) | 9 | 2 | 5 | 2 | 0 |
| `eval` | [PKG-eval](PKG-eval.md) | 11 | 2 | 8 | 1 | 0 |
| `workers` | [PKG-workers](PKG-workers.md) | 10 | 3 | 4 | 3 | 0 |
| `browser-sdk` | [PKG-browser-sdk](PKG-browser-sdk.md) | 10 | 2 | 6 | 2 | 0 |
| `auth` | [PKG-auth](PKG-auth.md) | 8 | 1 | 3 | 4 | 0 |
| `contracts` | [PKG-contracts](PKG-contracts.md) | 6 | 1 | 2 | 3 | 0 |
| `documents` | [PKG-documents](PKG-documents.md) | 6 | 1 | 3 | 1 | 1 |
| `layout-defaults` | [PKG-layout-defaults](PKG-layout-defaults.md) | 6 | 1 | 3 | 2 | 0 |
| `seeding` | [PKG-seeding](PKG-seeding.md) | 6 | 0 | 3 | 3 | 0 |
| `shared` | [PKG-shared](PKG-shared.md) | 5 | 0 | 2 | 3 | 0 |
| `signing` | [PKG-signing](PKG-signing.md) | 4 | 0 | 1 | 2 | 1 |
| `fixtures` | [PKG-fixtures](PKG-fixtures.md) | 4 | 0 | 1 | 2 | 1 |
| `cli` | [PKG-cli](PKG-cli.md) | 3 | 0 | 0 | 2 | 1 |
| **Total** |  | **190** | **37** | **94** | **54** | **5** |

## Relationship to earlier audits in this repository

| Earlier document | Status after this audit |
|---|---|
| [`docs/2026-10-10/architecture-audit/`](../../2026-10-10/architecture-audit/README.md) | Package layering, decisions and the security items are re-checked here. Still valid: package conformance, missing CI, the raw-`fetch`-outside-adapters pattern. Resolved: `.dev.vars` is no longer tracked — but the secret **value** is still in `docs/2026-07-13/AUTH.md:72,81` and was never rotated (`WRK-01`). |
| [`docs/2026-11-26/ANALYSIS-CLIENT-COMMON-PATTERNS.md`](../ANALYSIS-CLIENT-COMMON-PATTERNS.md) | Adopted as the client *code-smell* base (classes C1–C5) and not re-derived; `PKG-client.md` adds the architecture layer above it. |
| [`docs/2026-11-26/ANALYSIS-APP-PAGE-LOADER.md`](../ANALYSIS-APP-PAGE-LOADER.md) | Adopted by `PKG-client.md` (loader = C1+C3). |
| [`docs/2026-11-14/DOMAIN-BOUNDARIES.md`](../../2026-11-14/DOMAIN-BOUNDARIES.md) | Adopted as the intended boundary record; [03](03-DDD-CONFORMANCE-SERVER.md) measures the code against it and finds `integrations`/`notifications` drifting (`SRV-CM-12`). |
| [`docs/2026-11-26/RFC-CLEANUP-001-DUPLICATES.md`](../RFC-CLEANUP-001-DUPLICATES.md) | Its §9 rule ("a type that crosses HTTP has one home, written as a schema") is upheld; `CON-01` shows the schema it added is never *executed* on the client. |
| [`docs/2026-11-26/ANALYSIS-WORKFLOW-SCALE.md`](../ANALYSIS-WORKFLOW-SCALE.md) | Its claim/mark-drain fix is verified in code; `SRV-EX-04/07` show the per-run timeout still does not abort and the batch size moved into a caller. |

## Limits of this audit

- No exploit, no load test, no build, no migration were run. Every claim that needs execution says
  `static-only` and names the one-step check that would settle it.
- Every package document has a **Not verified** section; they are part of the deliverable, not a footnote.
- Findings are about mechanisms, so a fix that removes an instance and leaves the mechanism is not done.
  Each mechanism has a definition of done in [06 §14](06-REMEDIATION-PLAN.md).
