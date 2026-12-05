> **CLOSED AUDIT — deprecated 2026-12-04.** This document belongs to the code-quality audit programme, now closed.
> Do not pick work from it, do not reopen findings, and do not treat its status as current.
> Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.

---

# `@noname/cli` — audit

> **Scope:** 2 non-test modules, 417 lines, 0 tests. **Date:** 2026-11-26. **Status:** analysis only; no code changed.
> Read with: [rubric](01-SEVERITY-RUBRIC-AND-TAXONOMY.md) · [root causes](02-SYSTEMIC-ROOT-CAUSES.md)

## 1. Contract — what this package is for

The `noname` command: scaffold a project, start the local stack, check its health, and run the storefront eval.

| Module | Lines | Contents |
|---|---|---|
| [src/index.ts](../../../packages/cli/src/index.ts:1) | 101 | `commander` program: `init`, `dev`, `status`, `eval` (+ `composeEngine()` podman/docker detection) |
| [src/commands/eval.ts](../../../packages/cli/src/commands/eval.ts:1) | 316 | `noname eval` — the thin adapter over `@noname/eval`: arg parsing, credentials, cache, printing, gate recording |

**Public surface:** `package.json:7-9` declares `bin: { noname: "./dist/index.js" }` and `private: true`; the package
has no `exports` map and no `main`.

**Is it maintained?** Partly, and it has drifted in both directions:
- `typecheck`/`lint`/`format`/`test` scripts exist ([package.json:10-18](../../../packages/cli/package.json:10)) — the
  2026-08-07 finding "`@noname/cli` has no typecheck/lint/test scripts" (`docs/2026-08-07/MAINTAINABILITY.md:113`) is
  **fixed**, but `test` is `vitest run --passWithNoTests` and there are **0** test files.
- `--token` is still advertised in help ([index.ts:80](../../../packages/cli/src/index.ts:80)) although
  `docs/2026-11-07/EVAL-IDENTITY-RETIREMENT.md:17` records it as retired, and the parser never reads it (`CLI2-01`).
- `eval.ts` is genuinely maintained (cache keys, gate recording, reuse telemetry — most recently 2026-11-26 per
  `docs/2026-11-25/eval/`); `init`/`dev`/`status` are not.

**Who uses it:** **nothing in the repository.** `grep -rn "@noname/cli" --include=package.json` returns only its own
manifest; no root script invokes `noname`, and root `package.json` has no `bin` link. `docs/2026-10-24/RFC-EVAL-SERVICE.md:116`
documents `noname eval` as a human-run command, and every verification log in `docs/2026-11-07/` invokes it by hand.
So its real users are operators typing `noname eval …` against a local stack.

**Does it duplicate `scripts/*.ts`? Yes — one command out of four, and in a divergent way.** `scripts/` holds 19 tracked
tool files (3,717 lines: 13 `.ts` tools plus `.mjs` helpers, under `scripts/`, `scripts/init/` and `scripts/deploy/`), all
invoked from root `package.json` (`layouts:*`, `comms:*`, `init:zitadel`, `init:nango`, `migrations:classify`,
`deploy:client-r2`). The CLI's four commands map onto them as follows:

| CLI command | `scripts/` counterpart | Relationship |
|---|---|---|
| `noname dev` | root `pnpm dev` (= `pnpm --filter @noname/server dev`) | **diverged**: the CLI additionally runs `podman compose up -d` ([index.ts:48-50](../../../packages/cli/src/index.ts:48)); the repo's documented infra command is `pnpm rancher` / the runbooks |
| `noname status` | *(none)* | unique-ish: `GET /health` + `compose ps` |
| `noname init` | `scripts/init/*` (zitadel-oidc, platform-accounts, nango) | **inverted**: the CLI's `init` only prints two shell commands ([index.ts:15-19](../../../packages/cli/src/index.ts:15)); the real initialisers are scripts |
| `noname eval` | *(none)* | unique; the only command with real logic |

Count: **1 of 4** commands is unique and maintained (`eval`), **1** duplicates a root script with different behaviour
(`dev`), **2** are stubs or one-offs (`init` prints, `status` wraps two commands).

## 2. Findings

| ID | Sev | Class | Smell | Evidence | Root cause |
|---|---|---|---|---|---|
| `CLI2-01` | S3 | SM | Dead code / two argument parsers in one package | [index.ts:76-94](../../../packages/cli/src/index.ts:76) | RCC-1 |
| `CLI2-02` | S3 | AX | Inconsistent error taxonomy — seven `fetch` sites, three failure policies | [eval.ts:201-217](../../../packages/cli/src/commands/eval.ts:201) | RCC-2 |
| `CLI2-03` | S4 | DX | Comments as deodorant; a command that only prints | [eval.ts:104-111](../../../packages/cli/src/commands/eval.ts:104) | RCC-3 |

**Severity counts:** S1 × 0, S2 × 0, S3 × 2, S4 × 1.

## 3. Findings in detail

### `CLI2-01` — Sixteen flags are declared, fifteen are parsed, one is silently ignored, and one is undeclared
- **Symptom:** the two lists disagree in **both** directions. `--token` appears in `--help` and is never read, so an
  operator following older docs gets a run authenticated differently than they asked for, with no error. `--sample` works
  but is invisible in `--help`, so nobody discovers it. Any typo'd flag is ignored silently by both parsers.
- **Evidence:** `index.ts` declares **16** `.option(...)` calls
  ([index.ts:76-94](../../../packages/cli/src/index.ts:76)) — `Select-String '^\s*\.option\('` → 16 — including
  `--token` ([index.ts:80](../../../packages/cli/src/index.ts:80)). The action then ignores commander's parsed result
  entirely and re-parses argv by hand: `process.exitCode = await evalCommand(process.argv.slice(2))`
  ([index.ts:98](../../../packages/cli/src/index.ts:98)) → `parseArgs`/`get()` at
  [eval.ts:49-76](../../../packages/cli/src/commands/eval.ts:49). That parser knows **15** names
  (`tenant`, `api-base`, `machines-dir`, `max-routes`, `browser-endpoint`, `site`, `config`, `mode`, `drafts`,
  `no-cache`, `sample`, `release`, `platform-version`, `browser-fleet`, `json`) — `--token` is absent, `--sample` is
  extra. `--token`'s absence is corroborated by the retirement record
  (`docs/2026-11-07/EVAL-IDENTITY-RETIREMENT.md:17`, "CLI `noname eval --token`" → service-account key). The
  `.option()` calls are therefore decorative: their only effect is the help text.
- **Root cause:** RCC-1 — the command has two parsers and no single source for its flag set. `commander` is used for
  help and dispatch, and a hand-rolled `get()` loop is used for values, so a flag exists as long as someone remembers to
  add it in two places — one of which is invisible at runtime.
- **Impact now:** misleading help and a silent no-op credential flag. Because the hand parser scans the whole argv for
  `--name value`, a flag placed before its value in the wrong position silently falls back to a default
  ([eval.ts:54-56](../../../packages/cli/src/commands/eval.ts:54)) — no error, no warning.
- **Impact at 10×:** every new eval flag is a three-place edit (`.option`, `get`, `Options` type); the modes already
  drift (`--mode` is validated against `["dev","gate","agent"]` in two separate places,
  [index.ts:93](../../../packages/cli/src/index.ts:93) and [eval.ts:125-128](../../../packages/cli/src/commands/eval.ts:125)).
- **Fix:** delete the hand parser. Pass commander's parsed options into `evalCommand(opts)` (the action receives them as
  its argument), type them as `Options`, and let `.option()` be the only declaration. Delete `--token`. Add
  `.allowUnknownOption(false)` so a typo is an error. Invariant: *a flag exists exactly once, and an unknown flag never
  runs.*
- **OSS precedent:** the `commander`/`yargs` pattern of `program.opts()` flowing through `action(opts)` — Wrangler and
  Prisma both parse once and pass a typed object down; neither re-reads `process.argv` in a subcommand.
- **Effort / risk:** S / low; **Depends on:** none.
- **Do not:** keep `parseArgs` and add `--token` to it. That makes the list agree today and leaves two parsers.

### `CLI2-02` — Seven `fetch` sites with three failure policies: cache writes are silent, gate writes are fatal
- **Symptom:** if the eval cache is unreachable, runs silently recompute and record nothing — indistinguishable from a
  cold cache. If the gate record is unreachable, the same class of failure exits 1 and blocks the pipeline. There is no
  timeout on any call, so a hung API hangs the CLI after it has already spent minutes driving a browser.
- **Evidence:** seven bare `fetch` calls in one file (`Select-String -Pattern 'fetch\('` → 7): tenant resolve
  ([eval.ts:92-101](../../../packages/cli/src/commands/eval.ts:92)) fails with exit 2; cache get
  ([eval.ts:201-209](../../../packages/cli/src/commands/eval.ts:201)) returns `null` on any error **and** on non-OK;
  cache put ([eval.ts:211-217](../../../packages/cli/src/commands/eval.ts:211)) ends `.catch(() => undefined)`; results
  get ([eval.ts:221-230](../../../packages/cli/src/commands/eval.ts:221)) swallows and sets `cached = null`; results put
  ([eval.ts:278-283](../../../packages/cli/src/commands/eval.ts:278)) and reuse telemetry
  ([eval.ts:288-296](../../../packages/cli/src/commands/eval.ts:288)) both `.catch(() => undefined)`; only the gate record
  ([eval.ts:300-325](../../../packages/cli/src/commands/eval.ts:300)) reports and returns 1. Count: **7** call sites,
  **5** swallow, **2** fail — and the 5 that swallow are exactly the ones whose failure is a *correctness* signal (a
  gate that silently reused a stale result is worse than a failed gate).
- **Root cause:** RCC-2 — there is no client with a declared failure policy. Each call site writes its own `try`/`catch`
  and its own decision about whether an error matters, so the policy varies by the order in which they were added.
- **Impact now:** silent cache/telemetry loss; no timeout means a block in CI; and the `mode === "gate"` path shares the
  cache GET with `dev` ([eval.ts:174](../../../packages/cli/src/commands/eval.ts:174) forces `noCache` for gate, which is
  correct — but the *record* path is the only one that fails, so gate correctness rests on that single branch).
- **Impact at 10×:** the eval gate becomes a required CI step (per `docs/2026-11-07/EVAL-SERVICE-IMPLEMENTATION-PLAN.md`),
  so "the CLI hung" and "the cache lied" become pipeline incidents with no diagnostics — the CLI's only output in those
  cases is nothing.
- **Fix:** one small client in `src/http.ts`: `request(path, { method, body, timeoutMs = 10_000, policy: "required" |
  "best-effort" })`, where `best-effort` logs one line to stderr (`eval: cache unavailable — recomputing`) and
  `required` throws. The four cache/telemetry sites become `best-effort`; the gate record and tenant resolve become
  `required`. Invariant: *every network call declares whether its failure is fatal, and a swallowed failure is visible.*
- **OSS precedent:** `gh` (GitHub CLI) centralises this in `api/http.go` with an explicit retry/timeout policy per call
  class; Terraform's `http` client does the same. The pattern is one place where "did this matter?" is decided.
- **Effort / risk:** S / low; **Depends on:** `CLI2-01` (both touch `evalCommand`'s signature).
- **Do not:** add a retry loop around all six. A required call must fail fast; a best-effort call must not retry a dead
  cache.

### `CLI2-03` — A stale comment describes a dependency that no longer exists, and `init` only prints
- **Symptom:** a maintainer reads that the CLI depends on a server module and treats removing it as work; the dependency
  is already gone. And the command a new user runs first (`noname init`) does nothing but echo two shell commands, while
  the real initialisers live in `scripts/init/`.
- **Evidence:** [eval.ts:104-111](../../../packages/cli/src/commands/eval.ts:104) says "this makes the CLI depend on a
  server module. When an agent/machine credential exists, this should switch to a service-account assertion and drop the
  import" — but the file's imports are only `node:crypto`, `node:fs`, `node:path`, `node:url`, `dotenv/config` and
  `@noname/eval` ([eval.ts:1-20](../../../packages/cli/src/commands/eval.ts:1)); the comment also sits on top of
  `function format(results)`, which has nothing to do with credentials. The service-account switch it describes is
  already implemented (`createServiceAccountToken`, [eval.ts:144-149](../../../packages/cli/src/commands/eval.ts:144)).
  Meanwhile `init` is `console.log("Run from the repo root: pnpm install && cp .env.example .env")`
  ([index.ts:15-19](../../../packages/cli/src/index.ts:15)) — 2 lines of output, no action — and `dev` duplicates root
  `pnpm dev` while adding `podman compose up -d` ([index.ts:48-50](../../../packages/cli/src/index.ts:48)), an infra
  step the runbooks assign to `pnpm rancher`.
- **Root cause:** RCC-3 — the CLI is a fourth entry point (`bin`, root scripts, `scripts/*.ts`, per-package scripts) with
  no owner and no test, so its prose outlives its code and its commands outlive their purpose.
- **Impact now:** the stale block is a trap in the one file most likely to be read (the eval adapter), and `init`
  advertises scaffolding the CLI cannot do. A user who runs `noname dev` gets compose started implicitly, contradicting
  the documented "start infra with `pnpm rancher`" flow.
- **Impact at 10×:** four entry points that answer "how do I start/seed/verify this" differently is the definition of
  configuration sprawl; each new operator learns a different one.
- **Fix:** delete the stale comment block (it documents work that is done) and the misplaced attachment. Then either
  (a) make `init`/`dev`/`status` re-export the root scripts so there is one implementation
  (`init` → `scripts/init/*`, `dev` → `pnpm dev`, `status` → `scripts/status` if added), or (b) delete those three
  commands and keep the package as `noname eval` only — which is what it effectively is today. Option (b) is the smaller
  change and matches the evidence (1 of 4 commands is real).
- **OSS precedent:** Vercel's `vercel` CLI is a thin wrapper that *executes* project scripts rather than re-implementing
  them; Supabase's CLI shells out to `docker compose` with one documented lifecycle rather than a second one.
- **Effort / risk:** S / low; **Depends on:** none. **Do not:** move `init`'s two echo lines into
  `scripts/init/readme.ts` — the problem is that the command claims to act and does not.

## 4. What is already right (protect it)

- **`eval` is a genuine adapter, not a re-implementation.** Every check lives in `@noname/eval`
  ([eval.ts:9-20](../../../packages/cli/src/commands/eval.ts:9), [eval.ts:254-271](../../../packages/cli/src/commands/eval.ts:254)),
  and the file's own comment states the invariant: "the CLI and the future publish gate cannot disagree about what
  'verified' means" ([eval.ts:22-27](../../../packages/cli/src/commands/eval.ts:22)). Any refactor must keep the check
  logic out of this package.
- **Mode policy is encoded and defended**: `--drafts`/`--sample` are rejected outside `dev` with explanations
  ([eval.ts:129-136](../../../packages/cli/src/commands/eval.ts:129)), and `agent` mode deliberately returns 0
  ([eval.ts:343-345](../../../packages/cli/src/commands/eval.ts:343)). That is the audit's favourite kind of code — an
  invariant with a reason attached.
- **Cache policy is explicit** — `noCache` is forced for `gate` and reuse is reported separately
  ([eval.ts:173-176](../../../packages/cli/src/commands/eval.ts:173), [eval.ts:286-296](../../../packages/cli/src/commands/eval.ts:286)).
- **The container-engine fallback works and is documented** ([index.ts:32-42](../../../packages/cli/src/index.ts:32)):
  podman first, docker second, with the reason ("the platform is engine-agnostic") in the comment. Do not simplify it to
  `docker compose`.

## 5. Enforcement (make it stay fixed)

1. **`packages/cli/src/flags.test.ts`** (new): assert the set of `--flags` in `index.ts`'s `.option()` calls equals the
   set `parseArgs` reads (or, after `CLI2-01`, that `parseArgs` is gone). Fails on the `--token`/`--sample` divergence
   today.
2. **`.allowUnknownOption(false)` + one `--help` snapshot test** (`packages/cli/src/help.test.ts`): a typo'd flag exits 2
   with a message, and the help text is asserted so a removed flag cannot linger in it.
3. **`packages/cli/src/http-policy.test.ts`** (after `CLI2-02`): stub `fetch` to reject and assert (a) a `best-effort`
   call prints exactly one stderr line and does not throw, (b) a `required` call throws, (c) every call site passes a
   finite `timeoutMs`. Fails any new bare `fetch` added to `eval.ts`.
4. **`grep` gate in CI**: no `fetch(` outside `src/http.ts` (a one-line `! grep -rn "fetch(" packages/cli/src --include=*.ts
   --exclude=http.ts`). Same shape as the client's `lib/api.ts` rule in `PKG-client`.
5. **`package.json` decision**: either `bin` is exercised in CI (`pnpm --filter @noname/cli build && node dist/index.js
   --version`) or the `bin`/`dist` surface is dropped. A `bin` that nothing installs and nothing runs is how `dist/`
   stayed stale.

## 6. Not verified

- **Whether anyone runs `noname` from an installed bin.** No `bin` link, no `npm link`, and no root script exists in this
  checkout; the docs show bare `noname eval` invocations, which implies a global link on the author's machine. One-step
  check: ask the eval owners, or `cat ~/.npm/_global` / `pnpm list -g --depth 0 | grep noname` on a dev machine.
- **Whether `dist/` is current.** `packages/cli/dist/index.js` exists on disk but `dist/` is gitignored (`.gitignore`
  contains `dist/`) and `git ls-files packages/cli` lists only the 2 sources + 2 configs, so the directory is a stale
  local build artifact. Its contents were not compared against `src/`.
- **Whether the CLI's `--config` assertion file format is still what `@noname/eval` expects** — passed through as
  `AssertionConfig` without validation ([eval.ts:155-165](../../../packages/cli/src/commands/eval.ts:155)); the eval
  package was not audited here.
- **Whether `--mode gate` is wired into CI.** Documented as intended (`docs/2026-11-07/EVAL-SERVICE-IMPLEMENTATION-PLAN.md`)
  but no workflow file in this repository invokes the CLI.
