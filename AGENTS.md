# AGENTS.md — Noname

Read [docs/AGENT-OPERATING-CONTRACT.md](docs/AGENT-OPERATING-CONTRACT.md) before your first change. It is
binding: full autonomy, root-cause fixes, no shortcuts or compatibility layers, decisions recorded, review and live
verification never skipped.

## Change policy

- Change only what the task and the operating contract require. That includes gaps the contract puts in scope and
  root-cause fixes that are larger than a cosmetic patch. Reuse existing helpers, components, platform features,
  and installed dependencies before writing new code or adding a dependency.
- Add no speculative feature, option, abstraction, wrapper, or "for later" path. Required architecture and seams
  are not speculative. Delete each path the new shape replaces.
- No backward compatibility or legacy path: no shim, alias, re-export, compatibility fallback branch, dual
  read/write, deprecation window, or backfill. Replace the current shape in place and update every caller,
  contract, seed, test, and doc in the same change.
- The smallest complete change must still satisfy the operating contract's architecture, root-cause, review, test,
  and gate requirements; diff size never wins over those.
- Finish by stating what was deliberately left out, any residual risk, and any required check that could not run.
  A skipped required check is not a pass and leaves the round unverified; required checks and gates are never skipped.

## Your state lives on disk

- Your progress file is `docs/progress/<lane>.md` (copy `docs/progress/TEMPLATE.md`); if you are the
  coordinator it is `docs/progress/coordinator.md`. Never edit a progress file that is not yours.
- Before returning, committing or handing off, write the current state and end with a **Resume** section: the
  next action, the command to run, the SHA to start from.
- Scratch analysis, command output, option lists and dead ends go in the progress file or `.dsh/scratch/`.
  Chat is transport, not storage.

## Context budget

- Treat the window as a cache, not as storage. Keep the plan, the current files and the decisions in context;
  move everything else to disk.
- Do not paste large files or command dumps into a prompt. Pass a path and let the reader open it — the same
  document pasted into ninety-five children is ninety-five uncached copies.
- Fan-out: `subagent_fork` when the child needs this conversation's reasoning, `subagent` when it needs a task
  and files. A spawn pays a cold first prompt; a fork reuses this one.

## Infrastructure — remote first

Dev infrastructure runs on the Debian k3s host; the API, edge worker, and client run locally.
Use `bun run infra` and the [runbook](docs/2026-12-17/REMOTE-K3S-INFRA.md).

## Worktrees — reuse before creating (owner instruction, 2026-12-08)

- **One lead service owns host state (2026-12-30).** Run `bun run lead status --json` before touching the stack,
  database, browser or `main`. The lead service (supervised by the DSH Host plugin) owns stack, DB and `main`;
  sessions request work with
  `bun run lead request --kind merge|wave_gate|stack_ensure|stack_refresh|stack_reset|walk_request|walk_claim|walk_complete`
  and `bun run lead wait <id>`. A second lead is a worker/requester/analysis-only; worktree reservations are capped
  at 3 (`bun run env worktree ...`); one worktree = one active lane/branch.
- **Reuse an existing merged-lane worktree instead of creating another folder.** A new worktree costs a full
  `node_modules` install, and each abandoned folder is slow and awkward to delete on Windows. Retarget a reused one:
  ```powershell
  cd C:\Workspace\noname-lane-<pool>
  git fetch origin
  git checkout -B lane/L<N> origin/main
  git reset --hard origin/main
  git status
  ```
- Create a worktree only when no reusable one is free (a lane must run concurrently with another).
- Never reuse a worktree whose branch has unmerged work; the branch must already be merged (`lN-merged` tag).
- Keep at most **3** lane directories; delete merged ones only when no lane is running, and never delete an active
  worktree.

## Evidence

Never report a check you did not run. Commands, exit codes, counts, URLs and what you actually saw belong in
the progress file and the commit message.
