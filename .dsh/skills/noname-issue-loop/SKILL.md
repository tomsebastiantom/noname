---
name: noname-issue-loop
description: >-
  The gate-parallelism and reviewed-round protocol for Noname: what may run concurrently (lint, typecheck,
  contracts, tests, live browser) without producing a lying result, and how a round ends in one reviewed
  commit. The 2026-11-26 code-quality audit pack this skill once targeted is CLOSED - do not use it to find
  audit work (see docs/AUDITS-CLOSED.md).
whenToUse: >-
  When deciding whether checks (build, typecheck, tests, live browser, reviews) can run in parallel or in
  subagents, when a gate result looks wrong after parallel work, or when a round must end in a reviewed
  commit. Not for finding work: the audit pack is closed; the current backlog is
  docs/2026-12-04/RFC-BACKLOG-VERIFIED.md.
---

# Noname issue loop — attack mode

> **STATUS 2026-12-04: the audit pack is CLOSED.** 187 FIXED / 1 PARTIAL (production bucket policy) / 2 SKIPPED
> (external IdP, credential rotation) / 0 OPEN. Do not use §1 to find work — there is none. Current backlog:
> `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`; lane plan: `docs/2026-12-04/LANE-PLAN.md`; closure index:
> `docs/AUDITS-CLOSED.md`. §3 (gate parallelism), §5 (failure smells) and the round shape still apply to
> product lanes; only the "find a finding" entry point is gone.
> **Operating contract:** `docs/AGENT-OPERATING-CONTRACT.md` — root cause, decisions with architecture + OSS
> precedent, no partial work, review and live e2e never skipped, progress written to `docs/progress/<id>.md`.

One workstream in flight. Every round ends in a reviewed commit on `main`. This skill is the checklist plus the
concurrency rules, because the two have been confused before.

## 1. The loop (do not reorder)

1. **Quote the requirement.** Take the workstream's acceptance line from
   `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md` and the RFC section it names. The 2026-11-26/28 audit files are
   closed history, not a work queue.
2. **Root cause + why the fix is the shape**, not a patch. One short paragraph; if you cannot say it, you do
   not understand the defect yet.
3. **Fix at the root.** No compatibility shims: move the code, delete the old path, update every caller.
4. **Evidence.** A test that fails on the parent commit. If only a *shape* can be pinned (contracts, schemas,
   census counts), say so in the docblock and name the limitation — §48 forbids dressing a shape pin up as
   behavioural proof. Docblock claims are the first thing reviewers disprove: write them **after** running the
   parent comparison, and name each case individually ("two of five fail on the parent: …").
5. **Scoped gates** → **full gates at the coordinator's wave boundary** → **live gate** (§3 for the matrix).
   Full gates run once on the merged head per wave, not after every lane merge; docs-only merges need none.
6. **Dual review before every commit**: Standards + Spec in parallel subagents, pointed at the **last pushed
   commit** and told the change is uncommitted. Fix every finding at root cause, rerun affected gates. For
   server/domain/aggregate/layering/repository changes, also run `ddd-code-reviewer`; P0 blocks, P1 is fixed,
   P2 is recorded.
7. **Record**: update the workstream row in `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md` or the lane handoff
   (no `AUDIT-STATUS.json` writes - the pack is closed), commit `type(scope): summary (workstream id)`, push `main`.

A row is never marked fixed on a test that passes on the parent. PARTIAL stays PARTIAL when the remainder
needs the owner (decisions, `bun install`, credential rotation, DDL).

## 2. What review keeps finding (check these before asking)

- **Descriptor method/path vs registration.** Schemas are exercised by `parseWire`; the `method`/`path` half is
  not. Three rounds found wrong mounts or an `addVariant` declared POST while the router registers PUT.
  Contract tests must assert `.toMatchObject({ method, path })` for at least one route per table.
- **Schema transcribed from the wrong source.** A pointer schema copied from the table instead of the mapper
  invented an `id` and dropped `updatedAt`: every real pointer answered 500. Always read the mapper.
- **Optionals that encode test-only concessions.** If a column is `NOT NULL DEFAULT`, the wire field is
  required; making it optional means the schema can never catch the drift it exists for.
- **A field the producer writes but the schema omits** → zod strips it. Compare against the write path, not
  against the type.
- **Evidence inflation.** "All cases fail on the parent" when one does; a drift test whose `onError` stub
  supplies the status it asserts; fixtures edited to pass the parse without saying so in the commit.

## 3. Gate parallelism — what is safe, with measured costs

**One coordinator owns the shared resources.** The stack (API/edge/client/port-forwards), the full suite, the one
browser and live verification belong to the coordinator. Lanes run only scoped, worktree-local checks and return a
`GATE REQUEST`. See `docs/2026-12-04/AGENT-CONTROL-PLANE.md`; the table below is the coordinator's concurrency
plan, not a licence for every agent to run everything.

Measurements on this machine (Windows, Node 24, warm):

| gate | command | cost | writes? | needs live stack? |
|---|---|---|---|---|
| lint | `bun run lint` | ~8 s | no (`--write` does) | no |
| typecheck | `bun run typecheck` | ~34 s | no | no |
| contract gates | `bun run check:contracts` | ~2 s | no | no |
| unit/integration | `bun --no-env-file test packages/...` | ~179 s (≈150 s import, ≈18 s tests) | no | no |
| live e2e | DSH sidebar browser walk (see `noname-test`) | minutes | no | **yes** (3300/8787/5173) |
| build | `bun run build` | ~29 s | writes `dist/`, `.next`, etc. | no |
| review axes | subagent ×2 | minutes | **must not write** | no |

Rules that follow from the numbers:

1. **Parallelise read-only gates freely.** lint, typecheck, contract gates, the test run and the live check can
   all be in flight at once; they contend for CPU but not for the tree. Wall time becomes ≈ max, not sum
   (~60 s for the four fast ones while the test run holds the CPU).
2. **Never run two writers.** `bun run fix`, `route-contracts --write`, `boundary-casts --write`,
   `path-literals --write` and `git add/commit` rewrite the same files. Serialise them, and run the
   read-only gates **after** the last write, never before: a green run against pre-write files is not
   evidence (this repo's snapshots are rewritten by almost every contracts round).
3. **A second full `bun --no-env-file test` does not help.** 84 % of its cost is module import; a duplicate run doubles
   CPU for the same information. Sharding by package directory is only worth it when the machine has spare
   cores and the run is the bottleneck — start new work instead.
4. **Build and live e2e can overlap** only if the running edge serves the *source* build, not `dist/`. When in
   doubt: build first, then e2e; a stale `dist` makes e2e lie.
5. **Reviews run in parallel with gates, pinned to a commit.** They must read `git show <sha>` or the
   index, never the moving worktree — otherwise a review that lands mid-edit describes a tree that never
   existed. Their verdicts apply to that commit only; re-run after any fix.
6. **Subagent reviewers must not write into the tree.** One left `packages/contracts/src/.tmp-spec-check/`
   with its own copy of a test; the next full run reported three failures that did not exist in the real
   tree. Before trusting a red run after parallel work: `git status --porcelain`, and check the failing paths
   belong to this repo.
7. **A "gate runner" subagent is worth it for output volume, not speed.** Delegate the full `bun --no-env-file test` (or
   build) when the output would flood the main context, and require it to return: exit code, the failing test
   names verbatim, and the counts line. Never let it summarise without the verbatim failure text.
8. **Batch full gates at wave boundaries.** Keep scoped gates per lane; the coordinator runs the full
   test/typecheck/lint/contract suites and the build once on the merged head per planned wave (and before closure
   or a walk that claims the wave), never after every individual merge. A failed wave gate is fixed and rerun
   before the walk. The full suite catches cross-lane regressions: a required shell label once broke only the
   full client suite.

## 4. Cheapest honest ordering for a normal round

```text
edit → scoped typecheck + changed test file            (~40 s, serial after edits)
      → dual review (parallel, pinned to HEAD)          ┐
      → full test run (background)                      ├─ concurrent, read-only
      → lint + contract gates                           ┘
      → apply review fixes → rerun the affected gates
      → snapshot writers (serial) → lint → contracts
      → full typecheck → full tests → live e2e
      → lane handoff + backlog row, commit, push
```

The reviews are the long pole; overlapping them with the test run saves a few minutes per round. Overlapping
two test runs, or a writer with a reader, saves nothing and produces false results.

## 5. Failure smells after parallel work

- Red tests naming files you did not touch → check for scratch directories and stale snapshots.
- `check:contracts` fails on counts → a `--write` ran before it, or a snapshot was regenerated from a
  half-edited tree; regenerate after the last edit and re-run.
- Live gate 504s → the edge worker died; restart it (`noname-dev`) rather than running it again.

## 6. Fan-out that actually pays (learned 2026-12-01)

Delegate for *independence and context isolation*, never to duplicate a run:

| work | who | why |
|---|---|---|
| two review axes | 2 subagents, always | independent readings; the long pole, so overlap with gates |
| one domain slice | 1 subagent per slice, only if slices touch disjoint files | avoids the same tree being edited twice |
| full test run / build | 1 gate-runner subagent | output volume; require exit code + verbatim failures + counts |
| live e2e | never delegated silently | it needs the stack up; whoever owns the round must see 6/6 |

Hard rules that came out of failures, not theory:

- **A subagent that writes is a writer.** Serialise it against every other writer, and never let two own the same file.
- **Reviewers read a commit, not the worktree.** `git show <sha>` or the index; a review landing mid-edit describes a tree that never existed.
- **A red run after parallel work is suspect until proven local.** Check `git status --porcelain` for scratch directories first — one reviewer's `.tmp-spec-check/` produced three phantom failures.
- **Do not parallelise duplicate work.** Two full test runs cost 2× CPU for one answer; 84 % of the run is import.
- **Live browser e2e is a required completion step**, every round: drive DSH's sidebar browser on the merged
  head (see `noname-test`); `scripts/verify-ui.mjs` was removed on 2026-12-14. A round that skips it is
  unverified, not fast.
