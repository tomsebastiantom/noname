# Lead — coordination design: stack keeper + integration coordinator (2026-12-30)

**Status:** docs complete; lead service protocol v1, walk window, self-healing phases/maintenance/heartbeat/requester
status implemented and tested; generic plugin built by the other session; plugin Host supervision (auto-start /
restart / reattach via `ensure`) specified in RFC §3.1 for that session; live adoption/stack verification still
pending (service not started; other sessions active). All commits are pushed to `origin/main`.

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
  and the single shared review template: lane commit gets Standards/Architecture + Spec for code (docs-only: no
  review unless the user asks);
  fixes get delta re-checks; merged tree gets no repeat dual review (combined gates + live walk; integration-delta
  reviewer only when the merge changed code); accepted P2/P3 residuals must land in `discoveries.md`.
- Added [REVIEW-RESIDUAL-AND-DUPLICATION-REGISTER](../2026-12-30/REVIEW-RESIDUAL-AND-DUPLICATION-REGISTER.md) —
  single register (`discoveries.md`), mandatory `D-nnn` row before review close, new duplication fixed by the lane,
  pre-existing platform-wide duplication promoted at wave boundaries, theme view, ratchet after unification.
- Added [STATUS-DOC-OWNERSHIP](../2026-12-30/STATUS-DOC-OWNERSHIP.md) — ownership table: machine state is
  authoritative, generated shared views are never hand-edited, lane progress travels with the lane branch, only the
  coordinator writes `main`, sessions request/wait through the plugin; per-session status commits end.
- Added [RFC-GENERIC-DSH-LEAD-PLUGIN](../2026-12-30/RFC-GENERIC-DSH-LEAD-PLUGIN.md) — protocol v1 + plugin contract
  for a creator-permission agent (repo-agnostic plugin, thin surface over `.lead/service.json` command).

## Decisions

| # | Decision | Alternatives considered | Why |
|---|---|---|---|
| C1 | Authority in two long-lived host services (stack keeper + integration coordinator), durable state on disk, singleton locks | Session-held leases; plugin-as-owner; per-lead stack/DB | Session lifetime is ephemeral/compacted; a plugin lives with one DSH app/profile; per-lead environments add a second source of truth and exceed host resources |
| C2 | Stack keeper serves only a clean dedicated checkout at `origin/main` (full SHA recorded), and runs reset/migrate/seed from that same checkout | Stack from primary working tree (status quo); frozen primary checkout | Primary checkout is routinely dirty; current CLI records primary HEAD and reset/seed from its cwd — not a verified main |
| C3 | One integration coordinator owns `origin/main`: merge queue, rebase onto current main, gates on merged tree, push only when green, then trigger stack refresh | Any session pushes main after local checks; keeping one lead session alive | Concurrent integrators and untested merge combinations; sessions are not durable owners |
| C4 | Sessions and subagents work only in their reserved lane worktree; MERGE/STACK requests go through the services; DSH plugin is a thin request/status/notify surface | Lead in main spawning lane subagents; model tool switching cwd | DSH subagents inherit parent cwd and the repo's manual worktrees are outside DSH's worktree pool |
| C5 | Push right and DB/stack write are enforced by credential scoping / remote hook / keeper-only writer, not by convention | Protocol-only integration lease | A fence inside one session/plugin cannot stop a session with git or DB access |
| C6 | Walk is a temporary window/lock granted by the keeper while it retains ownership; hash/generation/evidence recorded at the merged SHA | Sessions re-acquire the environment lease to walk | Keeps one stack owner while serializing browser use |
| C7 | Review policy: dual review on the lane commit only (Standards incl. DDD checklist + Spec); docs-only no review unless the user asks; delta re-check for fixes; no repeat dual review on the merged tree (combined gates + live walk; integration-delta only when the merge changed code); one shared template with mandatory contract checklist | Full dual review per lane + full re-review on merge + full re-review after every fix round | Duplicated work; no comparable format; recurring shortcut/legacy/back-compat findings were caught only ad hoc |
| C8 | Residuals: `docs/progress/discoveries.md` is the only register; every accepted review P2/P3 gets a D-row before close (owner skip recorded); duplication introduced by a change is fixed in the lane, pre-existing platform-wide duplication is registered with owner/target and promoted at wave boundaries; grouped theme view derived from the same rows; ratchet after unification | Leave accepted P2/P3 in review/coordinator prose; force lanes to refactor platform-wide; second ledger | Residuals were being lost, date-ordered and unowned; duplication stays "away from original work" unless scheduled |
| C9 | Status-doc ownership: machine state authoritative; generated shared views (`LIVE-WALKS.md`, coordination status) never hand-edited; one lane ledger on its branch; `coordinator.md`/`discoveries.md` coordinator-owned; only coordinator writes `main`; plugin requests/wait replace status commits | Hand-written status docs per session/lead; shared main editing | Sessions sharing main produce noisy commits/races/stale duplicates; status belongs to the service state |
| C10 | Generic DSH plugin is a thin protocol-v1 client over a repo-local `.lead/service.json` command; authority stays in the service; implementation delegated via RFC to a creator-permission agent | Per-repo plugin, plugin-owned leases, hardcoded Noname paths | One plugin must work across repos; plugin memory is not durable authority |
| C11 | Implement the service as `scripts/lead-core.mjs` + `scripts/lead.mjs` with `.lead/service.json`: durable FIFO queue, singleton pid, both leases held by `lead-service`/`host`, stack actions only from a clean main equal to `origin/main` (fetch+ff or refuse), merge with gates on the merged tree + rollback + push, walk forwarding, `serve --once` for tests | Implement merge/push in a plugin or a per-session lease; keep stack from primary working tree | Authority must be a durable host process; the plugin is a thin client; origin/main and the merged tree need verification before serving/pushing |

## Implementation (2026-12-30)

- Files: `.lead/service.json`, `scripts/lead-core.mjs`, `scripts/lead.mjs`, `scripts/lead-core.test.mjs`;
  `package.json` gains `bun run lead`; `scripts/README.md` documents the service.
- Commands: `bun run lead status|request|wait|cancel|serve|start|stop|doctor`; protocol v1 matches
  [RFC-GENERIC-DSH-LEAD-PLUGIN](../2026-12-30/RFC-GENERIC-DSH-LEAD-PLUGIN.md).
- Behaviour: `serve` acquires both leases with the configured identity, owns a singleton pid, processes one queued
  request at a time, renews leases, releases on exit. Stack `ensure`/`refresh`/`reset` call
  `refreshMainCheckout` first (fetch, branch main, no source changes outside docs/.dsh/.lead, fast-forward or refuse
  if ahead/diverged); `stack_reset` needs `{"confirm":true}`. `merge` resolves the target commit, refreshes main,
  merges with `--no-ff`, runs configured gates, pushes `origin main`, and resets `--keep` to the base on gate/push
  failure; a successful merge enqueues `stack_refresh`. `walk_request` forwards to `dev.mjs walk request`.
- Walk flow implemented (this round): `walk_claim` opens one requester-bound window (`walkWindowMinutes`, default
  30) for a set of walk ids/browser tab/fresh-reset flag, executes the existing walk claim under the service
  identity, records the requesting executor session and stack SHA/generation; `walk_complete` accepts only the same
  requester for exactly those ids with result/evidence, then clears the window. Expiry releases still-claimed entries
  back to `requested`, marks the walk session expired and regenerates `LIVE-WALKS.md`. `walk_request` queues a walk.
- Dev CLI shape: `scripts/dev.mjs` keeps stack process control, read-only `status`, worktree reservations and walk
  `request/list/doc`; stack mutations require the environment ownership already held by the lead service. The `lease`
  command and `--force` option are gone; `scripts/dev-cli.test.mjs` covers the new shape.
- Generated status view: `docs/progress/COORDINATION-STATUS.md` is generated by the lead service on startup, after
  each handled request, on walk-window expiry and on stop, and by `bun run lead status --write-doc`. It reports
  service state, host ownership, stack SHA/generation, queue counts/pending requests, active walk window and active
  lane worktrees. `status --json` returns `walkWindow` and `statusDoc`.
- Tests run this round: lead `bun test scripts/lead-core.test.mjs --timeout=180000` — 7 pass / 0 fail (queue, durable
  store, origin/main refusals, CLI protocol, stack ensure/reset confirm, merge gates+rollback, walk window lifecycle
  + expiry); `bun test scripts/dev-cli.test.mjs --timeout=120000` — 5 pass / 0 fail; full `bun run test:scripts` —
  205 pass / 0 fail across 7 files. `bun run docs:check` exit 0 (60 pages, 0 errors). `bun fmt` + `bun lint` on the
  changed scripts: clean.
- Not implemented / residual: generic plugin code (RFC delegated, installed by the other session with 36 tests);
  push-right enforcement (remote hook/credential) remains protocol-fenced; DSH session cwd routing; live stacking
  of the service against the running dev stack (the shared checkout is ahead of `origin/main` and other sessions are
  active, so `refreshMainCheckout` correctly refuses; no live stack/DB action was taken). `AGENTS.md` still carries
  the old lease sentence and has another session's uncommitted edits, so it was not rewritten in this round.
- Protocol conformance fixed after the plugin session reviewed the service: `.lead/service.json` now carries the
  RFC `command` (`["bun","scripts/lead.mjs"]`) and `wait` returns `{protocol:1, request:{...}}` like the other
  commands. RFC §2.2/§4 now state that `request` is durable while the daemon is stopped and the plugin must surface
  `status.service.running=false`.

## Self-healing service round (2026-12-30, follow-up)

- `scripts/lead.mjs` / `lead-core.mjs`: `ensure` (start only when no live pid; same-identity restart reuses leases),
  `pause`/`resume`/`drain` maintenance commands, `service-state.json` with pid/startedAt/heartbeatAt/maintenance,
  `status --requester <session-id>` returning that requester's requests, and request `phase`/`journal` persistence.
- Merge phases: `merging` (base/target/targetCommit), `gates` (mergedSha/gateResults), `pushing`; stack phases:
  `refreshing`/`running` with mode and mainSha. On `serve` startup, running requests are reconciled: a merge whose
  merged SHA is on `origin/main` is marked done; an unpushed local merge is rolled back to the journaled base and
  requeued; stack actions requeue; other kinds fail so the requester retries explicitly. `status`/doctor/status doc
  expose service heartbeat and maintenance.
- Supervision model chosen: minimal supervision inside the DSH Host plugin (RFC §3.1) — on apply and on a timer it
  calls `ensure --json`; this auto-starts the detached service, restarts it if it exits while the Host lives, and
  reattaches after plugin reload; dispose never kills the service. No OS supervisor for the single-DSH-app setup.
- Tests this round: `bun test scripts/lead-core.test.mjs --timeout=180000` — 9 pass / 0 fail (adds ensure/maintenance/
  drain and startup-recovery merge/stack tests; requester-status assertion added to the CLI test). `bun fmt` + `bun
  lint` on lead scripts clean; full `bun run test:scripts` — **207 pass / 0 fail** across 7 files; `bun run docs:check`
  exit 0 (60 pages, 0 errors). `docs/progress/COORDINATION-STATUS.md` regenerated with heartbeat/maintenance lines.
- Remaining for the plugin agent per RFC §3.1/§2.2: supervision timer calling `ensure`, pass the calling session id
  to `status --requester` for `lead_status`, never kill the service on dispose; plugin README kind list.

## Gate profiles + merge train round (2026-12-30, follow-up)

- `.lead/service.json` now defines `gate.checkout` (`../noname-gate`, service-owned linked worktree with its own
  deps via `gate.setup`: `bun install --frozen-lockfile`) and profiles:
  - `merge`: `check:contracts`, `typecheck`, `lint`, `format:check`, migration tests
    (`packages/server/src/migration-index-safety.test.ts`, `migration-journal.test.ts`), and
    `bun scripts/gate-affected-tests.mjs --base ${base} --head ${head}`.
  - `wave`: full `bun run verify` + `bun run build`, run once per wave/closure via `wave_gate`.
  - `merge.gates` / per-merge `bun run verify` removed; merge requests never run the full suite.
- New `scripts/gate-affected.mjs` + `scripts/gate-affected-tests.mjs` (with tests): domain → domain dir, package →
  package, scripts → scripts; shared/core/contracts/lockfile → full package fallback; docs → nothing.
- Merge train in `scripts/lead.mjs`: claims up to `merge.maxBatch` (default 5) queued merge requests, merges them in
  order onto latest `origin/main` in the gate checkout, bounces conflicts before gates, runs the merge profile once
  per batch, pushes atomically (`git push origin HEAD:main`), and on gate failure binary-splits the batch (only the
  failing request fails; passing halves push sequentially on the new origin/main). Outcomes per request include
  `mergedSha`, `base`, `treeSha`, `gates`, `cached`, `batchSize`.
- `wave_gate` request kind runs the wave profile on origin/main in the gate checkout; passed evidence is cached in
  `.dsh/control/lead/gate-cache.json` keyed by `profile:treeSha:configHash` (payload of profile + setup), so an
  unchanged tree/config is not re-verified; cache hit returns `cached: true` with stored results.
- Walk exclusion: when a walk window is active, `merge`, `wave_gate`, `stack_ensure/refresh/reset` are not claimed
  from the queue (other requests such as `walk_complete` still run); the single service loop is the one heavy-gate
  slot. Gate checkout is independent of the primary/stack checkout; stack refresh remains a queued follow-up after a
  pushed batch.
- Tests: `bun test scripts/gate-affected.test.mjs scripts/lead-core.test.mjs --timeout=180000` — 17 pass / 0 fail
  (batch pass/push, failing-batch split, conflict bounce, wave_gate cache reuse, walk-window deferral, plus all prior
  service/walk/recovery tests). Full `bun run test:scripts` — **215 pass / 0 fail** across 8 files; `bun run
  docs:check` exit 0 (60 pages, 0 errors); `bun fmt` + `bun lint` clean on all changed scripts.
- Not implemented / residual: push-right enforcement (ruleset/scoped credential); break-glass was later dropped
  (owner-declared hotfix section); DSH session-cwd routing, plugin supervision timer/requester pass (other session),
  live cutover/walk on this host (main ahead of
  origin/main with active sessions). AGENTS.md old lease line still awaits the other session's uncommitted edits.
- Structured gate-results RFC added:
  [RFC-STRUCTURED-GATE-RESULTS](../2026-12-30/RFC-STRUCTURED-GATE-RESULTS.md) — JUnit output through test
  wrappers (`LEAD_JUNIT_FILE`), canonical `gate-verify.mjs` with `LEAD_GATE_RESULT_FILE`, service-side parsing
  (`failedStep`, `failedTests`, `diagnostics`, `logFile`) and plugin display-only contract; artifacts under
  `.dsh/control/lead/logs/<request>/<attempt>/`, never in the gate checkout or plugin repo.

## Structured gate results (2026-12-30, follow-up)

- Implemented per [RFC-STRUCTURED-GATE-RESULTS](../2026-12-30/RFC-STRUCTURED-GATE-RESULTS.md):
  - `scripts/gate-test-runner.mjs` + `scripts/run-gate-tests.mjs` (JUnit reporter only when `LEAD_JUNIT_FILE`
    is set, exact path, parent dir, preserved args/env/stdio/exit), `gate-affected-tests.mjs` uses the helper
    and writes a valid empty JUnit report for a docs-only/no-target diff; `package.json test` and the
    `.lead/service.json` migration step use the wrapper.
  - `scripts/gate-verify.mjs` is now `package.json verify` (contracts → lint → format → typecheck → test,
    fail-fast), writes protocol-1 step summary to `LEAD_GATE_RESULT_FILE` (failedStep, diagnostics, step
    exit codes, junitFile) with the same behavior when env is unset.
  - `scripts/junit-report.mjs` focused parser (totals, failed file/suite/name/message, skipped, entities,
    invalid/unclosed/empty, missing file).
  - `scripts/lead.mjs` (on top of the other session's full-log capture): step metadata `junit` /
    `gateResult`; per-request/attempt artifact paths under
    `.dsh/control/lead/logs/<request>/<attempt>/artifact-NN-<step>.{junit.xml,result.json}`; child env paths;
    parses JUnit + verify result; stores compact `failedStep`, `failedTests`, `totals`, `diagnostics`,
    `junitAvailable`, `junit` / `gateReport`, `logFile`, `junitFile`, `gateResultFile` in `gateResults`,
    failed `request.result` and `request.journal`; exit 0 with required report missing/invalid fails closed;
    verify wrapper failure attributes `verify → lint` etc.; merge-train outcomes carry structured details.
- Tests: `bun test scripts/junit-report.test.mjs scripts/gate-test-runner.test.mjs scripts/gate-verify.test.mjs
  --timeout=180000` — 11 pass / 0 fail; `bun test scripts/lead-core.test.mjs --timeout=240000` — 16 pass /
  0 fail; full `bun run test:scripts` — **229 pass / 0 fail** across 11 files; `bun run docs:check` exit 0
  (60 pages, 0 errors); `bun fmt --check` + `bun lint` on all changed scripts clean.
- Still for the plugin session: render compact structured fields in `lead_wait` errors / completion
  notifications; no XML or text parsing; plugin text-parser prototype stays removed.
- Residual: push-right enforcement (break-glass later dropped), session-cwd routing, live cutover/walk (service not started;
  other active sessions). `scripts/dev.mjs` and the build script were not changed in this round.
- Review follow-up: `gateFailureDetails` carries top-level `logFile`/`logError`/`junitFile`/`gateResultFile`
  on failed `request.result`; `gateErrorMessage` only mentions a missing JUnit report when the actual failed
  step is the test step (not when verify failed at lint/format/typecheck/contracts); JUnit parser deduplicates
  `failedTests` by `file|suite|name`. Parser 5/5, full scripts **230 pass / 0 fail**, fmt/lint clean.

## Coordinator skills + Agent Teams proposal (2026-12-31)

- Added [COORDINATOR-SKILLS-PROPOSAL](../2026-12-31/COORDINATOR-SKILLS-PROPOSAL.md): shared
  `change-coordinator` core + thin `feature-coordinator` (optional hotfix/debt) playbooks + single
  `noname-change-coordinator` host overlay; layer ownership/precedence; change-type modes; Agent Teams task-board
  mapping (assignment only; lead service remains authority); lead plugin/service integration; context-budget /
  progressive-disclosure rules; migration plan. No skills, AGENTS/contract or code changed by this proposal.
- Proposal rewritten 2026-12-31 to the final placement: dated 2026-12-30 docs are historical only (no active
  AGENTS/contract/skill links); AGENTS.md becomes a short bootstrap + context budget; contract owns binding rules
  and the no-legacy precedence sentence; operational procedure/templates move into
  `change-coordinator` + `references/`, thin feature/hotfix/debt playbooks, and the `noname-change-coordinator`
  overlay; lead service/plugin and Agent Teams remain authority vs assignment layers.

## Not changed

The documentation commits touched only docs; the service implementation commit `312e0b48` touched `.lead/service.json`,
`scripts/lead*.mjs`, `package.json` and `scripts/README.md`. No leases, stack, DB or product contract were touched; no
live stack/DB operation was run. Evidence above comes from read-only inspection and the focused temp-repo tests.

## Coordinator skills migration (implemented 2026-12-31)

- Created `.dsh/skills/change-coordinator/` (shared core + 7 references: review, residuals, status-docs,
  structured-results, lane-brief, team-tasks, lead-service); thin `feature-coordinator` and `debt-coordinator`
  playbooks; one `noname-change-coordinator` host overlay. `hotfix-coordinator` was created then removed the same
  day (next section). Deleted `backlog-coordinator` and `noname-backlog-coordinator`; no aliases. `.gitignore`
  whitelists the three generic skill dirs.
- AGENTS.md trimmed to short bootstrap + skill loading + context budget. Contract rewritten self-contained:
  review/residual/status/gate/package-boundary binding rules inlined, no links to dated 2026-12-30 working docs,
  precedence paragraph added (conflicting skill or dated document is a defect; no legacy fallback).
- Proposal marked implemented with settled decisions: separate feature/debt playbooks, chosen names, old skills
  removed, AGENTS/contract migrated. Same day revised: hotfix removed from agent skills; break-glass dropped. See
  next section.
- Added `scripts/active-instructions.test.mjs` ratchet: active instructions and skills must not contain the old
  skill names, removed session lease commands (`env lease acquire|renew|release`, `HOST_LEASES`), or dated
  2026-12-30 links; old skill files must stay deleted. The owner removed this test the same day (next section).
- Verification at that commit: ratchet 1/1 pass; `bun run test:scripts` **231 pass / 0 fail** across 12 files;
  `bun run docs:check` exit 0 (60 pages, 0 errors); fmt/lint clean on the new test. No service, plugin, product code,
  stack or DB change.

## Owner-declared hotfix and break-glass removal (2026-12-31)

- Owner decision: no break-glass credential/runbook. If the lead service is down or misconfigured, the owner
  restarts it via the plugin; owner restart is recovery, not a push bypass.
- Removed `hotfix-coordinator` from `.dsh/skills` (and the `.gitignore` allowlist), so it is no longer an
  auto-loaded agent skill. The owner-declared manual mode is [OWNER-HOTFIX](../OWNER-HOTFIX.md), read only when the
  owner explicitly declares a hotfix and assigns the session; it is not linked from AGENTS, the contract or normal
  skills.
- Manual hotfix flow for the assigned session (not the owner): owner declares and assigns; session pauses the lead
  service (`lead drain`, keeping leases and plugin supervision), stops the stack, works in the original worktree on
  a branch from `origin/main`, gets independent review, merges/pushes `main` directly, starts the stack manually,
  tests on merged `main`, resumes the service. Other agents stay in their own worktrees.
- Contract §5 no longer requires break-glass; push-right ruleset/scoped service credential remains pending owner
  work. Overlay/hotfix pending lines removed.
- Docs-only review rule: contract §3/DoD, `references/review.md`, core skill and the owner runbook now say code
  changes get the required review; docs-only changes need no review unless the user (owner) asks (then one
  reviewer). Code review is unchanged.
- Owner removed `scripts/active-instructions.test.mjs` (no ratchet test needed); no replacement guard.
- Worktree-discovery gap found by session `session-35acf912-426d-4f31-aa58-45e40083ffb4`: contract/overlay had the
  never-reuse-an-active-lane rule, but no read-only reservation check, so it had to grep the scripts. Contract §2,
  the core skill's pin/plan steps and the overlay now pin `bun run env worktree status --json`; `git worktree list`
  is explicitly the directory view, not reservations, and `bun run lead status --json` is the read-only service view
  (`--write-doc` only when the generated view is needed). That session had not reserved or reused any worktree yet.
- `bun run docs:check` passes; no service, plugin, product code, stack or DB change in this round.

## Resume

Next action: hand RFC §3.1 to the plugin session for the supervision timer + requester status pass; then cut over —
ensure `main == origin/main`, `bun run lead drain`, stop/park other writers, run
`bun run lead start --takeover`, verify `bun run lead status --write-doc` shows `lead-service/host` ownership and the
generated view, exercise one fresh session with the plugin (`lead_status` / `lead_request walk_claim` /
`lead_wait`), then run the live dev-stack walk through `walk_claim`/`walk_complete`. Add push-right enforcement
(remote ruleset or scoped credential) and session-cwd routing before full trust.

Service implementation commits: `312e0b48`, `55f7dcd4`, `d6516462` (docs base `7aa9a0fe`; earlier docs commits
`37b9dbe9`, `683020f7`, `f45f4984`, `29a45b68`).

Final docs/contract/AGENTS commits: `ac5a2174`, `d10e1ce2`, `4b36710d`. Pushed to `origin/main`; `HEAD ==
origin/main == 4b36710d`. Remaining uncommitted files in the working tree belong to other active sessions
(`docs/progress/LIVE-WALKS.md`, `coordinator.md`, remote-infra docs/research) and were not part of these commits.

Structured gate-results implementation commit: `8495d23d` (JUnit wrappers, canonical `gate-verify.mjs`,
`junit-report.mjs`, lead-service parsing/compact result fields, tests + RFC). Pushed to `origin/main`;
`HEAD == origin/main == 8495d23d`. Plugin-session renderer of the compact failure fields remains the next
plugin item.

Coordinator skills migration commit: `30ba9036` (new skills/playbooks/references, old skills deleted, AGENTS
bootstrap, self-contained contract with precedence, implemented proposal; ratchet test later removed by the owner).
Pushed to `origin/main`.

Owner hotfix/review-policy commit: `33bcff4f` (owner-only manual hotfix runbook, hotfix skill removed, break-glass
dropped, docs-only review only on user request, ratchet test deleted). Pushed to `origin/main`;
`HEAD == origin/main == 33bcff4f`.

Worktree-reservation skill fix commit: `21281abf` (contract §2, core skill pin/plan and overlay now pin
`bun run env worktree status --json`; `git worktree list` is not the reservation view; `lead status --json` is the
read-only service view). Pushed to `origin/main`; `HEAD == origin/main == 21281abf`.

Full-contract-read skill fix commit: `3802b476` (AGENTS.md and the core skill read order now require reading
`docs/AGENT-OPERATING-CONTRACT.md` in full — it is short; no prefix-only read — so coordinators see autonomy, DoD and
forbidden sections as well as review/gates). Pushed to `origin/main`; `HEAD == origin/main == 3802b476`.

Start from `3802b476`.
