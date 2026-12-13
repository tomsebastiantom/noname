# Dev loop, shipped copy, login wording, traces, and the env contract — 2026-12-12

**Status:** applied and committed; two items intentionally left open (§9). **Scope:** driven from the owner's terminal
during a debugging session — every change below started as something the owner saw and could not explain.

The theme: four different symptoms were the same disease. The system was **wrong without saying so** — a deleted
process that the launcher reported as "client not ready", a dependency that had not started yet reported as a crash, a
refused password reported as "please sign in", a healthy object store reported as unavailable. Each fix moves the
report to the place that can tell the truth.

| Commit | Workstream |
|---|---|
| `1dbd2227` | dev loop: one stack owner, dependency-ordered start, dependency states logged once |
| `e71b5ab2` | shipped bundles carry no dev/demo guidance |
| `de5d6199` | per-store wording for sign-in failures (login branding settings) |
| `72479a52` | demo placeholders removed from the branding form |
| `659a5e5f` | one production environment contract, enforced at boot |
| `65010375` | trace links from deployment config, never `localhost` |
| `bcabb374` | environment is an overlay fact; production must source its contract (three checker rules) |
| `bc252ba7` | the agent failure panel speaks from the label bundle, not from the classifier (§10) |

---

## 1. Two `dev:stack` runs killed each other (`1dbd2227`)

**Symptom.** `dev: not ready within 180s: client`, exit 1 — while the log showed live traffic
(`POST /api/analytics/track 201`) at the same time. Restarting "fixed" it, then it came back.

**Mechanism.** `scripts/dev.mjs` frees the three ports *by port number* before starting. Two runs (one from a terminal,
one from an agent) therefore did this to each other in a loop: each killed the other's freshly spawned child, so the
loser never saw `compiled successfully` and died on the readiness timeout — the client serving the browser belonged to
the *other* run.

**Why this shape.** A pid file plus takeover, not a "don't run twice" refusal: the ports have exactly one legitimate
owner — whoever typed the command last — and the owner asked for kill-and-restart semantics. `.dsh/run/dev-stack.pid`
now records the owner; a new run stops the previous tree first, then proceeds. The file is only cleared by the process
that owns it, so a newer run cannot have its claim deleted by an older one shutting down.

**Evidence.** A second run started while the first was booting printed
`dev: taking over from a previous run (pid 147356) — stopping it first`, the first run's children exited
(`, exited (code=1)`), and the second reached `stack ready in 46.1s`.

## 2. The client opened its proxy before the edge existed (`1dbd2227`)

**Symptom.** Every boot: 4+ lines of
`[HPM] Error occurred while proxying request yogastore.localhost:5173/api/flags/stream/ticket … [ECONNREFUSED]`, and
the storefront's first `/api` call failed.

**Mechanism.** The client bound `:5173` while the edge was still booting (~20 s later), so an already-open browser
proxied `/api` into an empty port. `rspack.config.mjs` also records that this dev-server version *exits* on that proxy
error — an `on: { error }` handler was tried and does not help. So the ordering was the fix, not the handler.

**Why this shape.** Start in dependency order — `api → edge → client`, each waited for before the next. The client is
useless before its proxy target answers, so starting it earlier buys nothing and costs a red log.

**Evidence.** Ordered boot: `api 28.6 s · edge 38.4 s · client 45.8 s`, `stack ready 45.8 s`, **0 ECONNREFUSED**.
Four `ECONNRESET` lines remain on `/api/flags/stream` — SSE streams being reset, a different class, left as-is.

## 3. An unreachable dependency printed a stack per attempt (`1dbd2227`)

**Symptom.** On every start: `[swallowed] platform.edge-assertion-key [TypeError: fetch failed] { [cause]: … at
TCPConnectWrap… }` plus `[edge-assertion] JWKS unreachable at boot — assertion verification fails closed until it is`.

**Mechanism.** The API boots *before* the edge by design, so its boot warm-up of the edge JWKS is refused by
construction. `noteSwallowed` logged the full cause for every attempt, and the warm-up had no retry — a guaranteed
stack trace, and a fail-closed window nobody had to pay.

**Why this shape.** Two changes, both about who speaks: the warm retries on a bounded, `unref`'d schedule
(5/15/30 s) and says **nothing** when a retry works; `edge-assertion` reports reachability as a **state** — one line
when it goes down, one when it comes back — while every further attempt is counted in metrics only. A refused
connection no longer reaches the stack-trace logger; a bad URL, TLS error, 500 or malformed body still does, because
that trace is the diagnosis.

**Evidence.** Live boot: exactly two lines —
`[swallowed] platform.edge-assertion-key — ECONNREFUSED (dependency not answering yet; retried on demand)` and
`[edge-assertion] edge JWKS reachable — assertion keys loaded`. Tests: edge-assertion 16/16 (new: 3 refusals ⇒ 1 line,
no stack frames; recovery ⇒ 1 line), swallowed 4/4, boot-warm 4/4.

## 4. The replay probe called a healthy store unavailable (`1dbd2227`)

**Symptom.** `[swallowed] analytics.replay-storage-probe Error [AbortError] … attempts: 3, totalRetryDelay: 162`
followed by `Replay storage is unavailable at http://127.0.0.1:30900`.

**Mechanism.** `probe()` allowed **1.5 s** for a cold *signed* `HeadBucket` through a port-forward; the SDK's own
retries consume the abort signal before the store answers. `:30900` answered 200 at the same moment, so the verdict was
false — and a `false` verdict suppresses replay diagnostics.

**Why this shape.** The budget goes to 5 s (this probe is off the boot path), and an `AbortSignal.timeout()` abort —
which carries only `name`, no `code` — is classified as "not answering yet", so it costs one line instead of a signed
request trace.

**Evidence.** `--only api` boot: `ready 27.7 s`, **0** replay lines, **0** stack frames. Analytics suite 164/164.

## 5. A refused sign-in said "please sign in" (`1dbd2227`, `de5d6199`)

**Symptom.** Clicking **Sign in** with a wrong password showed
*"Please sign in to edit this page (admin@zitadel.localhost on yogastore.localhost:5173)."*

**Mechanism.** `lib/api.ts` read the status before the body: any 401 threw `new ApiAuthError()` with a canned sentence,
**discarding the server's reason** (`Invalid email or password`, from `zitadelLoginError`). The login form could only
render that canned text, so a credential failure looked like a navigation problem — and the text also named a demo
account and a dev port.

**Why this shape.** Read the envelope first, then classify: the server's reason survives, and the `code` decides which
store sentence applies. The sentences left the transport entirely and live with the other login copy; code carries
codes, and one `TRANSPORT_FALLBACK` remains for the case where even the label document cannot be loaded.

**Evidence.** api-error-code 5/5 (401-with-body surfaces the reason; empty-body 401 is neutral, no demo account, no
dev host), login-error 4/4.

## 6. Dev and demo guidance shipped in the bundle (`e71b5ab2`, `72479a52`)

**Symptom.** A store's admin was told `Use {slug}.localhost:5173/login`, `Run pnpm dev:stack`,
`Seed with pnpm seed:demo`, `Missing oidc.json — run pnpm init:zitadel`, and offered `Noname`/`Platform demo` as
placeholder brand text.

**Mechanism.** Twelve user-facing strings were developer instructions (`{slug}` was never even substituted — the braces
rendered literally). Demo content belonged in the seed; it was in the bundle.

**Why this shape.** Remove the class, not the strings: every dev/mode hint is gone from `@noname/catalog` and the
client, replaced by neutral product sentences. No copy is conditioned on the host any more, so no dev text can leak by
a flag flip. Demo values for the demo store stay where they belong — the seeding profile writes them as *settings*.

**Evidence.** grep over non-test sources in client/catalog/layout-defaults/documents: no `pnpm dev|seed|init` and no
demo placeholder left. Client suites 45/45 touched, typecheck 0.

## 7. A store could brand the login page but not explain a failure (`de5d6199`)

**Problem.** Login copy is shared product chrome (the seeder is explicit: *"Login is shared product UI; the demo's
branding is settings data, not a layout copy"*), so a store could set title/logo/subtitle but not the failure sentences.

**Shape.** The override rides the existing branding channel, not a new document: tenant settings
`auth.login.errors` → `overlayLoginBranding` patches `props.messages.errors.<key>` → the edge applies it exactly where
branding is already applied, and the admin form gains a "Sign-in messages" group. Four coded keys
(`refused`, `sessionExpired`, `unreachable`, `generic`), so a store edits **words, never logic**; unknown keys are
dropped on write, and per-key merge means saving one sentence keeps the others. An empty field restores the shipped
sentence (its placeholder shows that sentence).

**Evidence.** documents branding 7/7 (per-key set, siblings survive, `null` clears, read-back), client branding 2/2
(round trip incl. a cleared key). **Not walked live** — the admin surface needs the stack plus an admin session.

## 8. Trace links pointed at the developer's machine (`65010375`)

**Symptom.** "Open in Jaeger" in the admin and the agent bubble linked to `http://localhost:16686`.

**Shape.** `JAEGER_UI_URL` is injected at build time (`__JAEGER_UI_URL__`, rspack `DefinePlugin`); `lib/trace-url.ts`
builds `<base>/trace/<id>` and returns `null` when no base is configured. Both sites render the link only when it
exists — **no localhost default**, because a dead link is worse than no link.

**Evidence.** trace-url 4/4 (build, trailing slash, id encoding, null without base, null without id), client typecheck 0.

## 9. One production env contract (`659a5e5f`)

**Problem.** Every value production needs had a *fallback*, so a misconfigured deploy ran instead of failing: preview
cookies signed with a repo-known literal (F1), emails linking to localhost (F6/F7), signup hashed without a pepper.

**Shape.** `platform/env-contract.ts` lists the fifteen names and the failure each prevents. Production: missing or
blank throws **before** the pool is created or a port is bound, naming every missing key with its consequence.
Development: the same list, defaults allowed, **one** warning line. `config/production-env.json` is the copy the deploy
checker will read, and a test fails if the two lists or their reasons drift.

**Evidence.** env-contract 5/5, server typecheck 0, `check:deploy` ok (37 manifests, 31 NetworkPolicies).

### The manifests side, finished in `bcabb374`

The contract is only worth anything if a render can honour it. `NODE_ENV: development` sat in **four** base
manifests — `app/api.yaml` (api *and* worker), the identity Job, the seed Job — so every render, including the one that
claims to be production, declared a development environment.

- **base** names no environment at all (that is the property, not a tidiness preference);
  **`overlays/local`** sets `development` for api / worker / identity / seed; **`overlays/prod`** sets `production`
  for the same four.
- the production api container names a `secretKeyRef` source from the `noname-env` Secret for **all fifteen** contract
  keys — names only, so no value can ever enter git.
- **`scripts/check-deploy.mjs`** gains three rules, each with a named negative case in `check-deploy.test.mjs`:
  `env-in-base` (a base manifest may not choose an environment), `prod-env-contract` (the prod overlay must say
  production, and must name a source for every key in `config/production-env.json`).

**Why rules in the validator and not a grep in review.** These are absence/presence properties over the tree, and the
validator is already the gate that renders the whole deployment; a rule that is not executable is a review habit that
lapses. **Why each has a negative case.** A rule nobody has watched fail may be checking nothing — the test mutates one
thing, asserts the named rule fires and the message tells an operator what to fix.

**Evidence.** `check:deploy` ok (37 manifests, 31 NetworkPolicies), `test:deploy` **93/93** (three new cases), `pnpm
check` 0, env-contract 5/5. The sequencing warning is kept in the overlay's comment: flipping to production also
activates F1 (preview-cookie signing), F3 (report exports leaving container disk), F10 (`pk_live_` keys) and F6/F7
(public store origins).

### Deliberately open (not done, not claimed)

- **Report storage (F3).** The production overlay now says `production`, so the first real rollout must also decide
  where report exports live — `NODE_ENV=production` activates that branch. That decision belongs in the same change as
  the rollout, not before it.
- **SSE reset noise.** `http-proxy-middleware` logs `ECONNRESET` on `/api/flags/stream` at error level.
- **Admin branding walk.** The per-store wording is covered by tests, not by a browser walk.
- **`JAEGER_UI_URL` in the deploy path.** The client build accepts it; no overlay or Containerfile build arg sets it
  yet, so the trace links stay hidden until an environment provides it. That is the intended default, stated here so
  nobody reads "no link" as a bug.

## 10. A failure panel that explained itself in code (`bc252ba7`)

**Symptom.** The editor's assistant-failure panel showed *"Failed during — LLM planner (inferred)"*. The sentence came
from `inferFailurePhaseFromError`, which lowercased an error and guessed a stage; the panel around it hardcoded six row
labels, the link text `Open in Jaeger`, the disclosure summary `Technical error`, and typed `(inferred)` onto the
`mastra`/`agent` values. Same disease as §1–§9 in its copy form: the code that decided also wrote the sentence, so
nobody else could change it.

**Mechanism.** Two leaks that had to close together — a classifier returning prose, and a component rendering literals.
Either one alone would have kept the wording outside the label bundle.

**Why this shape.** Each layer answers its own question: the classifier returns one of four codes
(`layoutCollab | llmPlanner | orchestratorDisabled | orchestrator`); the sentence is a label
(`agentFailurePhase*`, defaulted in `layout-defaults/src/labels.ts`, overridable per store/locale); values stay values
(`executor: "mastra"`, `queue: "agent"`) with `executorInferred`/`queueInferred` booleans and `agentInferredSuffix`
supplying the marker; and a phase the **orchestrator reported** is rendered as-is, because that is data.

**Evidence.** `agent-task-diagnostics` 5/5 (codes per stage, no error ⇒ no phase, `JSON.stringify(diagnostics)` contains
no `"(inferred)"`, guessed vs reported marked separately, server phase passes through untouched); editor + catalog +
layout-defaults suites 98/98; typecheck 0 for the three packages; `pnpm check` 0 (7 pre-existing warnings).

**What it is not.** One panel, not the class. A sweep of the shipped client found 328 literal sites of the same three
kinds in 53 files (288 JSX text nodes, 27 placeholders, 13 `title`/`aria-label`); `FormsAdmin` alone carried 48
(40 JSX literals plus 7 placeholders and one `aria-label`) while consuming all 33 of its label props. The inventory,
the four label channels, and the ratchet that stops the next one are in
[`AUDIT-HARDCODED-COPY.md`](./AUDIT-HARDCODED-COPY.md), which now also records the ratchet's landing and the first
conversion (`FormsAdmin`: 48 counted sites, plus the strings the metric cannot see, → 85 new label keys; the class is
**280 in 52 files**).

## 11. Verification (what was actually run)

| Gate | Result |
|---|---|
| client + catalog + layout-defaults suites | 813/813 |
| documents + edge + documents-domain suites | 440/440 |
| analytics suite | 164/164 |
| edge-assertion / swallowed / boot-warm / env-contract / trace-url | 16 / 4 / 4 / 5 / 4, all green |
| branding (documents + client) | 7/7 and 2/2 |
| agent-task-diagnostics (verified for §10) | 5/5 |
| copy ratchet + `FormsAdmin` conversion (postscript to §10) | ratchet 8/8 · class 328 → 280 sites in 52 files · client 506/506 · layout-defaults 11/11 |
| `pnpm test` (whole repo, after the copy work and the two gate repairs) | 865 files passed, 5869 tests passed, 68 skipped, exit 0 |
| typecheck | 0 for client, catalog, layout-defaults, documents, server |
| `pnpm check` | 0 (7 pre-existing warnings) |
| `pnpm test:deploy` | 93/93 (three new negative cases) |
| `node scripts/check-deploy.mjs` | ok — 37 manifests, 31 NetworkPolicies, 55 required edges |
| live boots | ordered stack 45.8 s / 0 ECONNREFUSED; api-only 27.7 s / 0 replay lines / 0 stack frames; takeover verified |

## Resume

Next, in this order: (1) the report-storage decision (F3), then the first real production rollout in the same change —
the overlay already says `production`, so that branch is now reachable; (2) a browser walk of
**Admin → Layout → Login branding → Sign-in messages**; (3) collapse the SSE reset logging; (4) set `JAEGER_UI_URL` in
whatever environment runs Jaeger (no link is the intended default until then); (5) the next copy conversion
(`RunHistory`) behind the landed ratchet — `node scripts/no-hardcoded-copy.mts` reports the class, and
[`AUDIT-HARDCODED-COPY.md`](./AUDIT-HARDCODED-COPY.md) §5–§7 is the recipe and the worked example. Stack: `.\dev.cmd`
(one owner; a second run takes over instead of racing). Start from `d8f210c6` + this document's commit.
