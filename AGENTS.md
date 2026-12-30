# AGENTS.md — Noname

Read [docs/AGENT-OPERATING-CONTRACT.md](docs/AGENT-OPERATING-CONTRACT.md) before your first change. It is
binding: full autonomy, root-cause fixes, no shortcuts or compatibility layers, decisions recorded, review and live
verification never skipped.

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

## Infrastructure — remote first (owner instruction, 2026-12-17)

- Dev infrastructure (Postgres, Redis, ClickHouse, Zitadel, Keto, Vault, S3, Nango, Jaeger) lives on the
  Debian k3s host. The API, edge worker and client still run on this laptop. The checked-in scripts are
  `bun run infra ...`.
- **Do not start Rancher Desktop or run `bun run rancher up` by default.** Local Rancher is the fallback;
  an agent may use it only when the owner explicitly chooses the fallback. If remote infra is
  unreachable, wake the Debian host first.
- Runbook, host layout, ports, re-bootstrap and fallback rules:
  [docs/2026-12-17/REMOTE-K3S-INFRA.md](docs/2026-12-17/REMOTE-K3S-INFRA.md).
- After a host reboot, `bun run infra wait` waits for the remote node/services/pods and starts the local stack
  via `bun run env start` only if it is not already running.
- On the Debian host never disable VMD (Windows stops booting) and never touch `nvme0n1` (Windows) or
  `sda1` (owner's DATA volume).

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
