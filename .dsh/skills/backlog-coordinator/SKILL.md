---
name: backlog-coordinator
description: >-
  Drive an arbitrary RFC/product backlog to completion as one coordinator: pin the backlog and contract, group work
  into disjoint lanes, dispatch fresh worker agents, run dual reviews, merge sequentially behind full gates, and prove
  each change with the project's live acceptance gate plus the change's own walk from the merged revision. Includes
  lane-brief / review / walk templates, state-file conventions and a trap table. Project-specific paths are inputs,
  not assumptions.
whenToUse: >-
  When asked to work a backlog, finish a roadmap/RFC set, "run lanes until done", or take a large body of work from
  RFC rows to verified product — in any repository. For this repo's concrete paths/ports, also load the
  noname-backlog-coordinator overlay.
---

# Backlog Coordinator (generic)

One coordinator, many fresh workers, sequential merges, zero unverified claims.

## 1. Pin the inputs before the first command

Fill these in and write them at the top of the coordinator's state file. Everything below refers to them by name:

| Input | Meaning | Example |
|---|---|---|
| `BACKLOG` | the file that lists the work items and their status | `docs/<date>/RFC-BACKLOG-VERIFIED.md` |
| `CONTRACT` | the binding operating rules for agents | `docs/AGENT-OPERATING-CONTRACT.md` |
| `STATE` | the coordinator's durable state + lease | `.dsh/run-state.json` (never committed) |
| `LEDGER_DIR` | one progress file per lane | `docs/progress/<lane>.md` |
| `PLAN` | lane plan / grouping doc | `docs/<date>/LANE-PLAN.md` |
| `GATE_CMD` | the project's full acceptance gate | `pnpm verify` |
| `UI_CMD` | the end-to-end UI/browser gate | `node scripts/verify-ui.mjs` |
| `WALK_DIR` | where walk evidence is written | `docs/<date>/WALK-<row>.md` |

Rules that make the run honest:

- **Status vocabulary**: `OPEN → BUILT (walk owed — Wn) → VERIFIED`. A built feature without live proof is a walk,
  never "partial". Owner-only rows are `OPS / DEFERRED / SUSPENDED / SKIPPED` **with the exact owner action**.
- **State is not chat**: the coordinator's decisions, gates and evidence go to `STATE` + `LEDGER_DIR`; `WALKS.md`
  (or equivalent) is the single source for walk status.
- **State files are machine state**: keep `STATE`, locks and scratch out of version control; commit the product
  code, migrations, the backlog, the ledgers/walks and the repo's own skills.

## 2. Inventory and group by write scope

List every row with its status in one command (adapt the parser to `BACKLOG`'s table shape). Then:

- group items whose file sets are **disjoint** — those run concurrently;
- anything touching shared vocabulary (route tables, contracts, bootstrap/DI, prompt maps) is **one lane at a time**;
- write the grouping to `PLAN` and tell each worker *why* it waits or runs now;
- mark owner-only rows blocked with the exact action and evidence — do not invent an agent-side substitute.

## 3. Lane model

- **Reuse worktrees before creating** — a fresh checkout costs a full install and is hard to delete on Windows.
  Retarget a finished one instead of making a folder:
  git fetch && git checkout -B lane/<id> origin/main && git reset --hard origin/main.
  Rules: keep at most **3** lane dirs; never reuse a worktree whose branch has **unmerged** work (it must already be
  merged / tagged); delete a used-up dir only when no lane is running in it — never delete an active worktree.
- **Push the integrator's main before basing a new lane.** An unpushed merge is invisible to the lane and it
  silently starts from stale code.
- Fresh worker agent per lane, `cwd` = the lane worktree; it owns `LEDGER_DIR/<lane>.md` exclusively.
- One declared extra path is acceptable; an undeclared one is scope creep.

## 4. Lane brief template

```markdown
Read <CONTRACT>, <LEDGER_DIR>/<lane>.md (this brief), and the spec of record.
ROOT CAUSE already measured: <file:line, symptom, mechanism>. State it before code.
SCOPE: <exact paths>. FIX: <behavioural requirements, not "make tests pass">.
TESTS: parent-failing proof (run the new tests against the pre-change tree; record the failures), then green.
GATES: scoped typecheck + lint + touched suites (commands → exit codes in the ledger). The full gate is the coordinator's.
CONSTRAINTS: no schema/migration unless the row needs it; no other domain; no long-running servers/browser; no push.
LEDGER: reproduction, root cause, decisions (alternatives + named OSS precedent), fix, gates, re-walk recipe.
```

Demand **evidence, not adjectives**: commands, exit codes, counts, IDs, `file:line`.

## 5. Review protocol

- **Dual review before merge**: Standards (typed errors, silent catches, casts, dead code, ratchets, tests that can
  fail) and Spec/DDD (meets the row, invariants in the right layer, no second writer, plan drift called out).
- Reviewers run the gates themselves and distinguish *reproduced* from *trusted*.
- Sequence rounds: findings → lane fixes → **delta re-review** pinned to the new revision; never re-review
  untouched code.
- A consolidated review after a big wave is a safety net, **not** a substitute for per-lane reviews. If you skip
  them, say so in the closure and record the residual risk.

## 6. Merge protocol (one integrator)

```bash
git -C <lane> log --oneline -1 && git -C <lane> status --porcelain=v1   # clean + expected revision
git merge --no-ff lane/<id> -m "merge(<lane>): <what and why>"
<scoped suites> ; <typecheck> ; <contract check>
git tag -f <lane>-merged <merged-revision>
```

Expect conflicts in aggregator files (registration lists, prompt maps). Resolve as unions with one canonical
comment; never silently drop a lane's registration.

## 7. Live verification (never skipped)

1. Apply migrations on the merged revision.
2. Restart the stack from that revision; verify every port/forward the product needs.
3. Run `UI_CMD` — must be fully green (e.g. 6/6), not "mostly".
4. Run the **change's own walk** and write `WALK_DIR/<row>.md`: commands/URLs, observed values, IDs, DB rows, and
   what is **not** proved (name environment limits individually).
5. Update the walk index and only then flip the row to VERIFIED.

## 8. Defect loop

A failed walk is an accepted defect, not a rewrite: reproduce (request/response/DB row) → name `file:line` → fix
lane with the reproduction in its brief → merge → **re-run the same walk** → record before/after → flip the row.

## 9. Truth-up every round

`STATE` (round, lanes+revisions, walks, lease) · `LEDGER_DIR` (state, next action, decisions, gates, evidence) ·
walk index · issue log (`E-…` mechanism + symptom + fix evidence) · closure doc (gates, walks, owner-only rows,
honest residuals).

## 10. Trap table (check these first when something is bizarre)

| Symptom | Usual root cause | Fix pattern |
|---|---|---|
| A save returns 200 but the wrong row changes / data lost | first-match routing; a sibling route shadowed the specific one | distinct path or specific-first registration; assert the 200 *and* the absence of the bogus row |
| Edit succeeds, stored JSON unchanged, UI claims success | the UI action layer dropped a `null`/empty param | send an explicit command shape; re-read from the server |
| ORM error reading `.constructor` of null | an internal object with a **null prototype** reached the adapter | copy into a plain object at the boundary; regression-test the prototype |
| Provider rejects the request but payload looks right | missing/incorrect `Content-Type` on a pre-encoded body | set it centrally in the operation call path |
| `Cannot access 'X' before initialization` | ESM cycle: registry ↔ module | one-way edge + aggregator that imports the registry first |
| 500 after a rename | code renamed but a migration missed a table/column; DB-gated tests skip without `DATABASE_URL` | audit code schema names vs the live DB; add migration + rehearsal |
| Lint gate flags ordinary English | a vocabulary scan matches the literal word | rephrase prose; keep the gate strict |
| Disk full during commit | deep `node_modules` + caches | package-store prune, clear caches, fast recursive delete |
| A lane reports an unknown revision | main merge not pushed | push before basing the lane |
| Tests pass, product path fails | in-memory fakes bypassed the adapter | every change gets a live walk from the merged revision |

## 10b. Snapshot the state at milestones

STATE stays untracked, but at a milestone/closure commit a **read-only copy** so the run history is reviewable:

`powershell
Copy-Item .dsh\run-state.json docs/progress/run-state-snapshots/<YYYY-MM-DD>-<label>.json
`

Label it close / wave-N / handoff; add a README.md beside it stating that the live file is the input and a
snapshot is evidence only (never copy a snapshot over the live state — that resurrects stale leases).

## 11. Completion checklist

- [ ] Every non-suspended row VERIFIED with a walk linked from the walk index.
- [ ] Full gate, build, and UI gate all green on the final revision; the key product journeys re-walked there.
- [ ] Owner-only rows named with the exact owner action; skip/defer/suspend decisions recorded in the rows.
- [ ] Closure doc lists honest residuals, environment-blocked cases named individually.
- [ ] Scratch databases dropped, lanes/disk cleaned, stack healthy, worktrees pruned, state files untracked.
