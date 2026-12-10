---
name: noname-backlog-coordinator
description: >-
  Drive the whole Noname product backlog to completion as a single coordinator: inventory the backlog, group
  work into disjoint lanes, dispatch fresh subagent workers, run dual reviews, merge sequentially behind full
  gates, and prove each change with the live 6/6 gate plus the change's own walk from the merged SHA. Includes
  the lane-brief / review / walk templates and the traps learned on the real 2026-12 backlog run.
whenToUse: >-
  When asked to "work the backlog", "finish the roadmap/RFC backlog", "run lanes until done", or to take a
  large multi-week body of work from RFC rows to verified product. Also when resuming such a run: read
  docs/progress/coordinator.md and .dsh/run-state.json first.
---

# Noname Backlog Coordinator

One coordinator, many fresh workers, sequential merges, zero unverified claims.

## 0. Read the contract before the first command

- `docs/AGENT-OPERATING-CONTRACT.md` — binding rules (root-cause only, dual review, gates, live walks).
- `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md` — the backlog rows and their status vocabulary.
- `docs/2026-12-04/LANE-PLAN.md`, `AGENT-CONTROL-PLANE.md`, `COORDINATOR-CONTINUITY.md`.
- `docs/progress/coordinator.md` + `.dsh/run-state.json` — state, lease, queue; if resuming, reconcile a
  concurrent writer first (no two integrators).

Status vocabulary that keeps honesty: **OPEN → BUILT (walk owed — Wn) → VERIFIED**. A finished feature that
lacks live proof is a *walk*, never a "partial". Owner-only or owner-decided rows are **OPS / DEFERRED /
SUSPENDED / SKIPPED** with the exact owner action in the row.

## 1. Inventory and group

```bash
node -e "const t=require('fs').readFileSync('docs/2026-12-04/RFC-BACKLOG-VERIFIED.md','utf8').split('\n');
for(const l of t){ if(/^\| [A-Z]+[0-9]+ /.test(l)){ const c=l.split('|').map(s=>s.trim()); console.log(c[1].padEnd(4), c[3].slice(0,80)); } }"
```

Group by **write scope**, not by theme: two lanes may run concurrently only if their file sets are disjoint.
Anything touching shared vocabulary (route tables, contracts, bootstrap) is one lane at a time. Write the
grouping to `docs/2026-12-04/REMAINING-WORK-GROUPS.md` and tell every worker why it waits or runs now.

## 2. Lane model

- **Worktrees: reuse before creating.** `C:\Workspace\noname-lane-L<N>`; retarget a merged one:
  `git fetch origin && git checkout -B lane/L<M> origin/main && git reset --hard origin/main`. Keep ≤3–4
  active lanes; never reuse a worktree whose branch is unmerged.
- **Push the integrator's main before basing a new lane** — a merge you did not push is invisible to
  `origin/main`, and the lane silently starts from stale code (this happened; the lane then "reported" an
  older SHA).
- Fresh subagent per lane (`subagent` with `cwd` = the worktree). The worker writes its own
  `docs/progress/L<M>.md`; nobody else edits it.
- One declared extra path is fine; an undeclared one is scope creep.

## 3. Lane brief template (paste this into the subagent prompt)

```markdown
Read docs/AGENT-OPERATING-CONTRACT.md, docs/progress/L<N>.md (this brief), and the spec of record.
ROOT CAUSE already measured: <file:line, symptom, mechanism>. State it before code.
SCOPE: <exact paths>. FIX: <behavioural requirements, not "make tests pass">.
TESTS: parent-failing proof (run the new tests on a stashed tree; record failures), then green.
GATES: scoped typecheck + biome + the touched suites (commands → exit codes in the ledger). Full suite is mine.
CONSTRAINTS: no schema/migration unless the row requires it; no other domain; no servers/browser; no push.
LEDGER: reproduction, root cause, decisions (alternatives + named OSS precedent), fix, gates, re-walk recipe.
```

Ask for **evidence, not adjectives**: exact commands, exit codes, counts, IDs, file:line.

## 4. Review protocol

- Every lane gets a **dual review before merge**: one Standards reviewer (typed errors, silent catches, casts,
  dead code, ratchets, tests that can fail) and one Spec/DDD reviewer (does it meet the row, invariants in the
  right layer, no second writer, plan drift called out).
- Reviewers run the gates themselves; they must say what they reproduced vs took on trust.
- Sequenced rounds are normal: **round N findings → lane fixes → delta re-review** pinned to the new SHA. Keep
  one delta review per round; do not re-review untouched code.
- A consolidated review at the end of a large wave is a safety net, **not** a substitute for per-lane reviews —
  if you merge without them, say so in the closure and record the residual risk.

## 5. Merge protocol (sequential, one integrator)

```bash
# in the lane worktree, after the worker reports
git -C <lane> log --oneline -1 && git -C <lane> status --porcelain=v1     # clean + expected SHA
# in C:\Workspace\noname
git merge --no-ff lane/L<N> -m "merge(l<N>): <what and why>"
git status --porcelain=v1 | Select-String '^UU'   # resolve only with the integrator's judgement
<scoped suites> ; pnpm -r typecheck ; pnpm check:contracts
git tag -f l<N>-merged <merged-SHA>
```

Expect conflicts in the **aggregator files** (a registration list, a prompt/briefs map). Resolve by keeping the
union and one canonical comment; never drop a lane's registration silently.

## 6. Live verification (never skipped)

1. Apply migrations: `DATABASE_URL=... pnpm --filter @noname/server db:migrate`.
2. Restart the stack from the merged SHA: API `:3100` (workers on), edge `:8787` (exactly one wrangler), client
   `:5173`; verify the three port-forwards (ZITADEL 8080, ClickHouse 30124, S3 30900).
3. `node scripts/verify-ui.mjs` → must be **6/6**.
4. Run the **change's own walk** from the merged SHA and write `docs/2026-12-08/WALK-<row>.md`:
   commands/URLs, observed values, IDs, DB rows, and what is **not** proved (environment limits named).
5. Update `docs/progress/WALKS.md` and flip the backlog row to VERIFIED only then.

Walk recipes that proved useful: cart→real Stripe checkout→signed Nango webhook (`payment_status=paid`,
`amount_total`)→`paid`→refund→`refunded`→invalid **400**; signup→verify→provisioning **all five steps incl.
invite**; replay sweep dry-run count = applied count, converge 0, orphan blobs deleted ⇒ rows removed.

### Environment facts on this host (measure, don't assume)

- API boot takes **60–100 s** under load; do not conclude "down" before that. Edge similarly slow.
- **One** wrangler/workerd only: stale supervisors fight over `:8787` and the health check flaps. Kill the
  node-wrangler tree *and* orphan `workerd.exe`, then start once.
- Stop the API by killing its **whole watcher tree**; a second watcher silently fails to bind.
- One shared sidebar browser: a **lease** (one tab, ≤3, hand back at `/login`) and never open a tab per
  assertion. React controlled inputs need the native-setter trick (`Object.getOwnPropertyDescriptor(...).set`
  + `input` event) because synthetic typing is dropped.
- `git stash` is repo-global across worktrees — never use it for parent-red proofs; copy files aside first.
- `biome check --write <paths>` can be a no-op here; verify with read-only `biome check` after hand-formatting.
- Disk: `node_modules` are **pnpm hardlinks** — deleting lane trees frees little; the store prune and caches
  (`npm`, `pip`, `%TEMP%`, Cypress) are the real reclaim. `C:\Workspace\cleanup-lanes.ps1` (v6.1) does fast
  robocopy deletes with `-NodeModulesOnly`.

## 7. Defect loop

A walk that fails is **an accepted defect**, not a rewrite:

1. reproduce with exact request/response/DB row, name the file:line,
2. open a fix lane (`DEF-…` in the brief) with the reproduction,
3. merge, **re-run the same walk**, record PASS with the before/after,
4. only then flip the row.

## 8. Truth-up each round

- `docs/progress/coordinator.md`: state, next action, decisions, gates, evidence (not chat).
- `.dsh/run-state.json`: `coordinator.round`, lanes + SHAs, walks, browser lease.
- `WALKS.md` is the only place a walk's state lives; backlog rows point at it.
- `ISSUES.md`: one row per real defect (`E-…`), with mechanism, symptom, fix evidence.
- Closure doc `docs/2026-12-08/FINAL-CLOSURE.md`: gates run, walks run, owner-only rows, honest residuals.

## 9. Traps we actually hit (check these first when something is bizarre)

| Symptom | Root cause | Fix pattern |
|---|---|---|
| A save returns 200 but the wrong row changes / data lost | Hono routing is **first-match**; a sibling route shadowed the specific one | make the resource path distinct or register specific routes first; test the 200 *and* the absence of the bogus row |
| Admin edit succeeds but JSONB unchanged, UI claims success | `@json-render/core` maps `null` action params to `undefined` | send an explicit command/removal shape; re-read from the server |
| Drizzle throws `Cannot read properties of null (reading 'constructor')` | an internal object with a **null prototype** reached a storage adapter | copy into a plain object at the boundary (`{ ...value }`), regression-test the prototype |
| Stripe answers 400 "check your POST content type" | a pre-encoded form body was sent without `Content-Type: x-www-form-urlencoded` | set the header centrally in the operation call path |
| `ReferenceError: Cannot access 'X' before initialization` | ESM cycle: a registry imports a module that imports the registry | one-way edge + an aggregator that imports the registry first (`tools/modules.ts` pattern) |
| Admin pages 500 after a rename | the rename swept **code** but a migration missed a table/column (DB-gated tests skip without `DATABASE_URL`) | audit **code pgTable names and columns vs the live DB**, add the missing migration + rehearsal |
| Vocabulary scan fails on ordinary English | it flags the literal word (e.g. “state machine”, “this machine”) | say “host”/“state graph”; keep the gate strict |
| `Out of disk` during commit | deep node_modules + caches | `pnpm store prune`, clear npm/pip/temp/Cypress, robocopy delete |
| A lane reports a SHA you do not recognise | main merge not pushed | `git push` before basing the lane |
| Tests pass but the product path fails | in-memory fakes skipped the real adapter | the rule: any change gets a **live walk** from the merged SHA |

## 10. Completion checklist

- [ ] Every non-suspended backlog row VERIFIED with a walk linked from `WALKS.md`.
- [ ] `pnpm verify` 0, `pnpm -r build` 0, `verify-ui` 6/6, A5 + G3 (or their equivalents) re-walked on the head.
- [ ] Owner-only rows named with the exact owner action; owner decisions (skip/defer/suspend) recorded in the rows.
- [ ] Closure doc lists honest residuals (environment-blocked cases named individually).
- [ ] Scratch DBs dropped, lanes/disk cleaned, stack healthy, worktrees pruned.
