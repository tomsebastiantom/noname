# Proposal — shared coordinator skills, single-source rules, Agent Teams and lead service

**Status:** proposal 2026-12-31 (rewritten to the final placement idea). Documentation only; no skill, code,
AGENTS.md or contract file has been changed. This file replaces the earlier draft in this path.

**Owner intent:** one current operating model. Stop repeating rules across AGENTS.md, the contract, skills and
small dated docs. Put each fact in one canonical place; runtime instructions must live where the agent actually
loads them (`AGENTS.md`, the contract, `.dsh/skills`), not in working RFCs created during a discussion. Keep context
small by progressive disclosure and use Agent Teams/lead plugin correctly.

## 1. Decision — the active runtime chain

```
AGENTS.md (very short workspace bootstrap + context budget + skill-loading instructions)
   ↓
AGENT-OPERATING-CONTRACT.md (binding rules; current policies inlined; precedence sentence)
   ↓
.dsh/skills/change-coordinator/SKILL.md              shared generic procedure (no host facts)
   + .dsh/skills/change-coordinator/references/*.md  loaded only when the current phase needs them
   ↓
.dsh/skills/feature-coordinator/SKILL.md              thin feature/RFC playbook (deltas only)
   (.dsh/skills/hotfix-coordinator/... and debt-coordinator/... optional thin playbooks)
   ↓
.dsh/skills/noname-change-coordinator/SKILL.md       one Noname host overlay (local facts only)
   ↓
Lead service (authority/execution)  ←  DSH Host plugin (tools, notifications, lifecycle supervision)
   and DSH Agent Teams (optional work assignment only)
```

**Dated working docs (`docs/2026-12-30/*` created during the design discussions) are historical evidence, not
runtime instructions.** No active AGENTS/contract/skill link should require reading them. Their operational content
is absorbed into the contract or the skills/references; the dated docs remain in git as decision record.

## 2. Why the current shape needs the rewrite

- `.dsh/skills/backlog-coordinator` and `noname-backlog-coordinator` are large, partly duplicated and partly stale:
  session-held lease acquisition, reviewers running gates, manual merge/tag/push, full gate only per wave, run state
  as a lock, `env reset` as the reset path.
- “Backlog” names only one input; the work is feature/RFC delivery plus hotfix, debt, docs and analysis.
- Rules are repeated in the contract, AGENTS, generic skill and overlay; changing one rule means editing several
  places and drift is already visible.
- Working dated docs from the discussion have become de-facto required reading; they are not loaded instructions
  and should not be chased by agents doing work.
- Neither AGENTS nor the contract mentions coordinator skills or Agent Teams; the skills ignore the lead plugin/
  service.

## 3. Single-source placement (one fact has one owner)

| Fact / content | Canonical home (the only place it is written) | Everywhere else |
|---|---|---|
| Binding rules: autonomy, no compatibility/legacy/backfill, decisions, ownership boundaries, review rule, residual rule, status ownership rule, gates/evidence, DoD, forbidden | `docs/AGENT-OPERATING-CONTRACT.md` (self-contained; no required dated-policy links) | link/reference only |
| Precedence: skills/playbooks/Agent Teams are templates/assignment only; a conflicting skill is a defect | one sentence in the contract | skills say “follow the contract first”; no restatement |
| Universal coordination procedure: modes/roles, request order, lane/worktree lifecycle, Team-task mapping, phases, closure | `.dsh/skills/change-coordinator/SKILL.md` | playbooks add deltas only; contract does not restate procedure |
| Review template/checklists, residual classification/theme/sweep details, status-doc writer table, gate/JUnit field & artifact reference, lane-brief template | files under `.dsh/skills/change-coordinator/references/` (loaded at the phase that needs them) | contract carries only the binding rule; playbooks link |
| Feature/hotfix/debt essentials: start evidence, lane sizing, review depth/risk, required gates/walk, closure artifacts | thin `feature-coordinator` / optional `hotfix-coordinator` / `debt-coordinator` skills | reference core only |
| Noname local facts: pinned inputs, paths, worktree roots, stack hosts/ports/accounts/traps, local command entry points | `.dsh/skills/noname-change-coordinator/SKILL.md` | generic core/playbooks stay host-neutral |
| Lead service authority-boundary description (owner of stack/DB/`main`/gates/walks) | contract (one statement) + `STACK-KEEPER-AND-INTEGRATION-COORDINATOR.md` as design record | skills/overlay point to service commands/authority; no copied procedure |
| Actual lead commands/config/artifacts and structured result fields | `.lead/service.json`, `scripts/README.md`, `scripts/lead.mjs` behaviour | overlay lists only the entry commands/pinned facts; links for detail |
| Lead plugin tool/protocol semantics | `RFC-GENERIC-DSH-LEAD-PLUGIN.md` + plugin README | core skill reference describes usage once; no copy in contract/AGENTS |
| Agent Teams runtime semantics (task claim, write scopes, blocked_by, readiness does not wake, wait/send) | DSH Agent Teams docs + one concise usage section in the core | one boundary line in contract; not repeated elsewhere |
| Context budget / delegation rules (paths not dumps, scratch, subagent vs fork) | `AGENTS.md` | skills link; contract does not copy |
| Product/architecture specs (RFCs, package boundaries, infra runbook) | their own existing docs | not coordination runtime unless the task needs that product spec |

## 4. What AGENTS.md should be

A short bootstrap, not a second contract or skill:

- “Read `docs/AGENT-OPERATING-CONTRACT.md` before the first change; it is binding.”
- Skill loading: coordinator = `change-coordinator` + the relevant playbook + `noname-change-coordinator`; lane
  worker = its task brief/progress file; reviewer = review policy/template + pinned diff/SHA. Do not load every
  skill or dated design doc.
- Context budget/delegation: paths not dumps; scratch under `.dsh/scratch/<run-id>/`; generated views and compact
  failure fields on demand; `subagent`/teammates for task+files, `fork` only when conversation reasoning is needed.

**Remove from AGENTS.md when implementing** the duplicated Change policy, the Worktrees/ownership block and the
state-on-disk details that the contract already owns. AGENTS should only point to them.

## 5. What the contract should be

The binding source for rules, self-contained on operational policy; no required links to the working dated docs.
Add exactly one precedence/boundary sentence, worded so it does not suggest keeping an old path:

> Skills, playbooks and Agent Teams task boards are workflow/assignment templates only. They have no authority
> over stack, database, `main`, gates or walks and must not contradict this contract or its current policies. A
> conflicting skill is a defect: update or remove it. There is no legacy fallback to superseded instructions.

Do not add a “Skills and Agent Teams” explanation paragraph full of mechanics to the contract; the how-to lives in
the core skill.

## 6. What moves out of the dated 2026-12-30 docs

- `REVIEW-POLICY-AND-TEMPLATE.md` → binding headline in the contract (lane Standards incl. DDD checklist + Spec;
  docs-only one reviewer; fixes delta; no repeat dual review on merged tree; integration-delta only when the merge
  changed code; reviewers read-only); template/checklists move into `change-coordinator/references/review.md`.
- `REVIEW-RESIDUAL-AND-DUPLICATION-REGISTER.md` → one short binding rule in the contract (accepted P2/P3 gets a
  D-row before close; new duplication/legacy is fixed in-lane; pre-existing platform-wide is registered/swept/
  ratcheted); classification/theme/sweep detail moves into `change-coordinator/references/residuals.md`.
- `STATUS-DOC-OWNERSHIP.md` → binding writer rule in the contract (generated `COORDINATION-STATUS.md` and
  `LIVE-WALKS.md` never hand-edited; lane ledger only on branch; coordinator/discoveries integrator-owned; no hand
  status commits to main); writer table moves into `change-coordinator/references/status-docs.md`.
- `STACK-KEEPER-AND-INTEGRATION-COORDINATOR.md` → runtime procedure (merge train/gate profiles/`wave_gate`/ensure/
  pause/drain/walk window/request kinds) moves into core/references and the host overlay's command entry points;
  contract keeps “lead service owns shared resources; sessions never own/operate stack/DB/main directly”.
  The dated doc remains the design rationale/record.
- `RFC-STRUCTURED-GATE-RESULTS.md` → runtime fields (`failedStep`, `failedTests`, `totals`, `diagnostics`,
  `logFile`, `junitAvailable`, missing/invalid rules) and artifact path convention move into
  `change-coordinator/references/structured-results.md`; RFC stays a developer/implementation spec only, not
  required coordinator reading.
- `RFC-GENERIC-DSH-LEAD-PLUGIN.md` remains the plugin implementer spec; the core/overlay carries only the entry
  commands/tool usage once.
- These dated files stay in git as historical/decision evidence; no active AGENTS/contract/skill links to them.
  Genuine runbooks (e.g. remote infra runbook, package boundaries) remain where they are for the tasks needing them.

## 7. Change-type playbooks (deltas only)

| Mode | Starts from | Deltas over the core |
|---|---|---|
| Feature | RFC / backlog row / campaign plan | full lane plan, lane review per contract, merge train, `wave_gate`, live walk, wave closure |
| Hotfix | reproduction/incident + owner authorization | one small urgent lane, root-cause + parent-failing test, targeted review, service merge profile, verify fix live; incident record; no RFC; priority/break-glass still pending in service |
| Debt | `discoveries.md` row (owner+target) or theme sweep | dedicated platform-debt slice, review/tests, merge train, `wave_gate`; live walk only if a user surface changes |
| Docs/tooling | the issue/need | one reviewer, scoped checks, merge train; no product walk |
| Analysis | question | read-only; no service requests, no gates, no merge |

All modes obey the contract; playbooks never restate it. Each playbook begins: “Read AGENTS.md and the contract;
load `change-coordinator` and `noname-change-coordinator`; this file adds only these deltas.”

## 8. Agent Teams and lead service — division of control

- **Agent Teams task board** = work assignment: owner teammate, `write_scopes` (advisory), `blocked_by`
  dependencies, root can reassign, teammates claim ready tasks; readiness does not start owners (use
  `send_message`); root `wait_agent`s for required teammates. Task state is not evidence that shared operations
  ran. It owns no stack/DB/`main`/gate/walk authority.
- **Lead service** = sole authority/execution: stack/DB/`main`, merge train + gate profiles, `wave_gate`, stack
  ensure/refresh/reset, walk window, logs/JUnit, crash recovery. It is a detached Bun process in Noname
  (`bun scripts/lead.mjs serve`), supervised by the DSH Host plugin (`ensure` timer, reattach on reload).
- **Plugin** = session tools (`lead_status`, `lead_request`, `lead_wait`, `lead_cancel`, `lead_projects`), async
  notifications/no-poll, supervision; renders compact structured fields (`failedStep`, `failedTests`, `diagnostics`,
  `logFile`, etc.); never reads XML/text logs.
- **Coordinator/Team Lead** = operator of the service: creates Team lane/review tasks with disjoint write scopes
  and dependencies, reserves ≤3 worktrees, dispatches workers, submits merge/`wave_gate` requests, claims walks in
  a window, records evidence/closure. It is not a lease holder; a second lead is a requester/worker, never a second
  integrator.
- **Lane/reviewer teammates** = use only their worktree/task; no manual merge/push/stack/walk; reviewers are
  read-only and do not run gates.

## 9. Context-budget rules

1. **Load only what is needed:** every session = AGENTS (short) + contract; coordinator = core + one playbook +
   overlay; worker = contract + task brief/ledger; reviewer = review template + pinned diff/SHA. Open references
   only at the phase that needs them. Do not load dated design docs or all skills.
2. **Keep the core short** (~80–120 lines) and playbooks tiny (~20–35 lines); detailed templates/recipes live in
   `references/` and are fetched on demand. The overlay is host facts/links only.
3. **Paths, not dumps:** Team tasks/worker briefs reference RFC/row/ledger/commit paths; never paste files or long
   command output. Scratch lives in `.dsh/scratch/<run-id>/`.
4. **Generated/structured on demand:** `COORDINATION-STATUS.md`, `LIVE-WALKS.md`, `lead_status`, request results
   `failedTests`/`diagnostics`; full logs are paths read only when needed. Do not keep duplicate status in Team
   tasks, chat or hand-written docs.
5. **Delegation:** fresh workers/teammates for task+files (`subagent`/Agent Teams); `fork` only when the child needs
   this conversation’s reasoning. Team Lead waits with notifications/`wait_agent`, not polls.
6. **No hand status:** lanes write only their lane ledger on branch; coordinator/discoveries integrator-owned;
   generated views never edited.

## 10. Migration plan (after approval; docs/skills only)

1. Create `.dsh/skills/change-coordinator/SKILL.md` + `references/{review,residuals,status-docs,structured-results,
   lane-brief,team-tasks}.md`; create `feature-coordinator` and optional `hotfix-coordinator`/`debt-coordinator`
   thin playbooks; create `noname-change-coordinator` overlay. Remove `backlog-coordinator` and
   `noname-backlog-coordinator` directories; no aliases.
2. Rewrite AGENTS.md to the short bootstrap + context budget + skill loading (remove duplicated change policy/
   worktrees/state details).
3. Inline the binding operational rules into the contract (review headline, residual rule, status ownership, lead
   service authority, gate/evidence) and add the precedence sentence above; no required dated-doc links.
4. Update README/docs/progress references to the new skill names; add a ratchet checking old skill names and removed
   commands (`env lease acquire`, manual merge lines) do not reappear in active AGENTS/contract/skills.
5. Verify: `docs:check`, `bun run test:scripts`, profile skill catalog/recompose, fresh-session loading of
   `/change-coordinator`, `/feature-coordinator`, `/noname-change-coordinator`.
6. Open decisions: separate hotfix/debt skills vs modes inside core; whether `noname-feature-coordinator` is an
   extra overlay; hotfix priority/break-glass policy (service queue currently FIFO; remote ruleset/credential and
   owner break-glass pending).

## 11. Not changed now

No skill directory/content changes, no AGENTS/contract edits, no Agent Teams tasks, no lead service code changes.
This document is the proposal/decision record for the later docs/skills migration.
