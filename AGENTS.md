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
- This profile keeps the **default** compaction trigger (~800 k on a 1 M window). A 250 k trial was measured and
  reverted: at the current promo rates it saved roughly $20 and risked losing detail the ledger does not hold. The
  measured analysis is in [docs/2026-12-05/MODEL-CONTEXT-AND-CACHE.md](docs/2026-12-05/MODEL-CONTEXT-AND-CACHE.md);
  the rules below are the durable part.
- Fan-out: `subagent_fork` when the child needs this conversation's reasoning, `subagent` when it needs a task
  and files. A spawn pays a cold first prompt; a fork reuses this one.

## Evidence

Never report a check you did not run. Commands, exit codes, counts, URLs and what you actually saw belong in
the progress file and the commit message. `node scripts/agent-cost-report.mjs` re-reads the session logs and
prints the current cache/prompt/cost picture when a change is supposed to reduce model spend.
