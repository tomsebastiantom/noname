> **CLOSED AUDIT — deprecated 2026-12-04.** This document belongs to the code-quality audit programme, now closed.
> Do not pick work from it, do not reopen findings, and do not treat its status as current.
> Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.

---

# Verification pipeline plan — between fixes, across agents, without melting the CPU — 2026-11-27

> **Status 2026-11-28 — snapshot, not a live register.** This document records the measured state of 2026-11-27
> and is not updated. F1–F4 in §13 are all closed; for evidence per finding read
> [FINDINGS-STATUS.md](../2026-11-28/FINDINGS-STATUS.md). D1–D3 remain deferred (D3's watcher is measurably
> unreliable — see the status file).

> **Date:** 2026-11-27 · **Scope:** how this repo verifies a change today (lint · typecheck · unit · browser), why running that pipeline from several agents at once saturates the machine, and what to change — with a browser E2E tier that can actually be a gate.
> **Status:** analysis and plan only. **No code, config, dependency or manifest was changed.** Every number quoted as "measured" was produced in this session; every number quoted as "expected" is a prediction and is labelled as such.
> **Method:** read `package.json`, `biome.json`, `vitest.config.ts`, `tsconfig.json` × 17, `scripts/smoke-browser.mjs`, `packages/eval/src/checks/browser.ts`; timed the three fixed costs of the pipeline; probed which CLI flags this installation actually accepts; compared against current external documentation (linked).
> **Sources:** [TypeScript 7 native compiler on a real monorepo](https://www.prisma.io/blog/typescript-7-native-compiler-faster-type-checking) · [Vitest: improving performance / sharding](https://vitest.dev/guide/improving-performance) · [Running Vitest shards in CI](https://dagger.io/learn/run-vitest-with-dagger) · [pnpm recursive options](https://pnpm.io/cli/recursive) · [pnpm pipeline (cacheable tasks)](https://pnpm.io/cli/pipeline) · [Turborepo remote cache](https://turborepo.dev/docs/core-concepts/remote-caching) · [DSH plugin catalog discussion](https://github.com/deepseek-ai/deepseek-harness/discussions/1045) · [DSH plugins roundup](https://composio.dev/content/best-deepseek-harness-plugins).

**Machine under test:** Intel i7-8565U, **4 physical / 8 logical cores, 15.7 GB RAM**, Windows. This number is the whole story of §3.

---

## 1. What verification exists today

| Layer | Command | Scope | Notes |
|---|---|---|---|
| Format + lint | `pnpm check` → `biome check` | **whole `packages/**`** | `biome.json` includes every package; `vcs.useIgnoreFile: true` is already on |
| Types | `pnpm -r typecheck` → 17 × `tsc --noEmit` | every package, **no project references, no `incremental`** | TypeScript is already **7.0.2** (native Go compiler) in `packages/server` |
| Unit/integration | `pnpm test` → `vitest run` | **308 `*.test.ts` files in one run** | no `projects`, no `shard`, no `--changed`, `pool` default (forks) |
| Browser | `node scripts/smoke-browser.mjs` | visible Chrome, 5-ish flows | `headless: false`, `slowMo: 180` — a watched demo, not a gate |
| Browser (eval) | `packages/eval` `browserChecks` | only when an observer is injected | **skips** without an observer (`checks/browser.ts:10`) |
| Agent-driven | `noname-test` project skill | via browser MCP | exploratory; assumes the stack is already up |
| CI | — | — | **no `.github/` in this repository** |

`pnpm verify` = `pnpm check && pnpm -r typecheck && pnpm test`. It is the only "all green" definition, and it is full-tree by construction.

---

## 2. Measured cost model (single agent, this machine)

| Measurement | Value | What it tells you |
|---|---:|---|
| `pnpm --filter @noname/contracts typecheck` — a **2-source-file** package | **3.01 s** | that is the floor per package: tsc startup + config + lib parse |
| ⇒ 17 packages × floor | **≈ 51 s** | pure overhead before real type work, *per full typecheck* |
| `vitest run packages/shared/src/slug.test.ts` — **one** file | **10.0 s** | startup + transform dominates; a single-assertion loop costs 10 s |
| `biome check packages/shared/src/slug.ts` — one file | **2.9 s** | same shape: invocation cost, not file count |
| Test files in the workspace | **308** | one `vitest run` transforms all of them |
| `tsconfig.json` files | **17** | each re-parses its imports **from source** (no `.d.ts` reuse) |

Three consequences that decide the plan:

1. **The compiler is not the problem.** TypeScript 7 is already installed; the external 74 s → 24 s story ([Prisma](https://www.prisma.io/blog/typescript-7-native-compiler-faster-type-checking)) does not apply to you, because you are already on it. The remaining cost is **17 independent whole-graph typechecks with no cache and no project references**.
2. **Invocation cost dominates.** 3 s per `tsc`, 10 s per vitest, 3 s per biome. Any "run the whole thing to check one file" loop is paying for startup, not logic.
3. **Everything is serial by default.** `pnpm -r` runs packages one at a time unless told otherwise, and one `vitest run` uses the default worker pool. The pipeline was built for one developer on a quiet machine.

---

## 3. What actually happened with several agents — the arithmetic

Four fixer agents each finish a change and run `pnpm verify` (the natural thing to do). On 4 physical cores:

| Resource | Offered by 4 agents | Capacity | Result |
|---|---:|---:|---|
| `tsc` processes | 4 concurrent (one per agent; each package run is sequential *within* an agent) | 4 cores | 100% CPU, each agent's typecheck takes ~4× its quiet-time wall clock |
| Vitest workers | 4 × default pool (forks, one worker per core ≈ 8) = **up to 32 worker processes** | 4 cores | heavy oversubscription + GC pressure; the suite's per-test timeout was already raised to 15 s *because* eval checks timed out under parallel load (`vitest.config.ts:9-11`) |
| RAM | 4 × (vitest workers + tsc + node) ≈ 2–4 GB each | 15.7 GB | swap starts; swap turns "slow" into "appears hung" |
| Disk | 4 × reading `node_modules` + `.vite` cache | one NVMe/SATA | transform-cache thrash: the same files re-transformed by each process |

So the observed symptom — *"`npm run test` and `pnpm lint` block everything"* — is not a bug in the commands. It is **four full-tree pipelines competing for four cores and sixteen gigabytes**, each one waiting on the others. Throughput is unchanged; latency is multiplied. The machine is the ceiling, and the harness cannot add cores.

The fix is therefore **scope and serialization**, not more automation: each agent should verify *its own* change cheaply, and exactly one process should own the full-tree run.

---

## 4. The verification ladder — five levels with budgets

All commands below were checked against this installation (`--changed`, `--shard`, `--project`, `--maxWorkers`, `--pool` all exist in the installed Vitest; `biome --changed` works because `vcs` is enabled).

| Level | When | Command | Budget | What it proves |
|---|---|---|---:|---|
| **L0** | after every edit | `npx biome check --changed` (or `--staged`, or `--since=main`) | **≈3 s** | the file parses, formats, and lints |
| **L1** | after a coherent change | `pnpm --filter @noname/<pkg> typecheck` | **3–30 s** | that package's types compile (its deps are re-parsed from source — cheaper than 17) |
| **L2** | before handing off | `npx vitest run --changed --maxWorkers=4` (or explicit file paths) | **10–60 s** | the tests that touch the change pass |
| **L3** | at merge | `npx vitest run --shard=1/2` ×2, plus the live data checks (`pg_stat_statements`, Redis `INFO`) | **2–5 min** | the area still works end to end |
| **L4** | after a batch merges | headless browser paths (§7) — **one runner, serialized** | **3–6 min** | the UI does what a user would see |
| **L5** | nightly / pre-release | `pnpm verify` + `vitest run --shard=n/4` ×4 | 15–30 min | nothing regressed anywhere |

Two corrections to make the ladder honest:

- **`--changed` needs a git base.** It compares against `HEAD`; in a workspace where an agent has uncommitted edits it uses the working tree, which is what you want, but it will not see a change in another agent's worktree. That is correct: agents verify their own change.
- **L3/L4 are the only levels that need a running stack**, and they are the only ones worth serializing.

---

## 5. The multi-agent protocol (the actual answer to the CPU problem)

| Role | Runs | Never runs | Budget |
|---|---|---|---|
| **Fixer** (×N) | L0 after each edit, L1+L2 before hand-off | `pnpm verify`, `pnpm check` (whole tree), `pnpm -r typecheck`, full `vitest run`, browser E2E | ≤ 60 s per hand-off |
| **Verifier** (×1) | L3 then L4, then L5 when idle | work that edits source while a full run is active | ≤ 10 min per batch |
| **Nightly / release** (scheduled) | L5 + the 4 data checks + E2E tier A | — | unattended |

Three rules make it hold:

1. **One owner for full-tree commands.** A lock, not a convention. Cheapest implementation: a script that takes `.dsh/verify.lock` with a PID and refuses a second holder — an agent that finds the lock reports "verifier busy, my L0–L2 passed" instead of queueing a full run. (Plan only; the script does not exist yet.)
2. **Concurrency caps that match the box.** `--maxWorkers=4` for Vitest (half the logical cores), `pnpm -r --workspace-concurrency=2 typecheck` when it must be recursive (this flag **is** accepted by `-r exec/run`; it is *not* accepted by `-r list` — verified, so attach it to the `run` command only), and **never two browser runs**.
3. **Fixers never define "green".** A fixer's hand-off contract is L0–L2 on its own change plus the list of files touched. The verifier owns the definition of done, which is what makes parallel fixing safe rather than merely fast.

---

## 6. Speed levers, ranked

| # | Lever | Expected payoff | Cost / risk |
|---|---|---|---|
| 1 | **`biome check --changed`** instead of the whole tree (L0) | 2.9 s regardless of repo size, vs a full-tree scan | none — `vcs` already enabled |
| 2 | **`vitest --changed` / `--maxWorkers`** (L2) | one file ≈ **10 s** instead of 308 files | none; flags verified present |
| 2b | **Add `test.projects`** (one per package) to enable `--project @noname/server` | per-package test runs without listing files | ~20-line new config; `--project` **does not work today** because no projects/workspace config exists (verified in `--help`: "if you are using Vitest workspace feature") |
| 3 | **TypeScript project references + `incremental`** (`tsc -b`, `composite: true` per package) | the only lever that removes the **17 × whole-graph** cost; expected to cut a full typecheck by more than half (prediction, must be measured) | 17 `tsconfig.json` edits + a build-info cache; test files must be excluded deliberately |
| 4 | **`--workspace-concurrency=2..4`** on recursive runs | stops 4 agents × N packages from oversubscribing 4 cores | one flag; verify per command (`-r run` accepts, `-r list` rejects) |
| 5 | **Turborepo (task cache)** | a second run of the same inputs becomes near-instant; also gives `--filter=...[HEAD^]` | a new tool + `turbo.json`; only worth it once L1–L3 are scoped, otherwise it caches a pipeline you are about to change |
| 6 | **`pnpm pipeline`** (cacheable tasks speaking the Turbo Remote Cache protocol) | same as #5 without a new tool | **not available in this install** — `pnpm pipeline --help` returns *Command "pipeline" not found* on pnpm 11.12.0. Re-check on the next pnpm upgrade; do not plan on it now |
| 7 | **Vitest shards** for L5/CI | 4 shards × 4 cores keeps the suite inside one machine's capacity; real parallelism needs more machines, not more shards | trivial to add; only helps where more runners exist |
| 8 | **Typecheck the tests** (see V6) | not a speed win — a correctness win that costs time | small |

## 6b. Findings about the pipeline itself (not about the product)

- **V1 — There is no CI.** No `.github/` exists; every gate in this document is a human/agent convention. That is why "verified" means different things on different days.
- **V2 — `pnpm verify` is full-tree by construction** (§1), so it is the wrong command for a loop, and the right command only for L5.
- **V3 — No project references, no `incremental`**: 17 independent `tsc` runs re-parse shared sources; measured floor 3.01 s × 17 ≈ 51 s.
- **V4 — Per-file loops pay 10 s** (Vitest) / 2.9 s (Biome) of startup; without `--changed`, "check my edit" is a whole-repo operation.
- **V5 — The CLI flags that fix this already exist in the installed versions**; nothing needs upgrading for levers 1, 2, 4, 7.
- **V6 — `packages/server` is the only one of 17 packages whose `tsconfig.json` excludes its tests** (`exclude: ["src/**/*.test.ts"]`), so **211 server test files are never type-checked**. Vitest transpiles without checking types, so a type error in a server test surfaces at runtime, not at verification. The other 16 packages include their tests.
- **V7 — The suite has no sharding and no projects**, and its `testTimeout` was already raised to 15 s because eval checks timed out under parallel load (`vitest.config.ts:9-11`) — the same saturation phenomenon as §3, recorded in a comment before anyone connected it to the pipeline design.
- **V8 — Browser E2E cannot currently fail a build.** `packages/eval`'s browser checks **skip** when no observer is injected (`checks/browser.ts:10`), and `scripts/smoke-browser.mjs` is a visible, slowed, manual run. A pipeline without an injected observer is green with zero browser coverage.
- **V9 — The two sources disagree about the API port.** `scripts/smoke-browser.mjs:3` documents `api 3000`; the `noname-dev`/`noname-test` skills require **:3100** (Windows reserves 2964–3063, so a 3000 bind fails). One of them is stale; wiring E2E to 3000 will fail on this machine.
- **V10 — The machine is the throughput ceiling** (4 cores / 16 GB). Any plan that adds parallel *full* runs makes every agent slower; any plan that adds parallel *scoped* runs is nearly free.

---

## 7. Browser E2E — two tiers, one of them a gate

**What exists today:** a visible Chrome script that walks client → edge → API and prints PASS/FAIL (`scripts/smoke-browser.mjs`), eval browser checks that need an observer injected, and an agent-driven flow through browser MCP (`noname-test` skill). None of the three can gate a change.

**Tier A — the gate (new, ~1–2 days to build).** Headless replay of five paths with assertions and artifacts:

| # | Path | Asserts |
|---|---|---|
| 1 | `GET /` on the demo tenant | 200, layout mounted, no console error, no `5xx` |
| 2 | `/login` → platform login | redirect target, session cookie present, no auth sentinel text |
| 3 | storefront → product page | price renders, add-to-cart mutates the count |
| 4 | admin → publish a layout | publish succeeds, storefront reflects it after reload |
| 5 | preview enter → exit | preview tag present, exit clears it, no cross-site exit |

Design constraints that follow from the code: reuse the **installed Chrome via `channel: "chrome"`** (the smoke script already does this — no browser download, no new binary), run `headless: true`, assert on stable `data-testid`/text rather than CSS, capture a trace + screenshot on failure, and **fail — never skip — when the stack is up but the driver cannot run** (that is V8's lesson). Runtime target: ≤ 6 min serial.
Tooling choice: `@playwright/test` as a dev dependency gives the runner, sharding, traces and `channel: chrome` without downloading browsers. Alternative with no new dependency: keep `playwright-core` and drive the same five paths from a plain script with an exit code — weaker reporting, acceptable for a first gate.

**Tier B — exploratory (already possible).** The `noname-test` skill via browser MCP, and the installed-but-disabled **`@zseven-w/dsh-qa`** plugin, whose description is precisely this loop: *"an agent explores your app and leaves evidence, then the explored path replays deterministically"* with browser/macOS/iOS/Android drivers. Tier B discovers paths; Tier A owns the ones that must never break. Do not gate on Tier B.

**Preconditions:** the stack must be up (API `:3100`, edge `:8787`, client `:5173` per `noname-dev`), seeds applied, and — per V9 — the port question resolved before the first path is written.

### 7b. Watching it live inside DSH — what exists, and what can actually be driven

Checked against this installation (packages inside `app.asar` and the profile's `node_modules`), because "can we use DSH's own browser" has three different answers:

| Surface | What it is | Agent can drive it? | Use it for |
|---|---|:---:|---|
| **`dsh-sidebar-browser-control`** (dax233, `v0.2.13`, MIT) — **third-party, 0★, created 2026-10-24** | A DSH **bundle** (`dsh.bundle.patch`, `client.platform: web`) that owns its **own** sidebar webview and drives it through a loopback bridge: `snapshot` (elements with refs), `click`/`type`/`key`/`scroll`, `wait` (ms or selector), `status`, plus QA actions (viewport, `evaluate`, metrics, screenshots, theme emulation). Its **in-page virtual cursor** (shadow DOM) shows the agent working while your real pointer never moves. Bridge is loopback-only, Bearer-token'd, Host-header-checked, renderer-origin allowlisted, http/https only; ships `node --test` suites. | **Yes** — this is exactly the "AI cursor in the DSH sidebar" asked for | install from `github:Dax233/dsh-sidebar-browser-control` (`dsh plugin --profile desktop add …`), restart Desktop, then the agent tool is **`browser`** (`open`/`navigate`/`snapshot`/`click`/`type`/`scroll`/`wait`/`screenshot`/`evaluate`/`qa`); bundle row id `sidebar-browser-control` → module `@local/dsh-sidebar-browser-control` — **a restart is mandatory, not cosmetic**: the row must appear in the generated `cordis.yml`, and a bundle can be listed in `package.json` + `dsh.profile.bundles` while the composed graph still lacks its row (verified here: dependency and bundle entry present, `cordis.yml` row count 0), in which case no session, new or existing, has the tools |
| **Built-in Browser sidebar** (`@deepseek-ai/dsh-client-ui-sidebar-browser`, enabled on Desktop) | Electron `<webview>` tabs in the right sidebar; loopback URLs allowed; a client plugin can open one with `ctx.sidebarRight.openTab('browser', { params: { url } })` | **No.** Its own reference says *"Model Experience: None, as Browser tabs are user-facing presentation state and register no tool, prompt section, or Session event."* | **You** watching the app while the agent works elsewhere |
| **`@zseven-w/dsh-qa`** — installed, **currently disabled** | DSH-native tools `qa_session_start` / `qa_observe` / `qa_act` / `qa_assert` / `qa_evidence` / `qa_record_export` / `qa_replay_run` / `qa_session_stop`; explore → capture evidence → export a deterministic `QaScenario`; browser driver is a separate package (`@zseven-w/dsh-browser`, **not installed**) | **Yes** — this is the closest thing to "verify live, then gate on the replay" | Tier B discovery that becomes Tier A replay, with a report you can attach to a PR |
| **`@playwright/mcp` 0.0.79** — already a **root devDependency** | MCP server exposing browser tools (structured snapshots, click, type, screenshot) against its own Chromium; can run headed so you watch the window | **Yes**, once registered as an MCP server | ad-hoc live checks from chat today, with nothing new to install |
| **wincu MCP (Windows Computer Use)** — connected in this session | Lazy gateway `windows_computer_use_tools` (list / describe / enable / disable / reset) with a **browser lane**: background Chromium pages via CDP that do not move your pointer | **Yes**, after `enable` | verifying a page *and* a native window in one pass; screenshots land in the conversation |
| **`noname-test` project skill** | The stack's MCP protocol (`:5173`, API `:3100`) | **Yes** | exploratory checks already documented |

**Why the built-in tab itself still cannot be driven — the maintainers' own note.** Discussion [#7075](https://github.com/deepseek-ai/deepseek-harness/discussions/7075) records, against `0.2.1-rc.2`: `BrowserBody` declares no child slot; `BrowserController`/`BrowserFrame` are package-private and `/client` exports only `apply`/`inject`/types, so a plugin can `openTab` a URL but cannot read its target, evaluate in it or capture it; on Web the page is a cross-origin sandboxed iframe, and on Desktop the `<webview>` runs with stripped preload, `sandbox: true` and `contextIsolation: true`, so the host reaches it only through the undocumented `webview[data-sidebar-browser-frame]` node with no tab identity. That is why the plugin above owns **its own** view instead of hijacking the shipped tab — and why anything driving the shipped tab is version-fragile.

**First live run through the sidebar browser (2026-11-27, this machine).** With `dsh-sidebar-browser-control@0.2.0` mounted, the agent-side loop works: `browser_tabs` listed the panel (`platform=desktop page_control=yes panel_open=yes`), `browser_control open` created a tab, `browser_page text` returned the rendered storefront, `elements` found the two interactive targets, `click` on "Sign in" navigated to `/login`, and `text` then showed the email/password form. Two defects surfaced: (1) the `screenshot` action **works only with `restore: true`** — without it the plugin returns an object containing `restored: undefined` (`index.js:823`), and DSH rejects the whole result as *"invalid output: value is not lossless JSON"*; the capture path itself is fine (the host screenshots the DSH window with PrintWindow and crops to the tab rect, deliberately avoiding `webview.capturePage()`, which had crashed the renderer). Upstream fix is one line — spread the field conditionally (`...(restore ? { restored: true } : {})`) instead of assigning `undefined`; (2) a page that is still loading is reported identically to a page that loaded a 400 body, so "failed to load" is not proof of a transport failure. One behavioural finding about the app: the storefront's **"Get started" CTA dispatches a click (`ok:true, actionable:true`) with no observable change** — either a demo-only action or one that requires the commerce extension.

**Recommendation — two tracks, never mixed:**

- **Watch track (you):** leave the Browser sidebar open on `http://yogastore.localhost:5173`. The agent drives a *separate* automation browser (Playwright MCP or `dsh-qa`), so what you see is the application, not the agent's cursor. If you want the sidebar to follow the agent to the page under test, that needs a small client plugin that calls `ctx.sidebarRight.openTab('browser', { params: { url } })` on a "verification started" event — the sidebar itself cannot be driven by a tool, because it registers none.
- **Gate track (CI):** `@playwright/test` (needs adding; `playwright-core` alone is what `scripts/smoke-browser.mjs` uses) or the existing script → headless, five asserting paths, trace on failure, **fails rather than skips**.

The MCP-vs-test split is the same one the Playwright write-ups describe: MCP gives an agent *live* control for one-off verification and debugging, while Playwright Test gives reviewed, deterministic assertions for a gate ([Playwright MCP overview](https://floatboat.ai/skills-marketplace/microsoft/playwright-mcp), [MCP vs test-runner](https://inaodeng.com/en/guild/ui-testing/playwright/mcp-agent-browser-automation/)). One detail worth knowing for this app: Playwright MCP's browser-extension mode can reuse an already-logged-in profile, which removes the admin-login step from exploratory runs ([extension mode](https://www.reddit.com/r/CodingJag/comments/1n2ffl6/testing_in_a_loggedin_state_with_the_playwright/)).

**Registering the Playwright MCP server (a profile change, not a code change):** the `dsh-mcp` plugin is already enabled here and gives Settings → MCP (or the `/mcp` command) for exactly this. Add a **stdio** server: name `playwright`, command `npx`, args `-y @playwright/mcp --headless=false` — headed so the run is watchable — then pin the browser tools you use so search mode keeps them visible. Two caveats: it drives its *own* Chromium (not the sidebar webview), and it needs the target reachable from this machine (`yogastore.localhost:5173` resolves because the stack is local).

**Enabling `dsh-qa` instead** is the more DSH-native route but needs two steps: enable the bundle in the profile (a plugin-manager operation) and install its browser driver (`npm install @zseven-w/dsh-browser`). Until the driver is installed it can explore desktop targets only.

---

## 8. What DSH itself can and cannot help with

| Option | Status here | Verdict |
|---|---|---|
| **`@zseven-w/dsh-qa`** | installed, **disabled**; its browser driver (`@zseven-w/dsh-browser`) is **not** installed | the closest fit to "explore → replay" E2E; needs the bundle enabled **and** the driver installed — a profile change, not code |
| **`dsh-client-auto-continue`** | installed, **disabled** | useful for long fix loops; irrelevant to gates |
| **`@playwright/mcp`** | already a root dev dependency (`0.0.79`) | register it as a stdio MCP server via the enabled `dsh-mcp` plugin; good for Tier B and for live checks you watch |
| **Project skills `noname-dev` / `noname-test`** | present in `.dsh/skills` | the existing stack boot + verify protocol — L3/L4 should call them rather than re-describe them |
| **The harness as an orchestrator** | available | it can serialize roles and hold a lock; it **cannot** create CPU. The 4-core limit is why the protocol in §5 matters more than any plugin |
| Community catalogs | — | [DSH plugin catalog discussion](https://github.com/deepseek-ai/deepseek-harness/discussions/1045), [roundup](https://composio.dev/content/best-deepseek-harness-plugins) — worth a scan before building custom glue |

---

## 9. Rollout

| Phase | Work | Gate |
|---|---|---|
| **P0 — baseline (1 h)** | Record quiet-machine timings for L0–L5 exactly as §2 did (one package, one file, one biome run, full `pnpm verify`, full suite). Store the numbers in this document. | a number exists for every level |
| **P1 — scope the loop (1 day)** | Fixers use L0–L2 (`--changed`, `--filter`, `--maxWorkers=4`); verifier owns L3–L5; the lock script lands; V6 fixed (typecheck the tests or add `tsconfig.test.json`); V9 resolved | a fixer hand-off completes in ≤ 60 s; two agents never run a full-tree command at once |
| **P2 — project references (2–3 days)** | `composite: true` + `incremental` per package, `tsc -b` at the root; measure the full typecheck before/after | full typecheck wall clock drops measurably against the P0 baseline |
| **P3 — E2E tier A (2–3 days)** | Five paths, headless, trace on failure, wired to the verifier role; fails (not skips) without a driver | a deliberately broken storefront fails the gate with a trace attached |
| **P4 — optional cache/CI** | Turborepo or a CI runner; shards only when more runners exist | second identical run is near-instant, or a PR fails on a red gate |

---

## 10. What NOT to do

- **Do not put `pnpm verify` in a per-fix loop.** It is a release command (V2).
- **Do not let two agents run full-tree commands.** On 4 cores that is strictly slower than serial (§3).
- **Do not add Turborepo, project references and a new test runner in the same week.** Each changes the thing the next one measures; P0 exists so you can tell which one helped.
- **Do not shard on this laptop.** Shards split work across *machines*; on one box they only add process count.
- **Do not gate on the visible-browser smoke script.** `slowMo: 180` is for watching, not for asserting.
- **Do not treat a skipped browser check as a pass** (V8). A green pipeline with zero browser coverage is worse than a red one, because it teaches people the gate means something.
- **Do not upgrade TypeScript hoping for speed.** You are already on 7.0.2; the next win is scope, not the compiler.

---

## 11. Acceptance targets (fill the "now" column at P0)

| Metric | Now | Target |
|---|---|---|
| L0 lint of a change | — | **≤ 5 s** |
| L1 typecheck of the touched package | — | **≤ 30 s** |
| L2 tests touching the change | — | **≤ 60 s** |
| L3 area + data checks | — | **≤ 5 min** |
| L4 five browser paths, serial | — | **≤ 6 min** |
| L5 full verify, single agent | — | **≤ 15 min** (from the current full run) |
| Agents running a full-tree command simultaneously | 4 (observed pattern) | **1**, enforced |
| Server test files type-checked | **0 of 211** | 211 |
| Browser paths gating a merge | **0** | 5 |
| Pipeline that can turn red without a human noticing | none (no CI) | at least one L3/L4 gate |

---

## 12. Dev-loop restart matrix — what actually needs restarting, and what does not

The complaint "change a script / client / server and you have to restart, then restart again" is partly real and partly avoidable. Each piece of the stack already has a reload mechanism; the gaps are **config/env changes**, **port ownership**, and **a watcher that may be silent on this Node version**.

| Change | Auto-reloads today? | What actually needs to happen | Evidence |
|---|---|---|---|
| `packages/server/src/**` code | ✅ `tsx watch src/index.ts` | nothing — the process restarts | `packages/server/package.json` `dev` |
| `.env` / `.env.cluster` values | ❌ | **API restart only** (`tsx watch` does not reload the environment) | `dev` script has no `--env-file`; env is read at process start (`shared/redis.ts`, `bootstrap.ts`) |
| DB schema (`domains/*/schema.ts`, drizzle) | ⚠️ code reloads, database does not | `pnpm --filter @noname/server db:migrate` **then** the watch restart is fine | `db:migrate` script; 29 migrations |
| `packages/client/src/**` | ✅ `rspack serve` (HMR on by default) | nothing | `packages/client/package.json` `dev`; [rspack dev server](https://rspack.rs/guide/features/dev-server) |
| `rspack.config.*` (proxy, ports) | ❌ | **client dev-server restart** | proxy `/api/*` → edge :8787 is config, not code |
| `packages/workers/src/**` | ✅ `wrangler dev` | nothing | `packages/workers/package.json` `dev` |
| `packages/workers/.dev.vars` / `wrangler.toml` vars | ❌ | **`wrangler dev` restart** | `.dev.vars` present; [Workers env docs](https://developers.cloudflare.com/workers/configuration/environment-variables/) |
| Any installed DSH plugin (client bundle) | ❌ | **full DSH Desktop restart** — bundles load at page boot | the installed plugin's own README; `dsh-client-ui-sidebar-browser` likewise |
| `packages/shared/**`, `packages/documents/**` | ✅ if imported by the running process | nothing | `tsx watch` / HMR follow the import graph |

**Three real traps found while checking this:**

1. **`tsx watch` may be silent on Node 24.** `node -v` here is **v24.19.0** and `tsx` is 4.22.3; upstream has an open report that watch mode stopped detecting changes on Node 24.x ([tsx#767](https://github.com/privatenumber/tsx/issues/767)). If "I have to restart the API by hand" is your experience, test it in 30 seconds: touch a file the API imports and watch for the restart line. If it does not restart, the loop is a **watcher bug, not a workflow** — fix it with `node --watch --env-file=.env` (Node 24 replaces both `tsx watch` and `dotenv`, and `--env-file` also removes the env-restart gap) or pin a tsx version that watches correctly.
2. **The API port rule is documented inconsistently.** The `noname-dev` skill says *"start API (:3100, never 3000)"* on one line and *"restart server (:3000)"* on another; `scripts/smoke-browser.mjs:3` also says api `3000`. Windows reserves 2964–3063, so 3000 **cannot bind** — anyone (or any agent) following the stale line gets `EACCES` and concludes "restart is broken". One number, one place.
3. **Restart-by-name leaves the port held.** Killing a terminal or a shell does not always kill the child holding 3100/8787/5173; the next start fails with a bind error, which looks like "needs another restart". Restart **by port**, then health-check: `Get-NetTCPConnection -LocalPort 3100 -State Listen | % { Stop-Process -Id $_.OwningProcess -Force }`.

**Better way (plan only, nothing implemented):** one `scripts/dev.mjs` that (a) frees 3100/8787/5173 by port, (b) starts the three processes with a `[api] / [edge] / [client]` prefix, (c) waits for each `/health` before printing "stack ready", (d) restarts **only** the API when `.env*` changes, and (e) never restarts the client for a server change. That single script removes most of the manual sequencing the `noname-dev` skill currently describes in prose — and it is also what makes the L3/L4 gates (§4) repeatable, because "start the stack" becomes one command with a deterministic readiness signal.

---

## 13. Fix list — every finding from this session, with the decision

**Short answer to "do we need to fix them all?": no.** 16 findings reduce to **4 that must be fixed, 5 that get a documented workaround now, 3 that are deferred on a trigger, and 2 that are upstream (not ours)**. The four must-fixes are small and independent; only two touch code.

### Must fix (they make the pipeline trustworthy, and none is big)

| # | Finding | Step | Effort | Why it must not wait |
|---|---|---|---|---|
| F1 | **Port documentation contradicts itself** — `noname-dev` says ":3100, never 3000" *and* "restart server (:3000)"; `scripts/smoke-browser.mjs:3` says 3000 (V9) | one number in two files; delete the 3000 references | 10 min | 3000 cannot bind on Windows (reserved 2964–3063); following the stale line produces a failing restart loop |
| F2 | **211 server test files are never type-checked** — `packages/server/tsconfig.json` is the only one of 17 excluding `*.test.ts` (V6) | drop the exclude, or add `tsconfig.test.json` + a `typecheck:test` script | 20 min | vitest transpiles without types, so a test type error is invisible until runtime |
| F3 | **No readiness signal, and restart-by-name leaves the port held** (R2/R3) | one `scripts/dev.mjs`: free 3100/8787/5173 by port, start the three, wait for `/health`, print ready | half a day | the API needs ~2 min to boot; without a readiness gate every E2E run races it — that is what produced `Error: HTTP 400` |
| F4 | **Nothing gates a merge** (V1/V8) | 5 headless Playwright paths (`@playwright/test`, `channel: "chrome"`), trace on failure, fail-not-skip | 1–2 days | today "green" means whoever ran it felt like it; a skipped browser check is not a pass |

### Workaround now, documented (no code change)

| # | Finding | Workaround | Where it is written |
|---|---|---|---|
| W1 | `screenshot` fails without `restore: true` — the result carries `restored: undefined` (`index.js:823`) and DSH rejects it as non-lossless JSON (B1) | always pass `restore: true`; it captures the DSH window and crops to the tab | `noname-test` rule 2 · plan §7b |
| W2 | A read straight after click/navigate can return the previous page (B2) | `wait` for a selector, or re-read the same tab, before asserting | `noname-test` rule 1 |
| W3 | "Page failed to load" covers both a pending load and a 400 body (B3) | `curl` health/tenant endpoints first, then reload | `noname-test` Step 1 |
| W4 | Env changes need an API restart; plugin client bundles need a full DSH restart (R4/R5) | `.env` change → restart API only; batch plugin changes into one DSH restart | plan §12 |
| W5 | A minimised window suspends the webview, so reads fail (R6) | restore the window first; `restore: true` for capture | `noname-test` prerequisites |

### Deferred on a trigger

| # | Finding | Trigger |
|---|---|---|
| D1 | No project references / `incremental`, so 17 whole-graph typechecks (V3) | after F1–F4; do it when L1 feels slow. Biggest typecheck win, but 17 tsconfig edits |
| D2 | No `test.projects` (so `--project` is unavailable) and no shards (V7) | when a second runner exists, or L2 exceeds ~2 min |
| D3 | `tsx watch` may not detect changes on Node 24 (R1, [tsx#767](https://github.com/privatenumber/tsx/issues/767)) | 30-second test: touch an imported file and look for the restart line. If silent → `node --watch --env-file=.env`, which also fixes W4 |

### Not ours / upstream

| # | Finding | Action |
|---|---|---|
| U1 | The plugin serialises `undefined` into the screenshot result (root cause of B1) | one-line upstream fix `...(restore ? { restored: true } : {})`; send it, do not patch a profile package locally |
| U2 | The built-in browser rejects the DSH app origin, and tabs belong to sessions (B4/B5) | by design. Test the app, not the harness; use this session's own tab |

### The minimum viable pipeline, in order

1. **F1 + F2** (30 min) — two one-file corrections.
2. **Usage change, no code** (10 min) — fixers: `biome check --changed` → `pnpm --filter <pkg> typecheck` → `vitest run --changed --maxWorkers=4`; only the verifier runs a full-tree command.
3. **F3** (half a day) — `scripts/dev.mjs` with kill-by-port + `/health` readiness; prerequisite for any non-flaky E2E.
4. **F4** (1–2 days) — five Playwright paths, headless, trace on failure, fail-not-skip.
5. **D3 test** (30 s) — swap to `node --watch --env-file` only if watch proves silent.
6. **D1** (2–3 days) — project references, *after* the above, measured against the P0 baseline.
7. Everything else: use the workaround, keep the doc line, move on.

**What this buys:** a fixer hand-off that costs ≤60 s instead of a contended full-tree run; a stack start that is deterministic instead of "wait and see"; and one gate that can actually go red — the difference between "we ran something" and "it is verified".

---

## 14. Decision — script, skill, plugin, or none?

The question "do we need a skill or a DSH plugin to make this faster and keep control?" has a different answer per problem, because only one of the three mechanisms can actually enforce anything.

| Problem we hit | What solves it | Mechanism | Build? |
|---|---|---|---|
| Verification is too slow / too broad | `--changed`, `--filter <pkg>`, `--maxWorkers`, one full-tree owner | **Command discipline** (config + habit) | nothing |
| Stack state is ambiguous (ready? stale? port held?) | `scripts/dev.mjs`: kill-by-port, start three, wait `/health`, print ready | **Script** — an executable contract, no agent needed | ~half a day |
| Two agents fight over the same full run | a lock + the rule "only the verifier runs full-tree" | **Skill** (instructions) + one lock file | 30 min |
| A merge can go green while the UI is broken | 5 headless Playwright paths, fail-not-skip | **Test suite** (the gate) | 1–2 days |
| You want to *watch* the stack inside DSH | enable the shipped **experimental terminal bundle** — *"Let the agent run long-lived commands in terminals you can watch in the sidebar"* | **Existing optional bundle** (currently disabled) | 0 |

**So: one script, two small skill edits, one test suite. No new skill, and no new plugin.**

Reasons a new **skill** is the wrong shape: `noname-dev` already owns "start/restart/verify the stack" and `noname-test` owns "verify it in a browser". A third skill would split the entry point and force the agent to choose between three documents that overlap — the exact failure this repo's own audit keeps finding.

Reasons a **plugin** is not justified yet — a plugin earns its place only when at least one of these is true, and none is today:

1. you need **new tools** the model calls (`stack_start`, `stack_status`, `verify_run`) rather than a shell command;
2. you need a **UI surface** (stack state, log panel) beyond the sidebar terminal that already exists;
3. behaviour must run **without an agent** (watchdog, auto-restart, health attestation);
4. you must **share** it with other people/machines (a bundle), which also means pinning it.

And the costs are real and recently demonstrated: a plugin lives in the host, needs a patch layer and version discipline, and breaks on DSH upgrades — the sidebar browser plugin we installed is exactly that, and its screenshot action still returns `undefined` into a lossless-JSON contract.

**Revisit the plugin decision when** any of these becomes true: three or more people need the same orchestration, `dev.mjs` grows past ~200 lines with modes, stack state is needed *in the UI* rather than in logs, or the same orchestration must run headless on CI. The first step in that case is still not code: enable the terminal bundle and see whether watching a process in the sidebar is enough.

**What actually controls development speed** is not the number of tools but three levers we already measured: verification *scope* (the only lever that scales when agents are parallel), a *readiness signal* (removes the 2-minute race and the "restart again" loop), and *one gate that can go red* (rework, not typing, is what costs the days).

---

*New document. No file outside `docs/` was modified; no dependency, script, tsconfig or CI file was created. `scripts/smoke-browser.mjs`, `vitest.config.ts`, `biome.json` and the tsconfigs were read only. The three timings in §2 are single-run measurements on a quiet machine and will move ±30% under load — P0 exists to pin them down.*
