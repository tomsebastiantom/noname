# Agent Teams task mapping

DSH Agent Teams (when available) provides a shared task board and teammates. It is the **work-assignment** layer,
not an authority over stack, database, `main`, gates or walks.

## Mechanics to respect

- Tasks carry an owner (a teammate name from `list_agents`/spawn, or the root), `write_scopes` (advisory file/dir
  prefixes — not a lock), and `blocked_by` dependencies. Readiness does not start an owner: the root must
  `send_message` a teammate to act, and `wait_agent` for required teammates before finishing.
- Teammates claim ready tasks themselves with the current revision; the root can reassign tasks to itself or a
  continuable descendant. Write scopes are advisory; enforce isolation with the contract's worktree reservations
  and one worktree per active lane.
- The root is the **Team Lead / coordinator**. Teammates are lane workers, reviewers or analysis-only helpers.
  The Team board is never a second integrator; a second lead is a requester/worker.

## Task shapes

- **Lane task:** owner = lane worker; write scope = its reserved worktree; `blocked_by` = dependencies (contract/
  schema lane before consumers); description references RFC/row, base SHA, lane brief, progress ledger path.
- **Review task:** owner = a different teammate (or reviewer); `blocked_by` = lane implementation task; description
  pins commit SHA/diff and references the review checklist; read-only scope.
- **Integration/wave request:** coordinator uses the lead service outside the board for `merge`, `wave_gate`,
  `stack_*`, `walk_*`; record request id/result in the lane/coordinator ledger and task completion criteria.

## Completion rules

- A lane task completes when implementation + scoped gates + review findings are closed and the handoff/commit (and
  merge request if the coordinator assigned it) exists. Gate/walk success is proven by the service request, not by
  ticking the team task.
- A review task completes with a verdict and findings/evidence, not with code changes.
- Do not duplicate queue/stack/walk state in task descriptions; read `lead_status`/request results and the generated
  views on demand. Do not poll; the plugin notifier handles completion notifications, and root uses
  messages/waits when it genuinely needs another agent's result.
- Without Agent Teams: use fresh subagent workers (`subagent` for task+files, `fork` only when the child needs this
  conversation's reasoning) and written lane briefs/progress ledgers; the same rules apply.
