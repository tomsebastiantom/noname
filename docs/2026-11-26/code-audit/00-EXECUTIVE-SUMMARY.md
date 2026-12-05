> **CLOSED AUDIT — deprecated 2026-12-04.** This document belongs to the code-quality audit programme, now closed.
> Do not pick work from it, do not reopen findings, and do not treat its status as current.
> Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.

---

# Executive summary — repository-wide architecture, code-smell and DDD audit

> **Date:** 2026-11-26 · **Scope:** all 17 workspace packages + the server's 26 domains
> **Status:** analysis only. **No source, test, config or SQL file was changed** — the audit wrote 30
> documents under `docs/2026-11-26/code-audit/` and nothing else.
> Method and rules: [01-SEVERITY-RUBRIC-AND-TAXONOMY.md](01-SEVERITY-RUBRIC-AND-TAXONOMY.md).

---

## 1. Verdict

This is a **well-factored modular monolith with an anemic domain model and no enforcement**.

The good part is real: 26 domains, each with ports and adapters; a composition root that wires them; a
real error taxonomy (under-used); tenant columns on 60 of 65 tables; fail-closed authorization on the Keto
adapter; per-step workflow checkpointing; a capability idempotency model that is actually correct. Nothing
here argues for a rewrite, a microservice split, or a new framework.

The problem is that **most guarantees are declarations rather than mechanisms**. A permission is a key with
no tenant; a webhook port implies "authenticated" and four of seven providers skip verification when a
secret is unset; `human_approval` is a label nothing reads; an audit chain is written and never verified; a
report dataset declares a permission nobody checks; an aggregate's status is a bare `text` column with ten
free-form writers. Each of those is a *missing enforcement point*, not a missing feature — which is why one
primitive often deletes a dozen findings.

And the codebase has **no CI**, so every one of those conventions has drifted exactly as far as nobody was
looking. That is the meta-finding: the repository documents its rules well (skills, RFCs, boundary records)
and enforces almost none of them mechanically.

**190 findings → 12 mechanisms.** Fix the mechanisms; the findings collapse.

---

## 2. Numbers

| Measure | Value |
|---|---|
| Findings | **190** — S1 **37**, S2 **94**, S3 **54**, S4 **5** |
| Systemic root causes | **12** ([02](02-SYSTEMIC-ROOT-CAUSES.md)) |
| Documents | 36 (this file, 7 cross-cutting, 26 package documents across 23 packages, an index) |
| Code inspected | 1,289 tracked TS files, 137,846 lines, 65 tables, 29 migrations |
| Verified defects with user-visible effect | 9 (see §5) |
| Findings re-read against source by the lead | 23 ([07](07-VERIFICATION-LOG.md)) |

Severity is about consequence, not ugliness: **S1 = exploitable, silently wrong, or a hard wall before
~10× load**; S4 = cosmetic. A 900-line file of pure functions can be S4; a 40-line duplicated auth check is
S1.

---

## 3. The ten that matter

Ranked by (consequence × cheapness). IDs link to the package document that carries the evidence.

| # | Finding | Why it is on this list | Fix size |
|---|---|---|---|
| 1 | **The live edge secret is committed and was never rotated** — `Mpaf…` is in `docs/2026-07-13/AUTH.md:72,81`, in git history, and is the same value in the local `.env` and `packages/workers/.dev.vars` (`WRK-01`) | It signs `x-org-id`/`x-user-id`/`x-role`. Whoever has the repository can forge any identity the API trusts. | **minutes** (rotate + scrub) |
| 2 | **Authorization checks a permission, never a tenant** — 51 route sites resolve the target org from the path, **0** compare it to the caller; permissions are platform-wide (`SRV-ID-01/02/03`, `WRK-02`, `AUTH-02`) | A tenant-A admin can act on tenant B's teams, collections, login config and staff roles. | 2–4 days |
| 3 | **Secrets resolve to literal fallbacks** — `PREVIEW_SESSION_SECRET ?? AUTH_SECRET ?? "dev-preview-session-secret-do-not-use-in-production"` (and the same in `reports/token.ts`); neither var is in `.env.example` (`SRV-CX-01`) | An anonymous visitor can forge a preview cookie for any org and read staging content; report links are forgeable the same way. | **1 hour** |
| 4 | **Four of seven provider webhooks fail open** — `if (publicKey) { verify }` (`SRV-CM-01`) | Unauthenticated writes into suppression/consent state, i.e. attacker-controlled email suppression for a tenant. | hours |
| 5 | **Third-party code runs in the platform origin** — module-federation remotes from a tenant-supplied URL, no SRI/signature, no CSP, bearer token in `sessionStorage` (`EXT-01/02`, `CLI-03`) | A malicious pack is full session takeover for the tenant's visitors *and* admins. This is the largest design decision in the audit. | 1–2 weeks (or "verify + CSP" first) |
| 6 | **There is no execution kernel** — five run records, no shared abstraction; `withTimeout` never aborts so a "timed out" advance keeps firing effects while a lease hands the run to a second worker (`SRV-EX-01/04`, `VER-02`) | Double sends and double refunds are a matter of timing, and the refund path already moves money before committing. | 1.5–2 weeks |
| 7 | **Row-then-queue is not an outbox** — a crash between commit and enqueue leaves a `queued` row that never sends and cannot be retried (`SRV-CM-03`, `SRV-C-02/03`) | Silent loss of customer email, and silent duplication of events (each subscriber runs once per replica). | 3–5 days |
| 8 | **No aggregate owns its status** — delivery status has 10 writers and 9 are unguarded; a published layout is edited in place; `provisioningState` defaults to `ready`; tenant lifecycle has 5 writers (`SRV-CM-02`, `SRV-CX-03`, `SRV-ID-06`) | Every one of these is a "how did that state get like that?" bug waiting for a customer. | 1–2 days per aggregate |
| 9 | **The storefront read path recomputes and writes on GET** — 9–13 SQL round trips per render, no cache, one `INSERT` per active flag per request, analytics awaited (`SRV-CX-04/05`, `SRV-DO-01/02`) | This is the 10× wall: adding replicas multiplies database load and duplicate writes. | 1–2 weeks |
| 10 | **No CI, and one contract for ~300 routes** — 37 S1s drifted because nothing checks; the client re-declares 31 payload types, the catalogue re-declares 21 prop types, `@noname/contracts` holds one endpoint (`RC-12`, `RC-7`, `CON-01`, `CLI-09`, `CAT-02`) | This is the reason the other nine exist and will recur. | 0.5 day for CI; contracts incremental |

**Two of these are exploitable today (1 and 3), and one more is one env var away (4).** They are Phase 0 in
[06-REMEDIATION-PLAN.md](06-REMEDIATION-PLAN.md) and together they are less than a day's work.

---

## 4. Per-package scorecard

Counts by severity; each row links to its document. "S1" is not a judgement of the package's quality —
`@noname/shared` (158 lines, 0 S1) and `@noname/server` (76k lines, 18 S1) are not comparable units.

| Package | Findings | S1 | S2 | The one thing to know |
|---|---|---|---|---|
| [`server` composition/shared](PKG-server-01-composition.md) | 12 | 2 | 4 | `bootstrap.ts` is an 851-line composition root that also does IdP `fetch` and other domains' `db.delete`; the event bus delivers once **per replica** |
| [`server` identity/tenancy](PKG-server-02-identity-tenancy.md) | 11 | 3 | 6 | Permissions are tenant-agnostic; the acting org is re-derived per handler |
| [`server` content/experience](PKG-server-03-content-experience.md) | 12 | 3 | 8 | No draft/published separation; the storefront GET writes; preview secret has a literal fallback |
| [`server` comms/integrations](PKG-server-04-comms-integrations.md) | 12 | 4 | 5 | Webhooks fail open; delivery status has 10 writers; no outbox |
| [`server` execution](PKG-server-05-execution.md) | 12 | 3 | 7 | Six entry points, five run records, no kernel; timeout does not abort |
| [`server` data/release](PKG-server-06-data-and-release.md) | 12 | 4 | 6 | Audit chain never verified; report permission never read; migrations not online |
| [`client`](PKG-client.md) | 10 | 1 | 8 | Remote code in origin; the 29-entry route table is the real composition root; the test gate cannot see this package |
| [`catalog`](PKG-catalog.md) | 9 | 2 | 3 | Nothing validates props where layouts are written; the schema is not the type source |
| [`extensions`](PKG-extensions.md) | 12 | 2 | 6 | No extension host; pack integrity never verified; install state is one Redis blob with two writers |
| [`verticals`](PKG-verticals.md) | 9 | 2 | 5 | The delete test fails (6 server files hardcode commerce); order lifecycle duplicated; refund before commit |
| [`eval`](PKG-eval.md) | 11 | 2 | 8 | A sweep run can become a tenant's release verdict; a check has no deadline |
| [`workers`](PKG-workers.md) | 10 | 3 | 4 | The committed secret; the edge signs a caller-chosen org; unbounded bot cache |
| [`browser-sdk`](PKG-browser-sdk.md) | 10 | 2 | 6 | Redaction is per-module and two modules send raw URLs; consent switches are declarative only |
| [`auth`](PKG-auth.md) | 8 | 1 | 3 | `admin` = "all permissions minus a hand-maintained blocklist", so new permissions grant by default |
| [`contracts`](PKG-contracts.md) | 6 | 1 | 2 | The zod contract never runs on the client (every response is cast) |
| [`documents`](PKG-documents.md) | 6 | 1 | 3 | No schema version: a field rename makes existing entries unwritable |
| [`layout-defaults`](PKG-layout-defaults.md) | 6 | 1 | 3 | A last-wins spread discards the login page's provider list — it has never worked |
| [`seeding`](PKG-seeding.md) | 6 | 0 | 3 | `dryRun` is declared twice and read 0 times; a re-run rotates the live publishable key |
| [`shared`](PKG-shared.md) | 5 | 0 | 2 | A real 158-line kernel; the name collides with `server/src/shared` (73 files) |
| [`signing`](PKG-signing.md) | 4 | 0 | 1 | Clean: one canonicalizer, and no cross-side divergence today |
| [`fixtures`](PKG-fixtures.md) | 4 | 0 | 1 | Not test-only — seeding imports it in production |
| [`cli`](PKG-cli.md) | 3 | 0 | 0 | Duplicates `scripts/*`; low stakes |

Cross-cutting: [DDD conformance](03-DDD-CONFORMANCE-SERVER.md) · [scalability](04-SCALABILITY-LONGTERM.md) ·
[OSS patterns](05-OSS-REFERENCE-PATTERNS.md) · [root causes](02-SYSTEMIC-ROOT-CAUSES.md) ·
[plan](06-REMEDIATION-PLAN.md).

---

## 5. Verified defects (not smells — things that are visibly wrong)

These nine have a user-, operator- or customer-visible effect, and each is cited in its package doc:

1. The login page's provider list is silently discarded by a spread — the Google button has never rendered
   (`LAY-03`).
2. A refunded order 404s on `orders.get` and vanishes from the only order list, because the capability's
   state list has 3 of the machine's 9 states (`VER-01`).
3. A refund calls the provider before committing the decision, with an idempotency key derived from a
   mutable revision (`VER-02`).
4. SendGrid webhook batches lose all but the first event (`SRV-CM-04`).
5. A timed-out workflow advance keeps executing and can be double-advanced by a lease reclaim (`SRV-EX-04`).
6. An unverified `x-noname-assertion` header throws outside its `try` and returns 500 instead of 401
   (`AUTH-04`).
7. A nightly eval sweep can become a tenant's release verdict (no mode filter on the read) (`EVAL-10`).
8. Report export returns form-submission PII to a caller holding only `REPORTS_EXPORT`, because the
   dataset's declared permission is never read (`SRV-DO-05`).
9. A preview cookie can be forged for any org with the literal fallback secret (`SRV-CX-01`).

---

## 6. What is genuinely good (protect it in every fix)

1. **Ports and adapters are real** in every domain — this is why most findings are "a missing rule", not
   "unmaintainable spaghetti".
2. **Keto authorization fails closed** (`check()` throws on any non-2xx) while four webhook verifiers fail
   open. Copy the former, delete the latter.
3. **Capability idempotency** (claim → complete → durable outcome) is the one execution model that is
   correct. It is the template for the other four.
4. **Workflow per-step checkpoint + stable effect key** — keep the shape when adding the ledger.
5. **Tenant column discipline**: 60 of 65 tables carry `org_id`; only 6 lack an `org_id`-leading index.
   Better than most codebases this size.
6. **The client already has four working seams** (HTTP wrapper, submit state, catalog state, permission
   hook). They are missing one capability each, not a rewrite.
7. **The boundary records and RFCs are unusually good** — this audit could measure intent against code
   because someone wrote the intent down.

---

## 7. What to do

| When | Do | Why |
|---|---|---|
| **Today** | Rotate the edge secret; delete the two literal secret fallbacks; make the four webhook verifiers mandatory | ~4 hours; closes three S1s |
| **This week** | Add CI; add the five architecture tests (they fail today); bind the acting org to the target org | the two changes that stop the recurrence |
| **This month** | Delivery + Layout aggregates; the outbox for notifications; contracts for `flags` and `audiences` | removes 12 S1/S2 instances and starts the pattern |
| **This quarter** | Execution kernel; `RenderModel` read path; composition `defineDomain`; extension trust decision | the four structural walls |

Full sequence, gates and effort: [06-REMEDIATION-PLAN.md](06-REMEDIATION-PLAN.md).

---

## 8. Method, confidence, and corrections

- **Static analysis only.** No load test, no runtime exercise. Anything that would require running the
  system is labelled `static-only` in the package docs.
- **Evidence bar:** every finding has a `path:line` citation and a counted measurement, or it is filed under
  "Not verified" in its document. Counts state their command.
- **Prior art cross-checked, not trusted:** the 2026-10-10 architecture audit, the 2026-11-26 client
  analyses and the boundary records were read and then verified against code. Where they were stale
  (e.g. the `.dev.vars` claim) the current state is stated.
- **Two measurements in this audit were corrected during review**, and both corrections are recorded in the
  documents rather than silently fixed:
  1. "245 of 542 files with encoding corruption" was a PowerShell default-encoding artifact; the real count
     is **5 files** (`SRV-C-12`, corrected in place with the re-measurement method);
  2. "509 route registrations" counted unrelated `.get(`/`.delete(` calls; the real figure is **~300**
     (278 strict / 297 broad) (`RC-7`, corrected in place).
  This is why Phase 1 of the plan requires `scripts/audit/` to reproduce every count.
- **What was not done:** no S1 was exploited; no test was run; no build was produced. The package docs
  carry a "Not verified" section each — 23 of them, and they are part of the deliverable.
