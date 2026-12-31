# L174 - independent skills: splitting-large-functions and progress-cleanup

**State:** both skills merged and pushed to `origin/main` at `e1660c77a5b33632b807c0dfb06e1f22f8a751d4`
(request `myc4ldsd-baf6513b`); final ledger closure merge follows
**Branch / base:** `lane/L174-independent-skills` @ `512a719dd953e6754f4901d87727adf6f9696158` (merged as
`e1660c77a5b33632b807c0dfb06e1f22f8a751d4`; base `0e2ee5e8ecd41310582baefeb0d03440fa192c99`; worktree
`C:\Workspace\noname-lane-L71`, reservation `L174-independent-skills`)
**Owns:** `.dsh/skills/splitting-large-functions/`, `.dsh/skills/progress-cleanup/`, `.gitignore`, this ledger

## Request and scope

The owner asked to check whether `C:\Workspace\noname-analysis\noname-analysis\splitting-large-functions` and
`C:\Workspace\noname-analysis\noname-analysis\progress-cleanup` are useful for Noname and, if so, add them.
Both are **independent, user-invoked skills**: no references from the coordinator/feature/debt skills, no
integration into the debt register or any other skill.

## Validation

- **splitting-large-functions: useful, added.** The procedure is sound for behaviour-preserving splits
  (measure, pin behaviour, name the jobs, move one job at a time, verify). It needed four corrections for this repo:
  1. Description now fires only when the user asks to split an oversized function or work through a backlog.
  2. Measurement: Noname currently has no `max-lines-per-function`/complexity rule in `bunfig.toml`
     (`[lint.rules]` only has the existing eslint-style rules); the skill records the function's source line span
     and says to use a linter only if that rule is added. (The 2026-11-27 TECH-DEBT assessment proposed such a
     rule but it was never adopted.)
  3. Verification is scoped to the touched packages/domains, matching lane gates; full gates stay at the
     coordinator's merge/wave boundary.
  4. "Stop and ask" and the separate-commits rule were changed to "stop and report" and separate changes, so the
     skill does not ask for permission or force extra commits contrary to the operating contract and lane flow.
- **progress-cleanup: useful, added.** It is directly relevant: `docs/progress/coordinator.md` is 1,930 lines by
  the script's `\n` count, with 99 blocks, 180 open-word lines and 30 lane files to account for, and carries
  multiple historical run/Resume sections. The script's byte-for-byte archive plan and coverage checks attack the
  real risk (unfinished work hidden in an archive). Changes made for the current repo state:
  1. The owner-approval stop in step 6 and the "owner's approval" wording in `apply`/the script were changed to a
     recorded authorising decision in `plan.json`'s existing `"approved"` field, per the contract's full-autonomy
     rule; owner questions remain only for genuine owner decisions that block an item.
  2. The safety check no longer treats the always-active host leases as an active job; it checks queued/running
     requests and active lane reservations instead, and records an `unconfirmed` item when another chat session's
     edits cannot be ruled out.
  3. Only `check`/`apply`/`verify` message wording changed; no validation logic was relaxed. `apply` still
     requires `check` to pass and `docs/progress` to be clean, and `verify` still proves byte-identical archives
     and full line coverage.
No cleanup was applied to the ledger in this change; that is a separate task.

## Files

- `.dsh/skills/splitting-large-functions/SKILL.md`
- `.dsh/skills/progress-cleanup/SKILL.md`, `.dsh/skills/progress-cleanup/scripts/cleanup.mjs`
- `.gitignore`: whitelist both skill directories (`.dsh/skills/*` is ignored by default).

## Decisions

| Date | Decision | Options considered | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-31 | Add both as independent project skills under `.dsh/skills/` | Put in `skills/` editor-agnostic tree; integrate into debt-coordinator; add only one | `.dsh/skills/progress-cleanup/` and `.dsh/skills/splitting-large-functions/`, no cross-references | DSH loads `.dsh/skills/`; the cleanup script hardcodes that path; user asked for standalone skills and no references; avoids a second divergent copy | Revert the lane commit |
| 2026-12-31 | Align the skills with the operating contract | Keep owner approval/ask gates; add as-is; adapt to recorded decision/report | Replace blocking approval asks with recorded decisions and stop-and-report; keep owner questions only for owner-only decisions | Contract authority paragraph says a conflicting skill is a defect; §5/§7 forbid asking permission for in-scope work | Revert the lane commit |
| 2026-12-31 | Do not run progress cleanup now | Run scan/plan/apply on the current ledger; only add the skill | Smoke-test `scan` and `check`; leave the ledger untouched | Owner asked to add the skill, not to rewrite the ledger; ledger changes are separate work | n/a |

## Checks / evidence

| Check | Command | Exit | Result |
|---|---|---|---|
| Docs site | `bun run docs:check` | 0 | 60 pages, 0 errors, 49 warnings |
| Cleanup script usage | `bun .dsh/skills/progress-cleanup/scripts/cleanup.mjs` | 2 | prints expected usage |
| Cleanup script scan | `bun .dsh/skills/progress-cleanup/scripts/cleanup.mjs scan` | 0 | 1,930 lines, 99 blocks, 180 open-word lines, 30 lane files; wrote `scan.md` and skeleton `plan.json` in ignored `.dsh/scratch/progress-cleanup/` |
| Cleanup script check | `bun .dsh/skills/progress-cleanup/scripts/cleanup.mjs check` | 1 | expected 25 problems on the skeleton plan (TODO sections/items); no crash |
| Whitespace | `git diff --check` | 0 | clean |
| Merge profile | `merge` request `myc4ldsd-baf6513b` for `lane/L174-independent-skills` | 0 | merged/pushed `e1660c77` (base `0e2ee5e8`, batch size 1, `pushed: true`); contracts/typecheck/lint/format exit 0; migration tests 22 pass / 0 fail / 172 assertions; affected tests 0 (docs-only diff) |
| DSH discovery | session skill catalog after merge | n/a | lists both `progress-cleanup` and `splitting-large-functions` |

No product code changed; docs-only/skills change needs no review unless the owner asks. No full gates, build or
live walk for this change.

## Resume

**Next action:** none for the skills: they are merged and pushed at `e1660c77` and load in the DSH skill catalog.
This docs-only ledger closure is the last merge; release the L174 worktree reservation after it lands.
