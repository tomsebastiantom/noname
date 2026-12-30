# Lead — coordination design: stack keeper + integration coordinator (2026-12-30)

**Status:** proposal, review policy and residual/duplication register documented; no code changed. Next discussion:
status-document and communication ownership across sessions.

**Base:** `7aa9a0fe` (HEAD when this ledger was written; the repo is also being modified by other active lanes).

## What this round did

- Analysed the multi-session/multi-lead coordination problem on the existing control plane: session-held leases,
  stack/reset running from the primary checkout's working tree, DSH subagents inheriting the parent's cwd, and a
  protocol-only integration lease.
- Recorded the agreed direction in
  [STACK-KEEPER-AND-INTEGRATION-COORDINATOR](../2026-12-30/STACK-KEEPER-AND-INTEGRATION-COORDINATOR.md):
  a long-lived stack keeper service owns the environment lease, stack, DB reset/migrate/seed from a clean
  `origin/main` checkout; a long-lived integration coordinator service is the sole integrator/pusher with a merge
  queue and gates on the merged tree; sessions are clients rooted in their lane worktrees; a DSH plugin is only the
  control/notification surface; push right / stack write are enforced by credential scoping or a remote hook.
- Deliberately closed: review policy and count (per-lane vs per-merge reviews) — deferred to the next discussion.

## Addendum (2026-12-30, review policy)

- Added [REVIEW-POLICY-AND-TEMPLATE](../2026-12-30/REVIEW-POLICY-AND-TEMPLATE.md) — the owner-decided review policy
  and the single shared review template: lane commit gets Standards/Architecture + Spec (docs-only: 1 reviewer);
  fixes get delta re-checks; merged tree gets no repeat dual review (combined gates + live walk; integration-delta
  reviewer only when the merge changed code); accepted P2/P3 residuals must land in `discoveries.md`.
- Added [REVIEW-RESIDUAL-AND-DUPLICATION-REGISTER](../2026-12-30/REVIEW-RESIDUAL-AND-DUPLICATION-REGISTER.md) —
  single register (`discoveries.md`), mandatory `D-nnn` row before review close, new duplication fixed by the lane,
  pre-existing platform-wide duplication promoted at wave boundaries, theme view, ratchet after unification.
- Open next: status-document write ownership and session-to-session communication (who may write `coordinator.md`,
  `LIVE-WALKS.md`, dated docs and the shared main; generated vs hand-edited).

## Decisions

| # | Decision | Alternatives considered | Why |
|---|---|---|---|
| C1 | Authority in two long-lived host services (stack keeper + integration coordinator), durable state on disk, singleton locks | Session-held leases; plugin-as-owner; per-lead stack/DB | Session lifetime is ephemeral/compacted; a plugin lives with one DSH app/profile; per-lead environments add a second source of truth and exceed host resources |
| C2 | Stack keeper serves only a clean dedicated checkout at `origin/main` (full SHA recorded), and runs reset/migrate/seed from that same checkout | Stack from primary working tree (status quo); frozen primary checkout | Primary checkout is routinely dirty; current CLI records primary HEAD and reset/seed from its cwd — not a verified main |
| C3 | One integration coordinator owns `origin/main`: merge queue, rebase onto current main, gates on merged tree, push only when green, then trigger stack refresh | Any session pushes main after local checks; keeping one lead session alive | Concurrent integrators and untested merge combinations; sessions are not durable owners |
| C4 | Sessions and subagents work only in their reserved lane worktree; MERGE/STACK requests go through the services; DSH plugin is a thin request/status/notify surface | Lead in main spawning lane subagents; model tool switching cwd | DSH subagents inherit parent cwd and the repo's manual worktrees are outside DSH's worktree pool |
| C5 | Push right and DB/stack write are enforced by credential scoping / remote hook / keeper-only writer, not by convention | Protocol-only integration lease | A fence inside one session/plugin cannot stop a session with git or DB access |
| C6 | Walk is a temporary window/lock granted by the keeper while it retains ownership; hash/generation/evidence recorded at the merged SHA | Sessions re-acquire the environment lease to walk | Keeps one stack owner while serializing browser use |
| C7 | Review policy: dual review on the lane commit only (Standards incl. DDD checklist + Spec); docs-only 1 reviewer; delta re-check for fixes; no repeat dual review on the merged tree (combined gates + live walk; integration-delta only when the merge changed code); one shared template with mandatory contract checklist | Full dual review per lane + full re-review on merge + full re-review after every fix round | Duplicated work; no comparable format; recurring shortcut/legacy/back-compat findings were caught only ad hoc |
| C8 | Residuals: `docs/progress/discoveries.md` is the only register; every accepted review P2/P3 gets a D-row before close (owner skip recorded); duplication introduced by a change is fixed in the lane, pre-existing platform-wide duplication is registered with owner/target and promoted at wave boundaries; grouped theme view derived from the same rows; ratchet after unification | Leave accepted P2/P3 in review/coordinator prose; force lanes to refactor platform-wide; second ledger | Residuals were being lost, date-ordered and unowned; duplication stays "away from original work" unless scheduled |

## Not changed

No scripts, config, leases, stack, DB or contracts were touched. Reviews were not re-run (documentation only); no
stack or DB operation was run. Only read-only inspection was used for the evidence in the proposal.

## Resume

Next action: decide status-document write ownership and communication (what sessions may write, what the services
generate, what lands on main), then turn the proposal into an implementation plan for the two services, the plugin
tools and the push-enforcement mechanism. No code should start before that is recorded here and in the dated doc.

Start from the commit that adds this ledger and the proposal (`git log -1 -- docs/2026-12-30/STACK-KEEPER-AND-INTEGRATION-COORDINATOR.md`);
parent base `7aa9a0fe`.
