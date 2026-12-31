# Lane brief template

Write one short brief per lane (or a task description referencing files). Do not paste large docs; pass paths.

```markdown
Read AGENTS.md + docs/AGENT-OPERATING-CONTRACT.md, then this brief. Your progress file is docs/progress/<lane>.md.
ROOT CAUSE / GOAL: <file:line, symptom, mechanism> — state it before code.
SCOPE (owned paths only): <exact paths>. WORKTREE/BRANCH: <path> @ <base SHA>.
BEHAVIOUR: <required behaviour, not "make tests pass">.
TESTS: add parent-failing cases (run them against the pre-change tree and record the failures), then green.
SCOPED GATES: <typecheck/lint/touched test commands> — record exit codes/counts in the ledger.
CONSTRAINTS: no other domain, no long-running servers/browser, no stack/DB/reset, no push/merge; use the lead
service only via requests if the task allows it. Submit/return commit SHA + handoff; do not merge main.
LEDGER: reproduction, root cause, decisions (alternatives + named precedent), fix, gates, evidence, Resume
(next action, command, SHA) before handing off.
```

- Lane worker loads only: contract + this brief + its lane ledger (and review template if reviewing). Do not load
  the coordinator core/overlay/playbooks for a lane unless acting as coordinator.
- The coordinator submits the lane's `lead request --kind merge` after review/fix; the worktree slot is released on
  merge or abandon.
- One worktree = one active lane/branch; never share or delete an active/unmerged lane; retarget only a merged slot.
