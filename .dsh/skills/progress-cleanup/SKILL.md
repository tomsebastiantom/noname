---
name: progress-cleanup
description: >-
  Shorten docs/progress/coordinator.md to a one-page current state and move its history, byte for byte, to archive files. Use only when the owner asks to clean up, shorten or archive the coordinator progress file, or says it is too long, stale, or shows more than one current run or Resume.
---

# Progress cleanup

Turn `docs/progress/coordinator.md` into one page that says what is true now. Its old text moves unchanged to
`docs/progress/coordinator-archive-<id>.md`.

The main risk is not lost text. It is **unfinished work hidden in an archive**.

You decide; the script does the rest. Never copy, retype or reformat ledger text yourself: the file contains
control characters that editors change.

```bash
bun .dsh/skills/progress-cleanup/scripts/cleanup.mjs scan|check|apply|verify
```

Working files are in `.dsh/scratch/progress-cleanup/` (ignored by git): `scan.md`, `plan.json`,
`coordinator.new.md`.

**Rules**

- `docs/AGENT-OPERATING-CONTRACT.md` is binding. Only the active coordinator runs this skill.
- Change only `coordinator.md`, its archives and `discoveries.md`. Report problems in other files; do not fix them.
- Change nothing under `docs/` until `check` prints OK and the decision authorising the move is recorded in `plan.json`.
- Never edit the script to make a check pass.

## 1. Check that it is safe

1. `git status --porcelain -- docs/progress` must print nothing. If it prints something, stop: another write is in
   progress; leave it untouched.
2. Run `bun run lead status --json`. If a request is queued or running, wait for it to settle before moving. Host
   leases are always held by the service, so do not treat them as work. Check `bun run env worktree status --json`
   for active lanes. If the service is down, say so in the plan and continue.
3. `lead status` does not show other chat sessions. Check worktree reservations and git; if you still cannot tell
   whether another session is editing `docs/progress`, record that as an `unconfirmed` item in the plan.

## 2. Scan

Run `scan`, then read `scan.md` in full. Then read `coordinator.md` in full, in parts if needed. The scan finds
places to look; it does not understand them.

The ledger may be older than the work. "Commits newer than the ledger" and "Lane files to account for" show what it
missed. That work belongs on the new page. Ledger entries are not always in date order.

## 3. Fill in `sections`

`scan` wrote a first `plan.json`. Its ranges are guesses from titles. Correct them until each range holds one run.

```json
{ "lines": "231-240", "archive": "2026-12-22-verify-hardening", "state": "finished", "proof": "docs/progress/run-state-snapshots/example.json" }
```

- **lines**: every ledger line belongs to exactly one section. One run may have several sections; give them the same
  `archive`. Line numbers count `\n` only, as in `scan.md`, `rg -n` and `sed -n`.
- **archive**: the run id written in the text or in a snapshot. If there is none, use `<first date>-to-<last date>`.
- **state**: use the first row that fits.

| State | When | Also needed |
|---|---|---|
| `finished` | A snapshot says `complete`, a closure document exists, or every lane of the run is merged | `proof`. If there is no closing record, also an `open` item: "no closure record" |
| `active` | Evidence shows that work in the run is still going on. Usually one run | |
| `unclear` | Anything else | an `unconfirmed` item in step 4 that records the question for the owner |

A "CURRENT RUN" title or a "Resume" block is a claim, not proof. Text in all three states is archived; the state
decides only what the new page says. If a section must contain a title that names another run, say why in `note`.

## 4. Fill in `items`

Every line under "Open-word lines" and every file under "Lane files to account for" needs an item. Also add items
for unfinished work you find on other lines. One item is one piece of work; put all its lines and files in it.

```json
{ "id": "O1", "what": "Live walk of the invite flow", "lines": [1402, 1431], "files": ["L160.md"], "result": "open" }
```

Look for later evidence first: later ledger lines, `git log --grep`, the lane file, `discoveries.md`, closure
documents. Then use the first result that fits:

| Result | When | Also needed |
|---|---|---|
| `not-open` | The line describes no unfinished work, for example "no pending migrations" | `why`. One item may hold many such lines |
| `minor` | A P3 or a design note that needs no decision, walk or fix now. It stays in the archive | `why`. One item per run is enough |
| `done` | Later evidence shows that it was finished | `proof` |
| `tracked` | An OPEN or PROMOTED `D-nnn` row, or a backlog, plan or closure document, already lists it as unfinished | `proof`: the row or the path |
| `open` | Evidence shows that it is still unfinished | `id` |
| `unconfirmed` | You cannot tell | `id` like `O7` |

- **proof** contains a commit SHA, a `docs/` path or `line N`. The script checks that it exists. You check that it
  really proves the claim: read it.
- A merge proves that code was merged. It does not prove a live walk, a push or an owner decision.
- P0–P2 findings, owner decisions, missing walks and blocked work are never `minor`.
- When in doubt between `done` and `unconfirmed`, choose `unconfirmed`.
- "Owed" next to an entry is often settled by a later one. Search forward in the ledger before you call it `open`.
- **id**: a confirmed defect or accepted review residual gets a new `D-nnn`, one higher than the highest in
  `discoveries.md`, because that file is its only register. Everything else gets `O1`, `O2`, … and a row on the new page.
- A `done` or `minor` item covers one run only. Do not close many lines with one broad proof that you did not check.
- A lane file's State line is often written before the merge. "Not merged" there proves nothing: test the lane's
  commit with `git merge-base --is-ancestor <sha> HEAD`.
- A register row says OPEN but the work is done: use `done` and add `"corrects": ["D-039"]`. In step 7 you set that
  row to CLOSED with the commit.

## 5. Write `coordinator.new.md`

Use this template. The limit is 120 lines. If there are too many open items, combine related ones in one item and
one row, to stay at about 20 rows; never leave one out.

```markdown
# Coordinator progress

**Current run:** <run id and goal; both if two are really active; "none" if none> · plan: <link>
**Updated:** <YYYY-MM-DD> · **main:** `<sha>`

<At most three sentences: what is true now.>

## Active lanes

| Lane | State | Next step |
|---|---|---|

## Open items

| ID | What | From | Owner | Next step |
|---|---|---|---|---|
| O1 | <one sentence> | [archive](coordinator-archive-<id>.md) | <who> | <decision, walk, fix…> |

Defects and review residuals are in [discoveries.md](discoveries.md).

## Decisions still in force

- <Only decisions that are not already in the contract or in a skill. Link the source.>

## Archive

| Run | State | File |
|---|---|---|
| <id> | <finished, active or unclear> | [archive](coordinator-archive-<id>.md) |

## Resume

Next action: <one action>
```

Mark each `unconfirmed` row with "(unconfirmed)". Active lanes come from lane files and git, not only from the old
ledger: it may be older than the work.

## 6. Check, record the plan and continue

Run `check` until it prints `OK`. Fix the plan, not the script. Then record the plan in the progress file and show
the owner, in this order:

1. Size: lines now and lines after.
2. Sections: range, archive, state, proof.
3. Open and unconfirmed items: all of them, most important first.
4. Items judged `done`: one line each with proof, so that the owner can review or object. Then the number of
   `minor` items.
5. Changes to `discoveries.md`: new rows and corrections.
6. The full text of `coordinator.new.md`.
7. Questions. Record what evidence cannot answer; ask the owner only about a genuine owner decision that blocks an
   item.

**Record the decision.** Put the authorising decision (for example the coordinator progress entry) in `"approved"`
in `plan.json`, then continue. If the owner changes something, update the files and run `check` again.

## 7. Apply and verify

1. Record the decision that authorises the move (for example the coordinator progress entry) in `"approved"` in
   `plan.json`.
2. Run `apply`. It creates the archives and replaces `coordinator.md`.
3. Make the approved changes in `discoveries.md`.
4. Run `verify`. It must print `OK`.

If a step fails, run `git restore docs/progress`, delete the archives that `apply` created, fix the cause and start
again at step 6. If HEAD moved, start again at step 2.

## 8. Finish

1. Make one commit: `docs(progress): archive finished coordinator runs`. `git add` and `git commit --` only
   `coordinator.md`, the archives and `discoveries.md`, by path. The checkout may hold other people's changes.
2. Land it through the lead service as `noname-change-coordinator` describes. Do not push to `main`.
3. Report: lines before and after, archives created, number of open and unconfirmed items, and the `verify` output.
