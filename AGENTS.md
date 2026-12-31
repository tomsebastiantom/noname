# AGENTS.md — Noname

Read [docs/AGENT-OPERATING-CONTRACT.md](docs/AGENT-OPERATING-CONTRACT.md) **in full** before your first change — it
is short and binding. Do not read only a prefix. It is the source for autonomy, root-cause fixes, no
compatibility/legacy layers, decisions, ownership, review, gates and evidence.

## Load the right coordination skill

- **Coordinator / Team Lead:** load `change-coordinator`, the one work-type playbook — `feature-coordinator` or
  `debt-coordinator` — and `noname-change-coordinator`.
- **Lane worker:** read the contract and your task brief/`docs/progress/<lane>.md` only; do not load coordinator
  skills unless you are acting as coordinator.
- **Reviewer:** read the contract and the review checklist pinned by your task; work from the pinned commit/diff.
- Load a skill's `references/` or any dated design doc only when the current phase needs it. Do not load every
  skill or historical decision record.

## Context budget

- Treat the window as a cache, not storage: keep the current plan/files/decisions; move the rest to disk (progress
  files, `.dsh/scratch/<run-id>/`). Chat is transport, not storage.
- One fact lives in its canonical home — contract (binding rules), skill core/references (procedure), playbooks
  (deltas), host overlay (local facts), code/config (actual commands); link rather than paste.
- Pass file paths and commits to workers; never paste large files, command dumps or whole documents.
- Prefer `subagent`/teammates for task+file scope; use `fork` only when the child genuinely needs this
  conversation's reasoning. Do not poll; rely on notifications/`wait_agent` and message an owner when action is
  needed.
