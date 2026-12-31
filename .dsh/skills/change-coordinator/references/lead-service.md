# Lead-service request flow (generic)

The host overlay pins the actual command/tool syntax, paths and service config. This reference is the procedure.

## Ownership

- One long-lived lead service owns stack, database, `main`, queue, merge train, gate profiles, walks, logs and
  structured results. The DSH Host plugin is the session control surface + lifecycle supervisor (`ensure` timer);
  sessions never acquire leases or touch shared resources directly.
- Same-identity restart resumes ownership; a real owner change is an explicit `takeover` recorded in the coordinator
  ledger. Maintenance `pause` stops dispatch; `drain` pauses and waits for the running request; `resume` re-enables.
- A crashed service's durable queue/journal recovers on startup: merges already on `origin/main` complete; unpushed
  local merges roll back and requeue; stack actions requeue; other interrupted kinds fail for explicit retry.

## Request kinds and sequence

| Kind | Purpose | Notes |
|---|---|---|
| `merge` | submit a lane commit/branch for integration | payload names the branch or SHA; service batches onto latest `origin/main` in the gate checkout, runs the merge profile once per batch, pushes atomically, binary-splits gate failures, bounces conflicts to the owning lane |
| `wave_gate` | full verify + build on `origin/main` once per wave/closure | full profile only here |
| `stack_ensure` / `stack_refresh` / `stack_reset` | service-owned stack lifecycle/DB reset+seed | reset requires explicit `{"confirm":true}`; use only when the claim needs it; stack refresh follows accepted merges |
| `walk_request` | queue a live walk for a surface/claim | requester submits row/what/surface/needs (+fresh-reset reason) |
| `walk_claim` | open one requester-bound walk window | payload ids/browser tab; service uses its own ownership; one active window; expiry releases claims |
| `walk_complete` | close the window with result + evidence path | same requester; result passed/failed/blocked; evidence required |
| `cancel` | cancel a queued request | before dispatch |

- Coordinator/dispatcher requests; workers only submit what their task allows. Always capture `request.id`, wait for
  terminal state (plugin notifications/no-poll; explicit wait only when needed), and record `mergedSha`, `treeSha`,
  gate result/status, log/JUnit paths and error fields in the lane/coordinator ledger.
- Merge/wave/stack requests are deferred while a walk window is active; gate and walk never overlap. Gate evidence is
  cached by `profile:treeSha:configHash`.
- Structured results (`references/structured-results.md`): read compact `request.result` fields; never parse logs in
  the plugin; full logs are paths read on demand.
- Close: release worktree reservations, archive/clean scratch, keep generated status current; stop the service only
  when closing the host (never bypass service ownership for `main`).
