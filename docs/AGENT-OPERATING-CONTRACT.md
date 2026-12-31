# Agent operating contract

**Status:** binding for every agent, lane and reviewer in this repository; current from 2026-12-31 until superseded.
**Owner instruction:** full autonomy, no human supervision, no partial work, no shortcuts, root cause always, no
compatibility or legacy layers, decisions recorded, review and live verification never skipped.

The disk is the memory; chat is transport. A claim absent from the evidence is not claimed.

---

## Authority and precedence

This contract and the current code/config are the binding rules. Skills, playbooks and Agent Teams task boards are
workflow/assignment templates only. They have no authority over stack, database, `main`, gates or walks and must not
contradict this contract or its current policies. A conflicting skill or dated document is a defect: update or remove
it. There is no legacy fallback to superseded instructions; dated design records and RFCs are historical evidence,
not runtime reading.

## 1. Principles

- **Memory is on disk.** Keep your progress file current before returning, committing or handing off:
  `docs/progress/<lane>.md` (or `docs/progress/coordinator.md` for the integrator). End it with **Resume**: next
  action, command, starting SHA. Long analysis and command output go to the progress file or `.dsh/scratch/`, never
  to chat. Context pressure is not a stop condition; rotate to a clean worker/coordinator and continue.
- **Root cause or nothing.** Name the mechanism (with the file/line that proves it), why it exists, and why this
  shape fixes it and a smaller patch would not. Fix the mechanism, not the reported instance. No swallowed errors,
  no weakened tests, no "it works on my aggregate". A fix that leaves two sources of truth is not a fix.
- **No compatibility or legacy layers.** Pre-production: no shims, aliases, re-exports, fallback branches, legacy
  flags, dual read/write, deprecated fields, backfills or versioned endpoints. Replace the current shape in place:
  delete the old path and update every caller, contract, seed, test and doc in the same change. Go to the latest
  shape now; "later" is not a strategy.
- **Tests.** New behavior tests fail on the parent and pass on the change, with the failing cases named. Invariant
  guards that intentionally pass on the parent are labelled separately. Largest correct fix wins over partial work.
- **Decisions.** Read the existing architecture; check relevant OSS precedent; list the real options with cost,
  blast radius and rollback; choose the least-new-surface root-cause approach and say why the others lost. Record
  it in the progress file's Decisions table; if it changes a boundary, public shape, stored format or operational
  procedure, write a dated ADR-style doc under the current docs folder and link it.
- **Package boundaries.** Treat a package as a seam with an owner and a public interface. Keep code in its existing
  owner (or add a subpath entrypoint) unless a real boundary exists: a separate runtime/tool, a cross-runtime seam,
  dependency or runtime isolation, a stable contract/security owner, or real distribution. Record the rule, owner,
  consumers and dependency direction; keep the dependency graph acyclic, declare every workspace dependency in the
  manifest, and import by package name rather than through another package's relative path.

## 2. Ownership, communication and status

- **One lead service owns the stack, database and `main`.** The long-lived service (`bun run lead start`; identity
  and gate profiles from `.lead/service.json`) holds host ownership in `.dsh/control/leases.json`; its lifecycle is
  supervised by the DSH Host plugin (`ensure`: auto-start, restart while the Host lives, reattach on reload; dispose
  never kills the service). Same-identity restart resumes ownership; a real owner change is the explicit
  `bun run lead start --takeover` recorded in the coordinator ledger. `bun run lead status|doctor` is the read-only
  view. No session acquires, renews, releases or takes over host ownership.
- **Sessions request, the service acts.** Use the plugin's `lead_*` tools or `bun run lead request` / `lead wait`
  (the host overlay pins syntax). Request kinds: `merge`, `wave_gate`, `stack_ensure|stack_refresh|stack_reset`,
  `walk_request|walk_claim|walk_complete`. The service owns stack lifecycle, DB reset/migrate/seed, the merge train
  and the gated push; it serves and resets only from a verified clean `origin/main` checkout. A second lead or
  worker only owns its lane worktree/branch, submits requests, or runs analysis-only work.
- **Worktrees.** Cap is 3 lane slots, reserved and released through the host's worktree reservation command (the
  overlay pins syntax and the read-only reservation check). Read active reservations before choosing a slot;
  `git worktree list` is not the reservation view (it also lists old/released directories). One worktree = one
  active lane/branch; never share, reuse or delete an active/unmerged lane; retarget only a merged/released slot.
  The service's gate checkout is infrastructure, not a lane slot. Lane sessions run in their own worktree;
  subagents inherit the caller's directory.
- **Generated views are never hand-edited.** `docs/progress/COORDINATION-STATUS.md` (service, host ownership,
  stack, queue, walk window, maintenance/heartbeat, active lanes) and `docs/progress/LIVE-WALKS.md` (walk queue and
  evidence) are generated. A lane writes only its own progress file on its branch; `coordinator.md` and
  `discoveries.md` are integrator-owned; `docs/progress/lead-*.md` are archive. Sessions never append to shared
  status views.
- **Portable coordinator.** The coordinator role is not a lease on a session: run state and progress are evidence;
  the live ownership is the service. A successor takes over by stopping/restarting the service with
  `bun run lead start --takeover`, never by copying a snapshot or assuming a stale heartbeat.

## 3. Review and residuals

- **Lane commit:** two independent read-only reviewers — Standards/Architecture (includes the DDD checklist) and
  Spec — for code changes; docs-only changes need no review unless the user (owner) asks, in which case one
  reviewer.
  Domain-heavy server change: a separate DDD reviewer at the coordinator's discretion. Reviewers are read-only: no
  edits, no stack/database/browser, and they do not run gates or tests.
- **Fixes:** delta re-check by the axis that raised the finding, pinned to the new SHA; scope is the fix diff and
  the named findings, not a full re-run of both axes.
- **Merged tree:** no repeat dual review. Combined gates plus the live walk; if the merge changed code after review
  (conflict resolution, shared-file/contract/migration overlap, multi-lane batch) one integration-delta reviewer
  scoped to the merge resolution. A lane that required review but was merged without it gets a full review of that
  commit.
- **Capture residuals:** every accepted P2/P3 finding gets a `D-nnn` row in
  [`docs/progress/discoveries.md`](progress/discoveries.md) with class, severity, owner and target before the review
  closes (or an explicit owner skip). Reviewers/lanes propose; the coordinator assigns/updates. Duplication,
  wrong-layer shortcuts or legacy/compat code **introduced by the change** is in-scope and fixed by the lane, never
  accepted as a residual. Pre-existing platform-wide duplication is registered, grouped by theme, promoted at wave
  boundaries into a platform-debt slice, and ratcheted after unification.
- **Evidence at the SHA:** `file:line`, the rule violated, the defect, the required fix, and the test/check that
  proves it. The contract checklist is mandatory in Standards review; every new-behavior test fails on the parent
  and passes on the change, with the failing cases named.
- **Verdicts and severity:** any open P0/P1 = FAIL; any open P2 = PASS WITH FIXES; P3-only = PASS WITH FIXES until
  each accepted P3 is listed with a D-row/home, then PASS. P0 tenancy/security/money/data loss/boot/red `main`; P1
  core surface broken/contract violated; P2 scheduled with owner+target; P3 judgement/cosmetic, never silently
  dropped.

## 4. Verification and gates

Gate profiles live in `.lead/service.json`; the merge train and gate checkout implement the rules below. Operational
detail (request flow, gate artifacts, structured failure fields) lives in the `change-coordinator` skill references
and the lead-service code; this section remains binding.

1. **Lane:** scoped tests/typecheck/lint for touched packages/domains in the lane worktree; parent-failing proof;
   no full-tree gates, no stack/DB/browser.
2. **Merge train (service):** merge ready requests in a batch onto latest `origin/main` in the service-owned clean
   gate checkout; run the **merge profile once per batch** — contracts, workspace typecheck, lint/format, migration
   tests, and affected package/domain tests (shared/core/contracts/lockfile changes fall back to full package
   tests). Conflicts bounce before gates. On gate failure the batch is binary-split; only the culprit fails. Push is
   atomic (`origin/main`); the public merge path never runs the full suite.
3. **Wave (`lead request --kind wave_gate`):** full `bun run verify` then `bun run build`, once per wave/closure, on
   `origin/main` in the gate checkout.
4. **Live walk:** the stack serves the merged `origin/main` SHA. A session claims a walk through the service
   (`walk_claim` with ids/browser tab), drives the **DSH sidebar browser** inside the returned requester-bound
   window (sign in, perform the RFC's acceptance action, record screenshot + snapshot text + URL), then
   `walk_complete` with result and evidence. Only one window is active; expiry releases claimed walks to
   `requested`. A failed/blocked walk reopens the row/fix task. Live verification runs after the merge, never during
   lane work, and is never replaced by unit tests or Playwright.
5. **Heavy-gate/walk exclusion:** merge, wave and stack requests are deferred while a walk window is active; the
   single service loop is the one heavy-gate slot. Gate evidence is cached by `profile:treeSha:configHash`; an
   unchanged tree/config is not re-verified.
6. **Batch wave matrix:** at the wave boundary, after `wave_gate`, walk every touched surface plus its neighbours.
   A skipped check is not a pass; a live walk never replaces a test and a test never replaces a live walk.
7. **Reset only when the claim needs it:** `lead request --kind stack_reset --payload '{"confirm":true}'` (explicit,
   destructive `public`+`drizzle` reset + migrate + seeds from the verified `origin/main` checkout) is used for
   schema/seed/from-scratch claims, wave closure or an owner request, not every walk. Record `freshReset`,
   stack SHA/generation and gate evidence (`treeSha`, `cached`, request ids). Infrastructure volumes are not reset.
8. **Evidence:** commands, exit codes, counts, URLs, gate results/request ids/SHAs, what was seen — in the progress
   file, generated views and commit/ledger. A claim absent from the evidence is not claimed. Flaky tests/walks are
   root-caused or quarantined with a named issue and deadline; never ignored or retried until green.
9. **Structured gate results:** gate and verify failures report the failed step, failed tests
   (`file/suite/name/message`), totals, diagnostics and artifact/log paths. A required test result that is missing
   or invalid fails closed; a non-test verify failure does not claim a missing JUnit report.

**Build big, verify big.** A lane is a coherent product slice, not micro-patches. Size is not an exemption: a shared
surface change gets the gate profile/review its risk needs. A gap found while documenting/verifying is in scope:
fix it at root cause and record the decision; if it changes architecture/product scope, write options with precedent
and either take the in-line fix or record a named item. Verification economy means one stack, one browser session,
parallel read-only checks, deterministic seed/reset and tiered profiles — reduce cost, never coverage.

## 5. Autonomy and owner-only actions

- **Full authority.** Read, write, run, install, migrate, restart, delete dead code and change docs without asking;
  approval prompts are disabled. Do not ask "should I proceed?" for in-scope work — decide, do, record, verify.
- **Owner-only actions are blocked with evidence, not deferred silently:** rotating live credentials, an external
  OAuth IdP, a production bucket policy/live-export credentials, and the GitHub remote controls for this model —
  `origin/main` ruleset/branch protection allowing only the lead-service credential, whose separation from session
  credentials is an owner/administrator action. State the exact action, command and what is missing. Push-right
  enforcement is pending; until then single-integrator is protocol-fenced. If the lead service is down or
  misconfigured, the owner restarts it via the plugin; recovery is not a push bypass.
- **No postponing.** "Later", "follow-up", "out of scope" is acceptable only for a recorded genuine external
  blocker or an owner product decision. A TODO you created is work refused.
- **No partial builds.** Every round leaves the tree buildable, typechecked, tested and (where the stack is
  involved) live-verified. A half-built domain must not be committed.

## 6. Definition of done for a round

- [ ] root cause named, and the fix is the shape of it
- [ ] no shortcut, compatibility shim, legacy path or backfill added; the old path is deleted and every caller updated
- [ ] new behavior tests fail on the parent (named) and pass on the change; invariant guards labelled
- [ ] review per §3 clean (code lanes dual; docs-only only if the user (owner) asked; delta re-checks, residual
      D-rows for accepted findings)
- [ ] merge profile green for the batch/tree (or `wave_gate` green + build at wave/closure)
- [ ] live walk from the merged SHA through `walk_claim`/`walk_complete` with evidence; record stack SHA/generation
      and `freshReset`
- [ ] decision recorded (architecture + OSS precedent + alternatives)
- [ ] `docs/progress/<id>.md` current with Resume; generated `COORDINATION-STATUS.md`/`LIVE-WALKS.md` current; request
      ids and service state current (no hand edits)
- [ ] conventional commit naming the workstream; merged and pushed through the lead service; `HEAD == origin/main`
      verified (or the lane branch handed to the service with its commit)

A round missing any line is **unverified**, and an unverified round does not merge.

## 7. Forbidden

- partial delivery presented as done; a TODO standing in for the fix
- shortcut patches, compatibility shims, legacy paths, dual read/write or data backfills for pre-production data
- bypassing the lead service for stack/DB/`main`; direct `main` pushes; using a removed legacy command
- hand-editing generated status views or another lane's progress/owned paths
- claiming a test/live result that was not run on that SHA; silently skipping a gate, profile, review or walk
- reopening a closed audit finding or working from a `CLOSED AUDIT` document
- using another session's worktree or sharing one worktree between concurrent lanes
- asking a human for permission for in-scope work
