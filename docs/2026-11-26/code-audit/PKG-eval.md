> **CLOSED AUDIT — deprecated 2026-12-04.** This document belongs to the code-quality audit programme, now closed.
> Do not pick work from it, do not reopen findings, and do not treat its status as current.
> Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.

---

# @noname/eval — audit

> **Scope:** **20 non-test files, 3,383 lines**, plus **23 test files, 2,563 lines** — 43 files, 5,946 lines, measured with
> `Get-ChildItem packages/eval/src -Recurse -Filter *.ts` + `(Get-Content -Encoding UTF8).Count`. Audited as one seam with
> `packages/server/src/domains/eval/**` (8 files, 734 lines), its wiring (`bootstrap.ts:964-970`) and its CLI surface
> `packages/cli/src/commands/eval.ts` (346 lines). **Date:** 2026-11-26. **Status:** analysis only; no code changed.
> Read with: [rubric](01-SEVERITY-RUBRIC-AND-TAXONOMY.md) · [root causes](02-SYSTEMIC-ROOT-CAUSES.md) (not written yet; local
> `RC-E*` IDs are defined here; RC-E1 and RC-E2 are systemic candidates).

## 1. Contract — what this package is for

**It is the product's eval service core — three things at once** (that is `EVAL-08`): (1) **catalogue + runner** — `evaluate()` /
`evaluateChecks()` over **16 checks emitting 20 result ids** in 6 families (`../../../packages/eval/src/registry.ts:17-24`,
`index.ts:71-172`) with 3 observer ports; (2) **reuse layer** — run/check keys, route hashes, sampling (`cache.ts:49-111`,
`route-hashes.ts:97-112`, `sampling.ts:10-30`); (3) **tenant machine identity** — Vault AppRole/Kubernetes login + ZITADEL
RFC-7523 exchange (`vault-auth.ts:70-171`, `service-account.ts:45-147`), 324 of 3,383 lines (9.6%), 10 of 36 exports.

**Entry points:** library `packages/eval/src/index.ts` (36 named exports); CLI `noname eval`
(`../../../packages/cli/src/commands/eval.ts:123`); API `/api/eval/{context,record,runs,results,checks,reuse}`
(`../../../packages/server/src/domains/eval/api.ts:84-239`); worker (`worker.ts:15-30`). **Importers — 3 packages:** `@noname/cli`
(`eval.ts:8-20`), server `domains/eval` (`job.ts:3-18`), server `tenant-registry` provisioning (`zitadel.ts:1`, not eval work).

**Q2 — execution model.** Two paths: the CLI runs the catalogue in the caller's process (dev/gate); the server enqueues
`{eval-runs}` and the worker runs the same catalogue in-process, **sequentially** (`index.ts:97`), browsers via `chromium.connect()`
to an external fleet (`observers/browser.ts:29-33`). No in-API inline tier 2; **no agent adapter** (0 matches for
`read_rendered_page`). Timeouts: Playwright navigation only (`observers/browser.ts:25,58`) — **no** HTTP timeout, **no** run/job
deadline. Retries: per-check retry-once (`index.ts:113-121`), **no** job attempts/backoff. Concurrency: sequential in-run,
`EVAL_WORKER_CONCURRENCY` default **1** (`worker.ts:23`), no queue cap → `EVAL-02`, `EVAL-06`.

**Q5 — grading.** **No LLM judge** (no model client: 0 matches for `openai|anthropic|@ai-sdk|generateText|temperature`; `B7` dropped by decision,
`../2026-11-12/DECISIONS-B7-D9-E20.md:13-24`). Every result is a deterministic comparison over an observation, so a verdict is a
pure function of (expected, actual); only the browser is non-deterministic, which is why E6's retry/flake accounting exists. The
grading contract is sound; the **verdict** is not (`EVAL-01`).

**Q9 — dependency direction.** `package.json:15-20` depends on `@noname/{auth,catalog}`, `axe-core`, `playwright-core`; **no
`@noname/server`**, 0 imports of it. No cycle. The inversion is at runtime: eval's credential code is imported *by* server
provisioning (`EVAL-08`), and eval's worker starts inside a server domain factory — recorded server-side as `SRV-DO-12`.

**Must never:** decide release policy (it says so, correctly, `types.ts:1-13`), import a server domain/Drizzle/Hono (it does not),
or own identity (it does). **Q4 — tests:** 134 `it(`/`test(` in 23 files; every check test drives a hand-written
`BrowserObserver`/`EvalClient` double — **0 tests touch network, browser, Redis or a model**.

## 2. Findings

| ID | Sev | Class | Smell | Evidence | Root cause |
|---|---|---|---|---|---|
| `EVAL-01` | S2 | DDD | Boolean-blindness (a verdict is one boolean) | `../../../packages/eval/src/index.ts:159` | RC-E1 |
| `EVAL-02` | S1 | OPS/SCALE | Missing primitive (no deadline or budget) | `../../../packages/server/src/domains/eval/worker.ts:22-25` | RC-E2 |
| `EVAL-03` | S2 | AX | Leaky abstraction (no Observation seam) | `../../../packages/eval/src/checks/browser.ts:37` | RC-E3 |
| `EVAL-04` | S2 | AX | Duplicated source of truth (cache identity ≠ assertion) | `../../../packages/eval/src/index.ts:49-59` | RC-E4 |
| `EVAL-05` | S2 | SCALE | Hidden cap (coverage never asserted) | `../../../packages/eval/src/checks/routes.ts:97` | RC-E5 |
| `EVAL-06` | S2 | OPS | Inconsistent error taxonomy | `../../../packages/eval/src/checks/routes.ts:230-237` | RC-E6 |
| `EVAL-07` | S2 | DX | Duplicated source of truth (run envelope ×4) | `../../../packages/server/src/domains/eval/gate.ts:25` | RC-E7 |
| `EVAL-08` | S2 | AX | God module (identity inside a measurement package) | `../../../packages/server/src/domains/tenant-registry/provisioning/adapters/zitadel.ts:1` | RC-E8 |
| `EVAL-09` | S2 | SEC | Convention over enforcement (cache trusts its writers) | `../../../packages/server/src/domains/eval/api.ts:212-228` | RC-E9 |
| `EVAL-10` | S1 | OPS | Ambiguous ownership (a policy row is the only run history) | `../../../packages/server/src/domains/eval/job.ts:55-62` | RC-E10 |
| `EVAL-11` | S3 | SM/DX | Duplicated code (CLI re-runs the worker's orchestration) | `../../../packages/cli/src/commands/eval.ts:181-232` | RC-E11 |

**11 findings — 2 × S1, 8 × S2, 1 × S3.** RC-E1 ("a boolean where a verdict is needed") and RC-E2 ("an unbounded await in a shared process") are systemic candidates: both reproduce outside this package.

## 3. Findings in detail

### `EVAL-01` — `passed` is one boolean for a three-valued verdict
- **Symptom:** a run whose required checks never ran reports `passed: true`, exits `0`, prints "passed", and records `decision: "pass"` in the audit log. The correct verdict is re-derived **again** in another package, from a different field — so the same run has two verdicts computed by two modules.
- **Evidence:** `../../../packages/eval/src/index.ts:159` — `const passed = !adjusted.some((check) => check.status === "fail" && check.level === "error");`, while `:155` counts `unverified` and nothing acts on it. Sinks: `../../../packages/server/src/domains/eval/gate.ts:43` — `const decision = input.result.passed ? "pass" : "blocked";`; CLI exit code `../../../packages/cli/src/commands/eval.ts:345` — `result.passed ? 0 : 1`. `../../../packages/eval/src/registry.test.ts:187-189` asserts `passed: true` beside `counts.skip === 10`, of which **7 are `error`-level** (`checks/browser.ts:34-35,111-113,192-194,253-255,306-308,396-401`, `checks/actions.ts:271-280`) ⇒ `unverified: 7`. The compensating re-derivation: `../../../packages/server/src/domains/release/verdict.ts:111-119` — `if ((data.counts?.unverified ?? 0) > 0) return { status: "unverified" … }`. Policy text: `../2026-11-07/PENDING-DECISIONS.md:449-450`, `../2026-11-12/DECISIONS-B7-D9-E20.md:26-33`.
- **Root cause:** RC-E1 — no verdict value object: `EvalResult` carries `counts.unverified` but the derived field is a boolean, so the rule now lives in three places — `isCacheableRun` (`cache.ts:147-151`), `verdict.ts:111-119`, and the CLI's exit code — with no single definition.
- **Impact now:** the eval package and the release gate disagree about what `passed` means and only the downstream one is right. The release path compensates today, but `noname eval --mode gate` still exits `0` and records a "pass" decision when 7 required checks did not run; every new consumer (dashboard, wave, agent) has to know to re-derive from `counts.unverified`, and `verdict.ts` already adds a rule (`checksVersion` mismatch ⇒ `unverified`, `:101-109`) that `passed` does not have.
- **Impact at 10×:** the two derivations drift; the one field that means "verified" becomes a matter of which module you ask, and `noname_eval_unverified_total` (`metrics.ts:284`) records the gap while nothing states it.
- **Fix:** `verdict: "pass" | "block" | "unverified"` derived once (`error`-level skip ⇒ `unverified`, `error`-level fail ⇒ `block`); delete `passed`; gate, CLI exit code, `isCacheableRun` and `verdict.ts` consume it, so the existing downstream test (`release/verdict.test.ts:64-71`, "unverified when required checks were skipped") pins the same rule the producer applies.
- **OSS precedent:** Argo Rollouts' analysis phase includes `Inconclusive`; OPA makes `undefined` a distinct decision.
- **Effort / risk:** S / low; **Depends on:** `EVAL-06`.
- **Do not:** make any `skip` fail the run — an absent browser would block every release forever.

### `EVAL-02` — a check has no deadline; the queue has no retry and no budget
- **Symptom:** a check that never resolves holds the eval worker forever. No job timeout, no attempt limit, no backoff, no failed handler, concurrency default 1: one hung `page.evaluate` stalls eval for every tenant on that replica, silently.
- **Evidence:** `../../../packages/server/src/domains/eval/worker.ts:22-25` — `concurrency: workerConcurrency("EVAL_WORKER_CONCURRENCY", 1), lockDuration: 120_000,` and nothing else; `api.ts:146-155` — `queue.add("eval.run", {...})` with no `attempts`, `backoff`, `jobId`, `removeOnFail`; **0 matches** for `QueueEvents` or `on("failed"` in server source, and no `attempts`/`backoff` on this queue. `index.ts:97` loops checks sequentially; `CheckContext` has no deadline (`types.ts:128-164`); `observers/http.ts:21` — `await fetch(url, { headers: options.headers })`, no signal. Only bound in the path: Playwright navigation (`observers/browser.ts:25`, `?? 30_000`). RFC §5 requires "a per-job timeout so a hung page fails the check instead of the worker" (`docs/2026-10-24/RFC-EVAL-SERVICE.md:155`).
- **Root cause:** RC-E2 — no deadline/budget primitive: an `await` has no upper bound, so the unit that fails is the process, not the check.
- **Impact now:** a hung job stays "active" (BullMQ renews the lock while the event loop is alive), so `stalled` never fires and every later run queues behind it; a transient Vault/ZITADEL/API error loses the run entirely — no retry, no DLQ, no counter.
- **Impact at 10×:** throughput stays 1 per replica while queue depth grows with tenants; `/runs` has no dedupe, so a scheduler bug multiplies identical sweeps that all execute in full.
- **Fix:** `withDeadline(promise, ms)` around every `check.run` and around the run (`EVAL_RUN_DEADLINE_MS`, generous default) ⇒ `unverified`, never `fail`; `AbortSignal.timeout` through `EvalClient.getJson` and the browser observer; `attempts: 2` + exponential backoff + `jobId: org:tenant:mode:checksVersion`; a `failed` listener that increments a counter.
- **OSS precedent:** Playwright Test bounds every test by a default timeout and records the failed attempt; BullMQ's `attempts`/`backoff`/`stalledInterval` and Kubernetes' `activeDeadlineSeconds` are the same rule at three levels.
- **Effort / risk:** M / med (too tight a deadline silently converts slow-but-correct runs into `unverified`).
- **Do not:** raise concurrency to hide the hang — the hang is the defect.

### `EVAL-03` — there is no Observation seam: every check re-fetches and re-renders the same page
- **Symptom:** the RFC's single seam (observers build one `Observation`, checks are pure functions of it) was never built. Checks call live ports: one home sweep loads `/` **ten times**, re-reads the routing graph three times, and waits 10 s for a readiness marker nothing sets.
- **Evidence:** **21 direct I/O call sites** in `src/checks/**` (`ctx.browser.visit|ctx.client.getJson` = 7 visits + 14 fetches: browser.ts 9, routes.ts 5, actions.ts 3, reachability.ts 2, references.ts 1, manifest.ts 1), plus `probeEgress`/`addFirstProductToCart`. Ten loads of `/`: `checks/browser.ts:37,135,198-199` (×3 widths), `:257,323,559,604`, plus the cart flow (`observers/browser.ts:193`). The runner comment claims otherwise — `index.ts:68` "The runner — not a check — builds observations" — and only the manifest observation is (`observers/manifest.ts:26`). Waits: `observers/browser.ts:63` `await page.waitForTimeout(2500);` on every visit; the marker wait (`:197-200`) targets `html[data-eval-ready='true']`, and a repo-wide grep finds **1 match — the reader itself, no setter**, so it always times out and is swallowed by `.catch(() => {})` (10 s per cart check). `docs/2026-11-07/VERIFICATION-LOG.md:364` claims the marker was observed `true`; grep contradicts it. RFC §10 requires that marker "instead of arbitrary sleeps" (`RFC-EVAL-SERVICE.md:491`); the plan records this as E2's unfinished half (`EVAL-SERVICE-IMPLEMENTATION-PLAN.md:207`).
- **Root cause:** RC-E3 — no observation/target plan, so dedupe, waiting, width sweep and reuse are re-implemented per check.
- **Impact now:** ~3.3× the necessary renders (10 vs 3), doubled again on retry; a11y, console and overflow facts come from *different* loads, so two results about one page can never be reconciled.
- **Impact at 10×:** cost scales with the number of **checks**, not pages — adding a check adds a render per tenant per run.
- **Fix:** add `Observation` (route, width, http/spec facts, dom facts, a11y, console, durationMs) + one `observe(targets)` per run; `Check` becomes `(obs) => CheckResult[]`; delete `client`/`browser` from the check signature; delete the 21 call sites and both sleeps; wait on the real marker (and add its setter).
- **OSS precedent:** Lighthouse collects `Artifacts` once per URL and every audit is a pure function of them — the artifact set is both the dedupe and the cache unit.
- **Effort / risk:** L / high (every check changes).
- **Do not:** memoize `visit("/")` in a module-level cache — it hides the missing seam and breaks retry semantics.

### `EVAL-04` — `checksVersion` hashes the catalogue's names, not its logic
- **Symptom:** editing what a check asserts does not invalidate cached passes: the version is `{id, level, emits}` + config, so a changed threshold or rule set leaves it byte-identical and a 7-day-old pass is reused.
- **Evidence:** `../../../packages/eval/src/index.ts:49-59` — `const descriptor = checks.map((check) => ({ id: check.meta.id, level: check.meta.defaultLevel, emits: check.meta.emits }));` then `createHash("sha256").update(JSON.stringify({ descriptor, config: config ?? null }))`. The requirement is the opposite: `../2026-11-07/RFC-RELEASE-GATE.md:109` — "`checksVersion` changes whenever a check's expectations change"; `EVAL-E27-COST.md:43` says "catalogue + assertion levels/config", which is what the code does. The documents disagree and the key follows the weaker one, in both adapters (`job.ts:125`, `../../../packages/cli/src/commands/eval.ts:184`). Thresholds that can change invisibly: `checks/browser.ts:117,150` (axe rules), `:50` (render), `:213` (overflow tolerance).
- **Root cause:** RC-E4 — "what verified means" is *declared* by metadata and never derived from the implementation, so the cache identity is not causally tied to the assertion.
- **Impact now:** a tightened check keeps its old passes — the one reuse failure E27 §8 lists as a risk ("key misses an input") and does not cover: the assertion body.
- **Impact at 10×:** sweeps report passes produced by assertions that no longer exist — a silent waiver, worse than no cache.
- **Fix:** include the implementation in the identity (`createHash("sha256").update(check.run.toString())` — the cheap 90%), and move each check's literal thresholds into `CheckMeta` so they are declared, reviewable and hashed.
- **OSS precedent:** a Bazel action key is the digest of the command line *and* input contents, never the target name.
- **Effort / risk:** S / low.
- **Do not:** add a hand-bumped `version: 2`; it will be forgotten once and be wrong forever after.

### `EVAL-05` — coverage is silently capped; the sample policy's mandatory routes do not exist
- **Symptom:** the gate claims to verify every route, but the list is truncated where it is read, then sampled again. CLI cap 20, worker cap 50, neither surfaced. E27's "always include home, cart/checkout, and routes whose `specHash` changed" is implemented as "always include `/`".
- **Evidence:** `../../../packages/eval/src/checks/routes.ts:97` — `return [...routes.values()].sort((a, b) => a.route.localeCompare(b.route)).slice(0, maxRoutes);`; `job.ts:166` — `maxRoutes: 50,`; `../../../packages/cli/src/commands/eval.ts:63` — `maxRoutes: Number(get("max-routes", "20")),`; `sampling.ts:18` — `const always = new Set(options.always ?? ["/"]);` with the only caller passing no `always` (`routes.ts:131-136`). Rule dropped: `EVAL-E27-COST.md:85`. `page_tree` length is unbounded.
- **Root cause:** RC-E5 — no coverage contract: nothing computes the expected target set, so nothing can assert every published route was measured, and the cap is invisible.
- **Impact now:** a 60-page tenant gets 20 (CLI) or 50 (worker) — the alphabetically first ones — and `passed: true`; routes after the cap are never checked by a gate, permanently.
- **Impact at 10×:** the fraction measured per tenant falls as tenants add pages while the report keeps saying "verified".
- **Fix:** compute `publishedRoutes × widths` once (EVAL-03's plan), assert `measured === expected`, emit `unverified` per target that could not run (EVAL-01); keep a cap only as explicit sweep policy writing its own result id (`S0.truncated`); implement `always: ["/", "/cart", "/checkout"]` plus changed-hash routes.
- **OSS precedent:** Lighthouse CI collects one result per URL in the configured list, so completeness is a property of the caller's input and a missing result is an error, not a shorter run.
- **Effort / risk:** S–M / low.
- **Do not:** raise the cap to 10 000 — that moves the cost to the fleet and still has no contract.

### `EVAL-06` — "could not measure" is reported as "the page is broken" in the route checks
- **Symptom:** the same infrastructure event (edge 500/429, connection refused, DNS) is `fail` at `error` level in the route checks and `skip`/unverified everywhere else, so a deploy-window 500 blocks a release as if a route were missing.
- **Evidence:** `../../../packages/eval/src/checks/routes.ts:230-237` — on `!response.ok` it pushes `id: "R1.resolve", status: "fail", level: "error"`, detail `route does not resolve (...)`; `observers/http.ts:22-32` collapses a thrown fetch into `status: 0`, so a refusal is indistinguishable from a verdict. Checks that get it right: `checks/references.ts:30-39`, `checks/manifest.ts:24-39` skip; `checks/reachability.ts:31` special-cases only 404. RFC §10: "A check that cannot run reports `skip`/`error`, never `pass`" (`RFC-EVAL-SERVICE.md:494`); D9 needs `unverified` for inability.
- **Root cause:** RC-E6 — no error taxonomy at the port: `EvalClient` returns `{ok:false, status, error}` and every check re-decides what a failure means.
- **Impact now:** false `block` on infrastructure; false `fail`s inflate `noname_eval_checks_total` and the `failingCheckIds` written to Evidence (`gate.ts:46-49`).
- **Impact at 10×:** with 50+ tenants transient 5xx is routine, so the gate's false-positive rate tracks platform incidents rather than tenant defects — which is how gates get switched off.
- **Fix:** classify at the port — `{ok:true,data} | {ok:false, kind:"unavailable"|"rate_limited"|"not_found"|"error", status}`; `unavailable`/`rate_limited` ⇒ skip (⇒ unverified), `not_found` ⇒ per-check decision, `error` ⇒ fail; delete per-check branching.
- **OSS precedent:** Lighthouse distinguishes `runtimeError` from an assertion failure; Argo Rollouts marks an unreachable metric source `Inconclusive` rather than `Failed`.
- **Effort / risk:** M / med; **Depends on:** `EVAL-01`.
- **Do not:** turn every non-200 into `skip` — a 404 on a `page_tree` route is a real defect (`routes.ts:245-255` handles fallback masking and must keep failing).

### `EVAL-07` — the run envelope is declared four times and has already diverged
- **Symptom:** one run object, four hand-written shapes — typed (`EvalResult`), loosened (`EvalGateResult`), validated-subset (zod), re-constructed unvalidated (CLI). A field costs four edits; two boundaries have drifted and `detail` is dropped at the gate.
- **Evidence:** `../../../packages/eval/src/types.ts:45-65` (`counts.flaky` required, `level: ResultLevel`); `../../../packages/server/src/domains/eval/gate.ts:12-26` — `checks: Array<{ id: string; status: string; level: string; subject?: string }>`, `flaky?`, `reused?`; `api.ts:25-50` (zod: no `counts.reused`, `checks` ≤ 1000, no `detail`); CLI rebuild at `../../../packages/cli/src/commands/eval.ts:243-251`. **11 `as` casts** in non-test source, **2 `as unknown as`** (`observers/browser.ts:98`, `:133`), plus `fix?: { kind: string; payload?: unknown }` (`types.ts:42`) and `data: (await response.json()) as T` (`observers/http.ts:25`). `LayoutsResponse` is declared **3×** (`checks/routes.ts:36-46`, `checks/actions.ts:19-24`, `checks/manifest.ts:43-49`).
- **Root cause:** RC-E7 — no shared machine contract: eval owns the type, the server is another package, nothing shares or generates a schema, so each boundary retypes by hand.
- **Impact now:** the server accepts runs it would never produce, and `detail` — the only per-check text — never reaches Evidence (`gate.ts:60-69`).
- **Impact at 10×:** every new field (verdict, coverage, deadline) needs four coordinated edits and one silent drop.
- **Fix:** one zod schema in `@noname/eval` (`runSchema`) that parses *and* is the type (`z.infer`); the route parses with it (deleting `gateResultSchema`), `EvalGateResult` is deleted, the CLI serialises `EvalResult`, and `detail` (truncated) stays in the gate payload.
- **OSS precedent:** protobuf/OpenAPI generate both sides from one schema — a field cannot exist on the wire without existing in the contract.
- **Effort / risk:** S / low.
- **Do not:** widen the server schema to `z.unknown()` for `result` — that turns a validation error into a runtime crash.

### `EVAL-08` — a measurement package owns platform identity, and provisioning depends on it
- **Symptom:** `@noname/eval` mints and caches machine credentials (Vault AppRole/Kubernetes login, ZITADEL RFC-7523 exchange) and the server's tenant provisioner imports that function: creating a tenant depends on the eval package.
- **Evidence:** `../../../packages/eval/src/vault-auth.ts:70` (`vaultAuthFromEnv`), `:114-134` (`login`), `:137-171` (`getVaultToken`); `../../../packages/eval/src/service-account.ts:45-68` (`readTenantEvalKey`), `:96-147` (`createServiceAccountToken`); import site `../../../packages/server/src/domains/tenant-registry/provisioning/adapters/zitadel.ts:1` — `import { createServiceAccountToken } from "@noname/eval";`. Size: **324 of 3,383 lines (9.6%)**, **10 of 36 exports** (`index.ts:32-46`); importers: 3 packages, one of which is eval work.
- **Root cause:** RC-E8 — the package boundary is historical ("the first caller that needed a token was eval"), not responsibility-based; there is no platform-identity module to import.
- **Impact now:** changing a Vault auth mode (`vault-auth.ts:70-112`) ships with an eval release, and 2 of 23 test files exist to protect code that is not eval's (`vault-auth.test.ts`, `service-account.test.ts`).
- **Impact at 10×:** any new consumer of a machine token (edge worker, pack publisher) must import the eval package, so the dependency graph grows *through* a measurement library.
- **Fix:** move both files into an identity module (`server/src/shared/identity`, or `@noname/identity` if CLI/worker need it) exposing `getMachineToken(orgId, audience)`; eval keeps **zero** credential code and receives headers/client from its adapter.
- **OSS precedent:** a kubelet does not mint credentials — the token is projected into the workload by an external controller.
- **Effort / risk:** M / med (env vars and caches move; provisioning changes in the same PR).
- **Do not:** expose it as `@noname/eval/identity` — the dependency would still point the wrong way.

### `EVAL-09` — the reuse cache trusts whatever a client writes
- **Symptom:** two machine endpoints store cache entries without validating content: `/results/:key` accepts any JSON claiming `passed:true, fail:0, unverified:0`; `/checks/:key` accepts any array whose entries say `status:"pass"`, under any key ≤ 300 chars. Reads trust the payload completely.
- **Evidence:** `../../../packages/server/src/domains/eval/api.ts:179-191` — `const body = (await c.req.json().catch(() => null)) as {...} | null;` … `if (!cleanPass) 400; await deps.results.put(key, body);`; `:212-228` — `const results = Array.isArray(body) ? body : null;` … `status === "pass"` … `put(key, results)`. Read side: `eval/src/index.ts:104-109` reuses entries verbatim (`{ ...result, reused: true }`); `job.ts:130` — `cached = (await store.get(cacheKey)) as EvalResult | null`. Asymmetric key checks: `:166` requires 64 hex for results, `:200`/`:210` accept any ≤300-char key for checks. Port: `results.ts:10-13` — `get(key): Promise<unknown | null>`.
- **Root cause:** RC-E9 — the store is an untyped `unknown` port with no schema on write or read, so the type assertion is the only validation.
- **Impact now:** any holder of `MACHINES_READ` — including the eval service identity — can seed a "measured" pass; cross-tenant abuse needs the target's key hash (not exposed), so the realistic path is a buggy or compromised client of the same tenant.
- **Impact at 10×:** one bad client deploy writes thousands of passes that live 7 days (`results.ts:16`) and are indistinguishable from measured ones.
- **Fix:** parse with `checkResultsSchema`/`runSchema` (EVAL-07) before `put` **and** after `get`; require 64-hex keys on both endpoints; stamp `{writtenBy, writtenAt, checksVersion}` into the value and reject a mismatch with the key's version; prefix per tenant so a collision cannot cross orgs.
- **OSS precedent:** Bazel treats its remote cache as untrusted for content — the client verifies the digest of what it downloads.
- **Effort / risk:** S / low; **Depends on:** `EVAL-07`.
- **Do not:** add only an HMAC — the content still needs a schema.

### `EVAL-10` — there is no eval run record; a policy row is doing the job
- **Symptom:** nothing durable records a run. Every mode — including `sweep`, which E27 forbids — writes the same gate-decision Evidence row, and the release verdict service reads the **latest** such row with no mode or source filter: a nightly sweep therefore becomes the tenant's release verdict.
- **Evidence:** `../../../packages/server/src/domains/eval/job.ts:55-62` — `executeEvalJob` calls `recordGateDecision` with no `mode` check, while `:109` shows `mode` is known and used only for the cache; `gate.ts:52-60` — the row is always `type: "platform.eval.run"`, `source: "eval.gate"`, payload `{decision, checksVersion, counts, failingCheckIds(≤50), flakyChecks, reused, reusedCount, checkCount}`. Consumer: `../../../packages/server/src/domains/release/verdict.ts:82-84` — `listRecords({ orgId, type: EVAL_RUN_TYPE, limit: 5 })`, then `rows[0]` decides pass/block/unverified (`:89-126`), so the newest row wins regardless of which mode wrote it. Nothing durable otherwise: `results.ts:15-16` — `const PREFIX = "eval:result:"; const TTL_SECONDS = 7 * 24 * 60 * 60;`; promised `noname_eval_gate_duration_seconds` (`EVAL-E27-COST.md:97`) is absent — `metrics.ts:219-286` registers 6 counters, 0 histograms; **0 matches** for `CREATE TABLE "eval` in `drizzle/*.sql`. Rule broken: `EVAL-E27-COST.md:65` — "A reused sweep result is metrics, never a gate decision row."
- **Root cause:** RC-E10 — there is no run record, so the policy artifact (a decision) is the only place a run can be observed and every mode overwrites it with its own semantics.
- **Impact now:** a sweep's row can block a promotion (stale failure) or satisfy it (clean pass), because a sweep uses the same `checksVersion` (`computeChecksVersion` ignores check logic — `EVAL-04`), and the audit stream cannot tell a gate from a sweep. Separately, "why did `B2.overflow` fail on `/products` last Tuesday" is unanswerable after 7 days.
- **Impact at 10×:** nightly sweeps vastly outnumber gates, so "the latest decision" is almost always a sweep — the release verdict becomes a function of the scan, not of a gate.
- **Fix:** distinguish the rows (`mode` in the payload, or `platform.eval.sweep` vs `platform.eval.gate`), filter `verdict.lookup` on it, and write a gate row only when `mode === "gate"`; add `eval_runs` (+ `eval_checks`): unique `(org_id, tenant_slug, run_id)`, `mode`, `verdict`, `checks_version`, `started_at/finished_at/duration_ms`, `coverage{expected,measured}`; one row per result `(run_id, check_id, subject, status, level, detail, attempts, reused, duration_ms)`; index `(org_id, tenant_slug, started_at desc)`; retain via `shared/retention.ts`.
- **OSS precedent:** JUnit XML is one record per test with time and message, kept as the artifact of record; Lighthouse CI stores the full run report and derives dashboards from it.
- **Effort / risk:** M / med (migration + writer + one retention entry).
- **Do not:** put the check array into the Evidence payload — the audit kernel is an append-only hash-chained decision log (`domains/evidence/chain.ts`), not a run store.

### `EVAL-11` — the CLI re-implements the worker's orchestration, and nothing tests the seam
- **Symptom:** the ~30 lines that decide *whether a run may be reused* (route hashes → key inputs → store adapter → cached-run reconstruction) exist twice; the `runId` idempotency bug (`EVAL-E27-COST.md:146-150`) had to be fixed twice, with the same comment copied into both.
- **Evidence:** worker `../../../packages/server/src/domains/eval/job.ts:116-141` and `:150-159`; CLI `../../../packages/cli/src/commands/eval.ts:181-232` and `:243-251`. Both build `{orgId, tenantSlug, releaseId, platformVersion, browserFleetVersion, checksVersion, sample}` and call `evalRunKey`/`evalBaseKey`; both rebuild a cached run as `{...cached, runId: randomUUID(), reused: true}`. The worker test injects `run` (`job.test.ts:38`), so `evaluateForJob` — credentials, cache, browser lifecycle — has **no** test; the CLI has none at all.
- **Root cause:** RC-E11 — no eval-run module: credentials + cache + browser + mode are not a unit, so each adapter re-composes them.
- **Impact now:** 2 of 2 copies of the reuse policy; the RFC's third adapter (agent mode, `RFC-EVAL-SERVICE.md:299`) would be a third.
- **Impact at 10×:** reuse-policy changes (a new key input, a new mode) land in one adapter and silently not the other, so the cache behaves differently depending on who started the run.
- **Fix:** `@noname/eval` exports `runEval(options)` owning key construction, reuse, browser lifecycle and the `runId` rule; CLI becomes args+print, worker becomes job+decision; delete both duplicated blocks.
- **OSS precedent:** Playwright/Cypress ship one runner invoked by both the local CLI and CI; the CI wrapper adds reporting only.
- **Effort / risk:** M / med.
- **Do not:** extract a `buildKeyInputs()` helper — the reuse decision and the execution must move together.

## 4. What is already right (protect it)

- **Registry integrity at import** (`registry.ts:28-67`): duplicate ids, colliding emitted ids and malformed ids throw, so a bad catalogue cannot boot (`registry.test.ts:154-182`).
- **"Skip, never pass" is real and tested** — every tier-2 check skips without a browser, asserted at `checks/a11y.test.ts:74-84`. Do not "fix" `EVAL-01` by making these fail.
- **One genuine seam exists** — the manifest observation compares two plain values, proven with an `explodingClient` and a non-existent directory (`registry.test.ts:226-236`). That is the template for `EVAL-03`.
- **The correct reuse predicate already exists** — `isCacheableRun` refuses failures *and* unverified runs (`cache.ts:147-151`); `EVAL-01` is mostly "make the verdict use the rule the cache already uses".
- **Gate discipline** — one Evidence row per decision with a stable idempotency key (`gate.ts:59`), and the reused-run `runId` fix is correct and documented (`job.ts:151-159`, `EVAL-E27-COST.md:146-150`).
- **Determinism primitives** — canonical JSON (`cache.ts:33-43`), URL-keyed route hashes (`route-hashes.ts:33-66`), day-rotating sampling (`sampling.ts:22-24`): pure and tested.
- **The tests are honest about fakes** — 23 files, 0 needing network or a browser; `checks/test-timeout.ts` raises only the 13 browser-check files to 60 s instead of the global ceiling.

## 5. Enforcement (make it stay fixed)

1. **Verdict** — new `packages/eval/src/verdict.test.ts`: one `error`-level skip ⇒ `verdict === "unverified"`, never `pass`; `gate.test.ts` must record that verdict; `release/verdict.test.ts:64-71` already pins the downstream re-derivation, so a producer/consumer equivalence test makes the two impossible to drift. Red today, by design.
2. **Deadline** — `packages/eval/src/deadline.test.ts`: a never-resolving check must yield `skip` inside `EVAL_RUN_DEADLINE_MS` (fake timers), and an `http.createServer` that never responds must make `getJson` return `unavailable`, not hang.
3. **Catalogue coverage, not a golden number** — replace `registry.test.ts:189`'s `expect(counts.skip).toBe(10)` with `for (const id of CHECK_REGISTRY.flatMap(c => c.meta.emits)) expect(ids).toContain(id)`.
4. **Boundary** — `packages/eval/src/boundary.test.ts` reads files and fails when: `package.json` gains `@noname/server`; any `src/checks/**` imports `node:fs`, `playwright-core` or `axe-core` (only `src/observers/**` may); `src/{vault-auth,service-account}.ts` exist again; any `src/**` matches `process.env.VAULT` (`EVAL-08`).
5. **Cache identity** — `packages/eval/src/checks-version.test.ts`: two checks with identical `{id, level, emits}` but different bodies must produce different `computeChecksVersion`; identical bodies must match (`EVAL-04`, red today).
6. **Widths and one-visit** — `packages/eval/src/checks/widths.test.ts`: a recording fake `BrowserObserver` over `browserChecks` must show `visit` at `[375, 768, 1440]` for each layout check, and at most once per `(route, width)` per run (`EVAL-03`/`05`).
7. **Cache endpoints** — new `packages/server/src/domains/eval/api.test.ts`: `PUT /checks/:key` with `[{"id":"R1.resolve","status":"pass"}]` ⇒ 400; `PUT /results/:key` with `{passed:true, counts:{fail:1}}` ⇒ 400; any key not 64 hex ⇒ 400 (`EVAL-09`).
8. **Single runner and run record** — `packages/eval/src/single-runner.test.ts` counts `evalRunKey(` call sites under `packages/{cli,server}/src` and fails above 1 (`EVAL-11`); `job.test.ts` gains `mode: "sweep"` ⇒ no Evidence row and one `eval_runs` row (`EVAL-10`); `metrics.test.ts` asserts `noname_eval_gate_duration_seconds` is observed once per gate run.

## 6. Not verified

- **Nothing was executed.** No test run, no Redis, no browser fleet, no ZITADEL/Vault: every dynamic claim (hang, stall, 429 path, fleet cost) is **`static-only`**. One-step check: `pnpm --filter @noname/eval test` and `noname eval --mode gate` without `--browser-endpoint` (predicted today: `unverified: 7`, exit `0`).
- **Production env for the worker** (`EVAL_CDP_ENDPOINT`, `EVAL_API_BASE`) was not read from `deploy/base/**`. If the endpoint is unset, every tier-2 check skips *and* `EVAL-01` records a pass. One-step check: the worker manifest's env block.
- **The `data-eval-ready` setter.** Repo-wide grep returns 1 match (the reader) and no setter, contradicting `VERIFICATION-LOG.md:364`; a setter could exist in a build artifact. One-step check: `rg 'data-eval-ready' -uu --glob '!**/dist/**' --glob '!**/node_modules/**'`.
- **Test health.** 134 is a count of `it(`/`test(` matches, not a passing run; the "122/122 eval tests" claim and the 2026-11-25 suite claim were not re-run.
- **The rubric's row** (43 non-test files / 5,329 lines) disagrees with measurement (20 non-test / 3,383; 43 files / 5,946); no finding depends on it. The README's placeholder counts for `@noname/eval` (7 / 1 / 3) need replacing with **11 / 2 / 8**.
- **`B7.visual-rubric` absence is a decision, not a gap** (`DECISIONS-B7-D9-E20.md:13-24`) and is not filed.
- **Intended-vs-latent:** `EVAL-05`'s "always include cart/checkout" may be intended for a sweep mode that does not exist; the runner has no mode distinction, so the cap applies to `gate` too.
