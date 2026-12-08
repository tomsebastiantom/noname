# AGENTS.md — Noname

Read [docs/AGENT-OPERATING-CONTRACT.md](docs/AGENT-OPERATING-CONTRACT.md) before your first change. It is
binding: full autonomy, root-cause fixes, decisions recorded, review and live verification never skipped.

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

## Worktrees — reuse before creating (owner instruction, 2026-12-08)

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
  worktree (L31/L32 at the time of writing).

## Evidence

Never report a check you did not run. Commands, exit codes, counts, URLs and what you actually saw belong in
the progress file and the commit message.
