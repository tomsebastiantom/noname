---
name: change-coordinator
description: >-
  Shared coordination procedure for any change type (feature/RFC, platform debt): roles and modes, lead-service request flow, lane/worktree lifecycle, Agent Teams task mapping, review/merge/wave/walk sequence, evidence and closure. Load with one work-type playbook and the host overlay; the operating contract is binding.
whenToUse: >-
  When coordinating a change or a team of workers in a repository that has the lead service and a host overlay.
---

# Change coordinator — shared core

**Read order:** `AGENTS.md` → `docs/AGENT-OPERATING-CONTRACT.md` (read it in full — it is short) → this file → the one work-type playbook
(`feature-coordinator` or `debt-coordinator`) → the host overlay (`noname-change-coordinator`
for Noname). The contract is binding; a conflicting skill is a defect and the contract wins. Open a reference under
`references/` only when the current phase needs it.

## 1. Roles and modes

- **Lead service** (host process, supervised by the DSH Host plugin) is the only authority for stack, database,
  `main`, the merge train, gate profiles, `wave_gate`, walks, logs and structured gate results. Sessions never
  acquire leases or touch stack/DB/`main` directly.
- **Coordinator / Team Lead** is the operator, not a lease holder. It plans lanes, assigns work, requests
  merge/stack/wave/walk operations, and collects evidence. One active coordinator; a second lead is a
  requester/worker or analysis-only, never a second integrator.
- **Lane worker** owns one worktree/branch and its `docs/progress/<lane>.md`; it implements, runs scoped checks and
  returns a commit/handoff. It does not push, merge, reset the stack or claim walks.
- **Reviewer** is independent and read-only on a pinned SHA/diff; it does not edit, run gates/tests, drive the
  browser or touch the stack.
- **Modes:** analysis-only (read-only, no requests); solo run (one active agent, same rules); single-lead + lanes;
  multi-lead (other leads prepare/analyse/build branches and submit requests only).
- Use DSH **Agent Teams** when several lanes/teammates need explicit owners, write scopes and dependencies; it is
  optional. Without it, use fresh subagent workers and written lane briefs. Mechanics: `references/team-tasks.md`.

## 2. Core loop

1. **Pin inputs:** read AGENTS/contract/this playbook/overlay; pin the work item (RFC/row, incident or discovery),
   base SHA, owned paths and existing worktree/service state. Run `bun run lead status --json` (or the overlay's
   `lead status --write-doc` when the generated view is needed), the read-only worktree reservation check
   (`bun run env worktree status --json`; `git worktree list` also shows old/released directories, not
   reservations), and `git rev-parse origin/main`; never resume stale state.
2. **Plan lanes by write scope:** group disjoint paths; one lane at a time for shared contracts/registries/migrations;
   order dependencies explicitly. Keep at most the contract's worktree cap (3), one active lane per worktree; from
   the reservation check, never reuse a reserved/active lane or worktree; reuse only a merged/released slot.
   Create Agent Teams tasks (owner, write scope, `blocked_by`) or lane briefs; record old/new worktree mapping.
   Readiness never starts a teammate — use `send_message` and `wait_agent` for required results.
3. **Dispatch workers:** fresh lane workers (or a solo run) work in their own worktree with the lane brief template
   (`references/lane-brief.md`). They read the contract and their brief only; do not load coordinator skills for a
   worker unless it is acting as coordinator.
4. **Review per contract:** code lanes get reviewers on the pinned lane commit per `references/review.md`; docs-only
   changes need no review unless the user (owner) asks. Findings go back to the owning lane; fixes get delta checks;
   every accepted P2/P3 gets a `D-nnn` row as required by the contract (`references/residuals.md`). Reviewers never
   run gates.
5. **Request guide/service work:** use the lead service for every shared operation. The common request kinds are
   `merge`, `wave_gate`, `stack_ensure|stack_refresh|stack_reset`, `walk_request|walk_claim|walk_complete`; command
   syntax and limits come from the host overlay / `references/lead-service.md`. The merge train batches onto latest
   `origin/main`, runs the merge profile once per batch, pushes atomically, splits gate failures and bounces
   conflicts to the owning lane. Read request ids/merged SHAs/structured failures from the response; do not write a
   second queue or hand-edit generated views.
6. **Wave + live proof:** after the wave's merges, request `wave_gate` once on the merged head; then claim a walk
   window at the exact stack/merged SHA, drive the accepted DSH-sidebar browser walk as the same requester, complete
   it with result + evidence path. One window is active at a time; expiry releases claimed walks. A failed/blocked
   walk reopens the fix task.
7. **Close:** finish the ledger (`docs/progress/<lane>.md` for lanes; `coordinator.md` for the integrator), ensure
   generated `COORDINATION-STATUS.md`/`LIVE-WALKS.md` and request evidence are current, release worktree
   reservations, remove scratch, and stop the lead service only when closing the host (`lead stop`). No hand status
   commits or edits to generated views.

## 3. Rules that make the loop safe

- **One source per fact:** contract = binding rules; this core = procedure; playbooks = work-type deltas; host
  overlay = local facts/paths/commands; service code/config = actual commands/artifacts; references = templates and
  checklists. Link, do not copy.
- **No legacy/compatibility shortcuts:** fix root cause, delete the old path, update every caller/test/doc; accepted
  residuals follow the contract.
- **Gates:** lanes run scoped checks only. The merge profile runs per batch; `wave_gate` runs full verify + build
  once per wave. Heavy gate and walk windows do not overlap; gate evidence is cached by tree/profile/config.
- **Context:** load only the layers you need; tasks/prompts carry paths, not pasted files; generated views,
  structured results and logs are read on demand; no polling (the plugin notifies; use `wait_agent`/notifications).
- **Evidence:** commands, exit codes, counts, request ids, SHAs, log/JUnit paths and what was seen; a claim absent
  from evidence is not claimed.

## 4. References (open on demand)

| Reference | Use when |
|---|---|
| `references/review.md` | Assigning or performing lane review, verdicts, severity and checklist |
| `references/residuals.md` | Capturing/accepted residuals, duplication classes, theme sweep, ratchet |
| `references/status-docs.md` | Deciding who writes/owns status docs and generated views |
| `references/structured-results.md` | Reading gate/verify failures, JUnit fields, missing/invalid report handling |
| `references/lane-brief.md` | Writing a lane brief for a worker |
| `references/team-tasks.md` | Mapping lanes/reviews to DSH Agent Teams tasks |
| `references/lead-service.md` | Request kinds, merge train, gate/wave/walk and maintenance flow |

Do not load every reference or dated design doc. The host overlay pins the concrete Noname paths, inputs and
commands; the contract remains the binding source when anything conflicts.
