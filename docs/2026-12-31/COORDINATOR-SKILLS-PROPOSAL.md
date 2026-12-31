# Proposal — shared coordinator skills, Agent Teams, and the lead service

**Status:** proposal 2026-12-31; documentation only. No skill, code or contract was renamed/edited by this doc.
**Owner intent:** keep one shared coordination core across all change types instead of repeating procedures in
small skill docs; give feature work, hotfixes and platform debt thin playbooks that reference the core; coordinate
correctly with [AGENTS.md](../../AGENTS.md), [AGENT-OPERATING-CONTRACT](../AGENT-OPERATING-CONTRACT.md), DSH Agent
Teams and the lead plugin/service; keep context use small by progressive disclosure.

## 1. Why the current skill shape is not right

Today `.dsh/skills/backlog-coordinator` and `.dsh/skills/noname-backlog-coordinator` are large, partly duplicate
and partly stale:

- They describe the old session-held lease model, reviewers running gates, manual merges/tags, full gate only at
  the wave boundary, and run-state-as-lock. [AGENT-OPERATING-CONTRACT](../AGENT-OPERATING-CONTRACT.md) now assigns
  ownership to the **lead service**, gates/merge to the **lead service merge train + gate profiles**, walk to a
  **requester-bound window**, and review to
  [REVIEW-POLICY-AND-TEMPLATE](../2026-12-30/REVIEW-POLICY-AND-TEMPLATE.md).
- Their name says “backlog”, but the work is feature/RFC delivery (and sometimes hotfix/debt/docs). A backlog is
  only one possible input.
- The generic skill is repeated in the host overlay and both restate contract rules, so every rule change needs
  multiple edits and drift is visible already.
- Neither the contract nor AGENTS.md mentions these skills or Agent Teams, so loaded skills can silently conflict
  with the binding contract.
- They do not describe how a coordinator should use DSH **Agent Teams** or the lead plugin/service together.

## 2. Proposed topology: one core, thin playbooks, one host overlay

```
Binding rules (unchanged source of truth)
  AGENTS.md (workspace bootstrap)
  docs/AGENT-OPERATING-CONTRACT.md
  docs/2026-12-30/REVIEW-POLICY-AND-TEMPLATE.md
  docs/2026-12-30/REVIEW-RESIDUAL-AND-DUPLICATION-REGISTER.md
  docs/2026-12-30/STATUS-DOC-OWNERSHIP.md
  docs/2026-12-30/STACK-KEEPER-AND-INTEGRATION-COORDINATOR.md
  docs/2026-12-30/RFC-STRUCTURED-GATE-RESULTS.md

Shared coordination core (generic; no host paths/commands/stack)
  .dsh/skills/change-coordinator/SKILL.md

Work-type playbooks (thin differences only)
  .dsh/skills/feature-coordinator/SKILL.md    # RFC/backlog feature delivery
  .dsh/skills/hotfix-coordinator/SKILL.md     # incident/repro + owner-authorized fix (optional)
  .dsh/skills/debt-coordinator/SKILL.md       # discoveries/duplication slices (optional)

One Noname host overlay (shared by all modes)
  .dsh/skills/noname-change-coordinator/SKILL.md
```

`backlog-coordinator` → `change-coordinator` and `noname-backlog-coordinator` → `noname-change-coordinator` are
replaced names for the generic core/host overlay. `feature-coordinator` is the feature/RFC playbook. Hotfix and
debt are separate playbooks only if they remain thin; docs/analysis stay modes inside the core. No compatibility
aliases: old skill directories/references are removed in the same docs change.

## 3. Ownership by layer (what must not be repeated)

| Layer | Owns | Must not repeat |
|---|---|---|
| AGENTS.md | workspace bootstrap, state-on-disk/scratch/context pointers, where to read next | coordination procedure, policy detail |
| Contract + dated docs | binding authority: autonomy, no compatibility/legacy, review rules, residual register, status ownership, gates/evidence, owner-only actions | skill/team mechanics |
| `change-coordinator` core | **how** coordination works: modes, one lead-service owner, request kinds, lane/worktree lifecycle, Agent Teams task mapping, review→merge→wave_gate→walk sequence, evidence/closure, precedence | host paths, stack accounts, per-work-type ceremony, command lists |
| Feature/Hotfix/Debt playbooks | **only deltas**: starting evidence, lane sizing, review depth/risk, required gates/walk, closure artifacts | core mechanics, contract rules, host specifics |
| `noname-change-coordinator` overlay | host-specific pinned inputs, paths, stack/accounts, worktree dirs, service commands, traps, per-mode input paths | policy text, generic procedure |
| Lead service/docs | actual authority/commands/limits/artifact locations | coordination prose |

**Precedence:** contract + dated policies > host overlay's factual specifics > core procedure > playbook delta. A
playbook/overlay may specialize but never weaken the contract, review policy, residual rules or ownership.
Every playbook starts with: “Read AGENTS.md and the contract first; load `change-coordinator` and the host overlay;
this file adds only these deltas.” DSH does not auto-load referenced skills, so the instruction must be explicit.

## 4. Change-type playbooks (why several modes are justified)

| Mode | Starts from | Coordination deltas |
|---|---|---|
| Feature | RFC/backlog row/campaign plan | full lane plan, lane review per policy, merge train, `wave_gate`, live walk, wave closure |
| Hotfix | reproduction/incident + owner authorization | one small urgent lane, root cause + parent-failing test, targeted review, service merge profile, verify the fix live; incident record; no RFC |
| Debt | `discoveries.md` row with owner+target or theme sweep | dedicated platform-debt slice, review/tests, merge train, `wave_gate`; live walk only if a user surface changed |
| Docs/tooling | the need/issue | one reviewer (docs), scoped checks, merge train; no product walk |
| Analysis | question | read-only; no service requests, no gates, no merge |

All modes still obey the contract: no compatibility/legacy/backfill, root cause, evidence, no direct `main` push,
service-mediated merge/stack/walk, and honest residuals. Hotfix priority and break-glass are not implemented yet
(service queue is FIFO; remote ruleset/owner break-glass pending), so the hotfix playbook must say so rather than
pretend urgency exists.

## 5. How it fits current AGENTS.md / contract

- **AGENTS.md** stays the bootstrap: read the contract before the first change, state on disk, scratch, context
  budget, ownership/worktree summary. Add one short pointer (when implementing this proposal) that coordinator work
  loads the core + the relevant playbook + `noname-change-coordinator`; no duplication of procedure.
- **AGENT-OPERATING-CONTRACT.md** stays binding and concise (146 lines). Add a short “Skills and Agent Teams”
  paragraph when implementing: skills/playbooks are workflow templates; the contract/lead service remain authority;
  Agent Teams/task boards assign work and dependencies but own no stack/DB/`main`/gate/walk; when a skill conflicts
  with the contract, the contract wins. Do not paste skill mechanics into the contract.
- **Existing dated policies** (review, residual, status, gate/RFC) stay referenced; playbooks link them rather than
  restating them.
- **Host overlay** (`noname-change-coordinator`) pins `BACKLOG/PLAN/LEDGER_DIR/UI_CMD/WALK_DIR/STATE` for Noname and
  the lead-service commands/stack/traps. `STATE`/run files remain evidence only; live ownership is the lead service
  (`lead status --json`).

## 6. How Agent Teams fits (optional work-assignment runtime)

DSH Agent Teams provides a shared task board and teammates: task owner, `write_scopes` (advisory, not a lock),
`blocked_by` dependencies, root can reassign to itself/continuable descendants, teammates claim ready tasks
themselves; **task readiness never starts an owner** (root uses `send_message`), and the root must `wait_agent`
for required teammates before final. It does not replace the skill or the lead service.

Use Team tasks for **work assignment only**:

- Lane task: owner teammate, write scope = its reserved worktree/branch, blocked_by dependencies (e.g. schema
  contract lane before consumers), reference to the RFC/row and progress ledger.
- Review task: assigned to a different teammate, blocked_by the lane commit, read-only scope, references review
  policy/template; no gate execution by the reviewer.
- Task completion = implementation + scoped gates + review findings closed + merge request submitted (or for a
  review task, verdict recorded). Merge/gate/walk success is tracked by the **lead-service request**, not the Team
  task status.
- Team Lead = coordinator/operator, not a lease holder. Teammates never merge/push `main`, start/stop/reset stack,
  or claim walks directly. Multiple leads remain requesters/workers, not second integrators.
- Team board and lead-service queue are separate ledgers: board = who does what/where/order; queue = serialized
  shared-resource execution. Do not copy queue state into Team tasks.
- Without Agent Teams, the same core works with fresh subagent workers and lane tasks in the progress/plan files;
  Agent Teams is optional, most useful with several parallel lanes/teammates, not worth ceremony for solo/hotfix.

## 7. How the lead plugin/service fits

- **Lead service** (`bun scripts/lead.mjs serve`, supervised by the DSH Host plugin via `ensure`) is the only
  authority for stack/DB/`main`, merge train, gate profiles, `wave_gate`, walks, logs/JUnit.
- **Plugin tools** (`lead_status`, `lead_request`, `lead_wait`, `lead_cancel`, `lead_projects`) are the session
  surface: request `merge`, `wave_gate`, `stack_ensure|refresh|reset`, `walk_request|claim|complete`; the plugin
  notifies/watches async completions (no polling); structured gate failures (`failedStep`, `failedTests`,
  `diagnostics`, `logFile`, etc.) are rendered from `request.result` — plugin never parses XML/text logs.
- Coordinator/Team Lead uses the service for every shared operation; workers use it only to submit requests; the
  service runs gates/waves/stack/reset/walks under `main == origin/main` and the merge train/gate profiles.
- Team Lead is not the integrator of last resort: if the service is down, restart it (`lead start --takeover` only
  for a recorded handoff; same-identity restart resumes ownership) or use the future owner break-glass path — never
  bypass the service for `main`.
- Worktree reservations (3 slots) stay lane-owned; the gate checkout is service infrastructure, not a lane slot.

## 8. Context-budget rules (avoid using up the window)

- **One fact in one place:** contract/policies own rules, overlay owns host facts, core owns procedure, playbooks
  own deltas. Skills link; they do not copy commands, paths, limits or policy text.
- **Load only the layers needed:** coordinator = AGENTS + contract + core + one playbook + overlay; worker = AGENTS
  + contract + its task brief/ledger + review template if reviewing; do not load every skill or dated decision.
- **Progressive disclosure:** core/playbook say “open these paths only when this phase needs them” (e.g.
  review policy at review time, residual register at capture time, RFC/row at task start). Keep the core short
  (target ~80–120 lines) and each playbook ~20–35 lines; detailed recipes stay in linked docs.
- **Tasks and prompts carry paths, not dumps:** Team task descriptions/worker prompts reference RFC/row/ledger
  paths; no pasted files or command dumps; scratch/output stays in `.dsh/scratch/<run-id>/`.
- **Team Lead dispatches fresh workers**; use `subagent`/teammates for independent task+files, `fork` only when
  child needs this conversation's reasoning. Keep chat as transport; progress/decisions/evidence go on disk.
- **Generated views, not manual status prose:** `lead_status` / `COORDINATION-STATUS.md` / `LIVE-WALKS.md` /
  request results are read on demand; service sends compact `failedTests`/`diagnostics`; full logs are paths read
  only when needed. Do not duplicate queue state in Team tasks/docs.
- **No polling:** the plugin's async notify/watcher handles completion; workers wait via `wait_agent`/notifications
  and use `send_message` to wake owners because Team task readiness does not start anyone.

## 9. Coordinator flow (feature example)

1. Pin inputs (AGENTS/contract/core/playbook/overlay; RFC/row; base SHA; `lead status --json` / `lead_projects`).
2. Decompose into disjoint lanes; reserve ≤3 worktrees; create Team tasks (lane, owner, write scope, blocked_by)
   and review tasks; send messages/wait for required teammates.
3. Workers implement in their worktree, scoped gates/tests, ledger on branch; reviewers read commit per policy;
   findings fixed/delta; residuals get D-rows.
4. Coordinator submits `lead request --kind merge` per lane (or batch); service merge train runs merge profile in
   gate checkout, pushes atomically, splits/bounces conflicts; team tasks record request id/merged SHA.
5. After the wave, submit `lead request --kind wave_gate` (full verify + build once); then live walk via
   `walk_claim`/`walk_complete` at the merged SHA; record evidence/closure in the coordinator ledger, generated
   views and (if used) Team tasks.
6. Stop service only when closing the host (`lead stop`); release worktree reservations; archive/clean scratch.

## 10. Migration when approved (later, docs/skills only)

- Create `change-coordinator`, `feature-coordinator`, optional `hotfix-coordinator`/`debt-coordinator`, and
  `noname-change-coordinator`; remove old `backlog-coordinator`/`noname-backlog-coordinator` dirs and all references
  (AGENTS/contract/README/docs/skill descriptions) in one change; no alias.
- Add one short “Skills and Agent Teams” paragraph to AGENTS/contract; keep details in this proposal/core.
- Pin the precedence/loading instructions in each playbook; add a docs/ratchet check for old skill names/removed
  commands (`env lease acquire`, manual `git merge` instructions, etc.).
- Verify profile skill catalog/recompose and fresh-session invocation of `/change-coordinator`,
  `/feature-coordinator`, `/noname-change-coordinator`; run `docs:check` and `bun run test:scripts`.
- Open decisions: whether hotfix/debt are separate skills or modes in core; exact agent slash names; whether
  `noname-feature-coordinator` is an extra thin overlay or only `noname-change-coordinator`; hotfix priority /
  break-glass policy.

## 11. Not changed now

No skill directories renamed, no AGENTS/contract edits, no Agent Teams tasks created, no lead service changes.
This document is the proposal; implementation is a later docs/skill change.
