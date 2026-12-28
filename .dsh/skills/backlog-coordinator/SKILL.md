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

## 0. Host lease preflight — run before dispatching

One host has one **environment lease** and one **integration lease** (machine-local, untracked). They are the live
fences; run state is evidence. Before touching shared resources:

- Check the host registry; if **another** owner holds either lease, you are a worker/requester/analysis-only agent,
  not the coordinator. Own your lane worktree/branch, send `GATE REQUEST`, do not start the stack, reset data, run
  full gates, drive the browser or merge/push.
- If the leases are free or yours, acquire/renew **both** and record the owner/run/generation in the coordinator
  ledger. Only the integration holder merges/pushes `main`; only the environment holder operates stack/DB/browser.
- Modes are explicit: **analysis-only** (read-only, no lease), **solo run** (one active agent, no lane workers, same
  leases/gates/evidence; **reviews remain mandatory and uncapped**), **single-lead + lanes**, or **multi-lead**
  (several leads may prepare branches, one lease holder writes shared resources at a time).
- Worktrees are a **3-slot pool** enforced by reservation (Git itself has no hard limit). One worktree = one active
  lane/branch; release on merge/abandon; never share a worktree between concurrent agents.

## 1. Pin the inputs before the first command

Fill these in and write them at the top of the coordinator's state file. Everything below refers to them by name:

| Input | Meaning | Example |
|---|---|---|
| `BACKLOG` | the file that lists the work items and their status | `docs/<date>/RFC-BACKLOG-VERIFIED.md` |
| `CONTRACT` | the binding operating rules for agents | `docs/AGENT-OPERATING-CONTRACT.md` |
| `STATE` | the coordinator's durable evidence (not a lock) | `<state-dir>/runs/<run-id>/state.json` + `<state-dir>/current-run` (run-scoped; never committed) |
| `LEDGER_DIR` | one progress file per lane | `docs/progress/<lane>.md` |
| `PLAN` | lane plan / grouping doc | `docs/<date>/LANE-PLAN.md` |
| `GATE_CMD` | the project's full acceptance gate | `bun run verify` |
| `UI_CMD` | the project's accepted end-to-end UI/browser gate (a script if it exists, otherwise the documented live walk) | project-specific; never cite a removed gate |
| `WALK_DIR` | where walk evidence is written | `docs/<date>/WALK-<row>.md` |
| `HOST_LEASES` | machine-local environment + integration leases | `<state-dir>/control/leases.json` (schema is project-specific) |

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

**Scratch vs evidence.** The "no new top-level siblings" rule is about *temporary* output (`tmp/`, `regression/`,
`<feature>-export/`). **Tracked evidence is different**: plan, walk and closure documents belong in the repo's normal
doc place — a new dated folder (`docs/<YYYY-MM-DD>/`) is the project's convention, not junk, and `PLAN`/`WALK_DIR` may
point there. What must never happen is temporary files landing beside them.

### Scratch discipline: one folder, per run

Ad-hoc analysis, command output, screenshots and probe files go to **one designated scratch path**, never to new
top-level directories in the state dir or the repo:

```
<state-dir>/scratch/<run-id>/...     # this run's temporary files
```

- Create it once at run start; everything temporary goes inside it.
- Never create siblings like `tmp/`, `regression/`, `<feature>-export/` at the top level — they outlive the run and turn
  the working area into a junk drawer.
- **At close**: archive what is evidence (into the tracked snapshot/closure docs), delete `<state-dir>/scratch/<run-id>`,
  and check the working area holds only intentional, tracked material.

### Closing a run: archive first, then delete the live state

At closure the run directory is **moved out of the working area**; the snapshot is the archive:

1. Mark `state = complete`, clear lanes/locks, note the closure in the coordinator ledger.
2. `Copy-Item <state-dir>/runs/<run-id>/state.json docs/.../run-state-snapshots/<date>-close.json`.
3. **Commit the snapshot** (and any stale-before-reset snapshot) — archiving before deleting is the point: nothing is
   lost, and git is the retention policy.
4. **Delete** `<state-dir>/runs/<run-id>` (and any legacy single-file state), reset the `current-run` pointer to the
   closed run id or remove it.
5. Verify the working area is clean: the state dir holds only skills/scratch/tmp — no run directories, no live state.

Rationale: a finished run's state is evidence, not input. Keeping it in the (untracked) working area invites the exact
stale-resume mistake the run-scoped layout exists to prevent, and dead directories accumulate. If a later audit needs the
control panel, it is in git at the snapshot path.

### Preferred layout: one state file per run

A single shared `run-state.json` has to be checked for staleness every time. A **run-scoped** layout removes that class
of problem entirely:

```
<state-dir>/runs/<run-id>/state.json     # created fresh when that run starts; never reused
<state-dir>/runs/<run-id>/locks ...      # this run's locks/scratch
<state-dir>/current-run                  # "<run-id> <status>" pointer for humans/agents
```

Lifecycle:

1. **Start**: pick a run id (`<YYYY-MM-DD>-<slug>`), `mkdir <state-dir>/runs/<run-id>`, write the first `state.json`
   (generation 1, `base` = current origin/main, round 0, heartbeat now, empty locks/queue), update `current-run`.
2. **During**: only this run's files are touched — an older run's directory is inert, so no heartbeat/base check is
   needed and no stale lease can be adopted.
3. **Close**: mark `state = complete`, clear lanes/locks, copy `state.json` to the tracked snapshot folder
   (`<date>-close.json`), set `current-run` to `"<run-id> closed"`.
4. **Resume** (same run): read `current-run`; if it names a run whose heartbeat is fresh, continue it. If the pointer is
   missing or names a closed run, or the directory has an old heartbeat, **start a new run id** — never append to a
   closed run.
5. A legacy single-file state (like `.dsh/run-state.json`) may be migrated by copying it into a run directory, marking it
   closed, and starting the next run with a fresh one — once.

## 2b. Starting a new run — never resume stale state

Before dispatching anything, prove the state file belongs to a live run. A previous run's file is **evidence, not input**.

1. **Base drift**: compare `STATE.base` with `git rev-parse --short origin/main`. Different revision ⇒ the state is from an
   older tree; do not build lanes on it.
2. **Heartbeat age**: a `coordinator.heartbeatAt` hours/days old with no live worker means the run is dead, whatever
   `state` says.
3. **Phantom lanes**: entries still `building`/`claimed` from an earlier date are not evidence of work. Verify against
   `git worktree list` and `git branch --merged origin/main`; an unmerged branch with no process is idle, not active.
4. **Snapshot the stale file first** — it is the record of how the previous run ended:
   `Copy-Item STATE docs/.../run-state-snapshots/<YYYY-MM-DD>-stale-before-reset.json`.
5. **Write a fresh STATE**, never patch the old one in place: `coordinator.generation = old+1`, `state = running`,
   `round = 0`, `heartbeat = now`, `base = current origin/main`, `locks = {}`, `queue = []`, and lanes rebuilt from
   git (worktree list + merged tags) — not from the old claims.
6. **Record the handover** in the coordinator ledger (`LEDGER_DIR/coordinator.md`): previous run closed at <rev>,
   snapshot path, new generation, first planned lane.
7. **On closure**: mark `coordinator.state = complete`, clear lanes/locks, snapshot as `<date>-close.json`, commit the
   snapshot. Never leave a `building` lane behind — a future run reads that as active work.

Never copy a snapshot back over the live file: it resurrects stale claims and can mislead the real coordinator.

## 3. Lane model

- **Reuse worktrees before creating** — a fresh checkout costs a full install and is hard to delete on Windows.
  Retarget a finished one instead of making a folder:
  git fetch && git checkout -B lane/<id> origin/main && git reset --hard origin/main.
  Rules: keep at most **3** lane dirs and reserve a slot through the host control before use; never reuse a worktree
  whose branch has **unmerged** work (it must already be merged / tagged); one worktree = one active lane/branch;
  release the slot on merge/abandon; delete a used-up dir only when no lane is running in it — never delete an active
  worktree.
- **Push the integrator's main before basing a new lane.** An unpushed merge is invisible to the lane and it
  silently starts from stale code.
- Fresh worker agent per lane, `cwd` = the lane worktree; it owns `LEDGER_DIR/<lane>.md` exclusively.
- One declared extra path is acceptable; an undeclared one is scope creep.

### Environment-lease compute and shared-resource budget

Agents share one machine's CPU and RAM; an agent slot is not a compute budget. The **environment lease holder** is the only role allowed to operate shared infrastructure or start CPU-heavy whole-repo work:

- The environment lease holder starts, restarts or stops the shared API/edge/client services and databases, runs migrations/reset/seed, launches browser/devtools sessions, runs the full suite/full typecheck/full lint/full production build, runs the scale benchmark, and records final live walks. Lanes never start their own servers, watchers, databases or browsers to make a check pass.
- Lanes run only the scoped tests/lint/typecheck named in their brief. Treat CPU-heavy commands as capacity-limited: cap concurrent heavy commands across all lanes to a small explicit number in run state (default at most two on a 4-core/16 GB host), and let a full-tree command, benchmark or browser walk require an **exclusive** heavy slot. Agent count must never be used as the concurrency allowance for CPU work.
- Know which shared process is expensive. In a repo with `dev:stack`/watch mode, identify the process(es) that combine API + workers + scheduler and the port actually configured by the environment (do not assume an old port from docs). Do not duplicate that process per lane. A source watcher may restart on edits: never treat the shared stack as stable for live evidence while writers are active. Pause unnecessary watchers/browsers before final full gates/benchmark; restart once from the merged revision, then walk with writers stopped.
- Track heavy-job ownership in run state (lane, command, start/end, exit). If the API or another shared service becomes slow/unavailable, check infrastructure contention first using fresh observations. Never kill another writer's processes or edit another lane's files to free capacity. Retry only after readiness is confirmed.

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

## 5. Review protocol — mandatory gate

- **Dual review before merge**: Standards (typed errors, silent catches, casts, dead code, ratchets, tests that can
  fail) and Spec/DDD (meets the row, invariants in the right layer, no second writer, plan drift called out).
- Reviewers run the gates themselves and distinguish *reproduced* from *trusted*.
- Sequence rounds: findings → lane fixes → **delta re-review** pinned to the new revision; never re-review
  untouched code.
- A consolidated review after a big wave is a safety net, **not** a substitute for per-lane reviews.
  **Dual review is required and may not be skipped for speed, schedule or lack of reviewer capacity.** Skipping it
  is a failed gate, not an accepted residual risk. Unreviewed work with unresolved findings is not done.

## 6. Merge protocol (one integrator)

The integration lease holder is the only merger. Stage explicit paths (never `git add -A`, which can sweep another
writer's staged work); verify the tree and the lease generation before merging.

```bash
git -C <lane> log --oneline -1 && git -C <lane> status --porcelain=v1   # clean + expected revision
git merge --no-ff lane/<id> -m "merge(<lane>): <what and why>"
<scoped suites> ; <typecheck> ; <contract check>
git tag -f <lane>-merged <merged-revision>
```

Expect conflicts in aggregator files (registration lists, prompt maps). Resolve as unions with one canonical
comment; never silently drop a lane's registration.

### Wave gates, not per-merge gates

Lane scoped gates remain per lane. Do not run the full `GATE_CMD` and production build after every individual
merge. Batch them into one **wave gate** on the merged head per planned wave, and always before a live walk or
closure claim that depends on the wave; docs-only merges need no gate. If the wave gate fails, fix/merge and
rerun it before the walk or closure claim. Scoped lanes can miss cross-lane regressions — a required shell
label once broke only the full client suite — so keep the wave gate real evidence, just batch it.

## 7. Live verification (never skipped)

These steps are the **environment lease holder's**, run after implementation agents have stopped writing shared files:

Workers may queue a walk request with the project's walk command (row, claim, surface, needed environment, whether
it needs a fresh reset); only the environment lease holder claims/completes it with a **walk session** id. One
session can cover several walk IDs for a combined browser pass; the project's common walk document is the shared
notification/evidence surface and records session, stack SHA/generation, freshReset actual, result and evidence.

1. Apply migrations on the merged revision when the change touches schema/seed from scratch; reset+seed is
   explicit, not part of every walk.
2. Restart the stack from that revision with the **environment lease holder**; verify every port/forward the
   product needs and record the stack generation + SHA.
3. Run `UI_CMD` — the accepted browser walk, not "mostly".
4. Run the **change's own walk** and write `WALK_DIR/<row>.md`: commands/URLs, observed values, IDs, DB rows, and
   what is **not** proved (name environment limits individually). Record `freshReset` and the stack generation.
5. Update the walk index and only then flip the row to VERIFIED.

## 8. Defect loop

A failed walk is an accepted defect, not a rewrite: reproduce (request/response/DB row) → name `file:line` → fix
lane with the reproduction in its brief → merge → **re-run the same walk** → record before/after → flip the row.

## 9. Truth-up every round

`STATE` (round, lanes+revisions, walks, evidence) · host leases (environment/integration owner, run, generation,
expiry) · `LEDGER_DIR` (state, next action, decisions, gates, evidence) ·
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

```powershell
Copy-Item <state-dir>/runs/<run-id>/state.json docs/progress/run-state-snapshots/<YYYY-MM-DD>-<label>.json
```

The live file is `<state-dir>/runs/<run-id>/state.json`; `<state-dir>/current-run` is the pointer. A legacy
single-file state is migrated once, never copied back. The live host fence is `HOST_LEASES`, not `STATE`.

Label it close / wave-N / handoff; add a README.md beside it stating that the live file is the input and a
snapshot is evidence only (never copy a snapshot over the live state — that resurrects stale leases).

## 11. Completion checklist

- [ ] Every non-suspended row VERIFIED with a walk linked from the walk index.
- [ ] Standards + spec/DDD code reviews are signed off on the final revision; findings fixed and rechecked.
- [ ] Coordinator ran the full gate, build, and live UI/e2e gate on the final revision under the heavy-work budget; the key product journeys were re-walked there with writers stopped. Missing review or live evidence is not complete.
- [ ] Owner-only rows named with the exact owner action; skip/defer/suspend decisions recorded in the rows.
- [ ] Closure doc lists honest residuals, environment-blocked cases named individually.
- [ ] Scratch databases dropped, lanes/disk cleaned, stack healthy, worktrees pruned, state files untracked.
- [ ] Host integration/environment leases released (or explicitly handed off with generation recorded); worktree
      reservations released.
- [ ] Live `STATE` marked `complete` with no `building` lanes, and a `<date>-close.json` snapshot **committed**.
- [ ] Run directory deleted from the working area after archiving; state dir holds no live state or dead run dirs.
- [ ] Scratch deleted at close and `git status` reviewed: every remaining untracked entry is intentional
      (e.g. a concurrent writer's doc), not run debris.
