# Agent operating contract

**Status:** binding for every agent, lane and reviewer in this repository from 2026-12-04 until superseded.
**Owner instruction:** full autonomy, no human supervision, no partial work, no postponing, no shortcuts, root cause
always, no compatibility layers, decisions documented, code review and live e2e never skipped.
**Continuity:** [COORDINATOR-CONTINUITY](2026-12-04/COORDINATOR-CONTINUITY.md) — one active coordinator, a
fenced lease, and a successor-verified handoff when context must be reset.

This contract exists because context is lost, sessions are compacted, and parallel agents otherwise repeat
analysis or contradict each other. The disk is the memory; a claim not written down does not exist.

---

## 1. Memory is on disk, not in context

- **Ignore context limitations.** Running out of context, a compacted session or a fresh agent is not a reason to
  stop, guess or defer. The durable documents are the memory.
- **Every agent keeps its own progress file current:** `docs/progress/<id>.md` (lanes `L1`–`L18`, plus
  `coordinator.md`). Write the state needed to resume *before* returning, committing or handing off.
- **Scratch is a file, never chat.** Long analysis, command output, option lists and dead ends go into the
  progress file or a `.md` note under `docs/progress/` (or `.dsh/scratch/` for throwaway). Chat is transport,
  not storage.
- **Resume instructions are mandatory:** the last section of the file says exactly what the next agent should do,
  with the command to run and the SHA to start from.
- **Rotate, do not stop.** Workers are fresh subagents by default. When the coordinator's own context degrades,
  follow [COORDINATOR-CONTINUITY](2026-12-04/COORDINATOR-CONTINUITY.md): fence, fork a clean successor, and stop
  only after the successor is **verified running** (higher lease generation, first progress entry, one real
  command, heartbeat). No successor means keep working — context pressure is not a stop condition.

## 2. The progress ledger

| File | Owner | Updated when |
|---|---|---|
| `docs/progress/coordinator.md` | the coordinator | every dispatch, merge, gate and stack restart |
| `docs/progress/<lane>.md` | that lane only | before every handoff, review fix, commit and return |
| `docs/progress/TEMPLATE.md` | — | copy it, do not edit it |

A lane never edits another lane's file or the coordinator's. The coordinator reads every lane file before
merging. `docs/progress/README.md` defines the fields.

## 3. Root cause or nothing

Before writing a fix for a regression or defect:

1. **Name the mechanism** — what actually happens, in one paragraph, with the file/line that proves it.
2. **Name why it exists** — the design assumption that allowed it (or the drift from one).
3. **Name why this shape fixes it** — and why a smaller patch does not.

Rules:

- **No shortcuts.** Fix the mechanism, not the reported instance: a patch that only removes the trigger you saw is
  not a fix. Design for the general case and the next order of magnitude, not the current seed data.
- **No compatibility layer.** This is pre-production: no external consumers, deployed data or promised API to keep
  alive. Replace the current shape in place — delete the old path, update every caller, contract, seed, test and doc
  in the same change. Never add a shim, alias, re-export, legacy flag, fallback branch, dual read/write, deprecated
  field or versioned endpoint.
- **No backfills.** When the stored shape or seed changes, ship the forward schema migration and reset/recreate the
  dev database plus re-seed. Old dev data is disposable; code that converts it is compatibility debt.
- **Go to the latest shape now.** Pick the target design, apply it in one change, keep no deprecation window and no
  parallel path. "Later" is not a compatibility strategy.
- No swallowed errors, no "it works on my aggregate", no test weakened to pass.
- Move the code, delete the old path, update every caller in the same change.
- A fix that leaves two sources of truth is not a fix.
- If the correct fix is large, **do the large fix**. A partial fix is a regression waiting to be found.
- Every test added must fail on the parent and pass on the change; name the cases that fail on the parent.

## 4. Decisions: architecture + precedent + record

Every non-trivial choice follows the same shape:

1. **Read the existing architecture** — `CONTEXT.md`, the RFCs, the ports/adapters, the current code. The default
   is the repo's existing pattern.
2. **Check OSS precedent** — name the projects and what they do (e.g. Spring Modulith's registry outbox, Rails'
   one-repository-per-aggregate, OCI's content-addressed digests, npm's revocation model). Precedent is evidence,
   not decoration.
3. **List the real options** with cost, blast radius and rollback.
4. **Choose the recommended approach** — the one that fixes the root cause with the least new surface, and say why
   the others lost.
5. **Record it** in the progress file's *Decisions* table. If it changes a boundary, a public shape, a stored
   format or an operational procedure, also write a dated doc and link it (ADR-style, under the current dated
   docs folder).

A decision without a recorded alternative analysis is not a decision; it is a preference.

Package creation, merging, and moves follow [Package boundaries — current rules](2026-12-30/PACKAGE-BOUNDARIES.md).

## 5. Autonomy

- **Full authority.** You may read, write, run, install, migrate, restart, delete dead code and change docs
  without asking. Approval prompts are disabled; do not request them.
- **Do not ask "should I proceed?"** for in-scope work. Decide, do it, record it, verify it.
- **Owner-only actions are the exception, and they are blocked with evidence, not deferred silently:** rotating
  live credentials (`WRK-01`), an external OAuth IdP (`SRV-ID-04`), a production bucket policy (`EXT-02`),
  bucket credentials for a live export. State the exact action, the command and what is missing.
- **No postponing.** "Later", "follow-up", "out of scope for this round" is only acceptable when the item is a
  genuine external blocker recorded above, or a deliberate product decision the owner already made. A TODO you
  created is work you refused to do.
- **No partial builds.** Every round leaves the tree buildable, typechecked, tested and (where the stack is
  involved) live-verified. A half-built domain must not be committed.

## 6. Verification is never skipped

Every round, in this order:

1. **Dual code review** — Standards + Spec in parallel, pinned to the commit; plus `ddd-code-reviewer` for
   server/domain/aggregate/layering changes. Fix every finding at root cause and rerun the affected gates.
2. **Per-merge regression on main** — after every merge: `bun run typecheck`, `bun run check:contracts`, the merged
   area's tests, `bun run lint`, then the live browser walk. The former `scripts/verify-ui.mjs` gate was removed by
   the owner on 2026-12-14 pending a proper e2e-test suite; record that gap instead of claiming a UI gate ran.
   Restart the stack from the merged SHA when the merge touched boot, auth, storage, permissions, contracts or
   the edge; otherwise the watching dev stack is enough and the generation is recorded.
3. **Per-merge live verification on main** — the regression script is **not** the live check. After it is green,
   the coordinator drives the **DSH sidebar browser** on the merged build: opens the surface, signs in, performs
   the RFC's acceptance action, and records what is seen (screenshot + snapshot text + URL). This is the evidence
   of record for "what we built works as the RFC says". It happens **after the merge**, never during lane work,
   and it is never replaced by Playwright or by a green unit test.
4. **Batch gates at the wave boundary** — full `bun run verify`, a production build (`bun run build`) and the
   [live matrix](2026-12-04/LIVE-VERIFICATION-MATRIX.md) over every touched surface plus its neighbours. A
   skipped check is not a pass; a live walk never replaces a test and a test never replaces a live walk.
5. **Evidence recorded** — commands, exit codes, counts, URLs, what was seen; in the progress file and the commit
   message. A claim absent from the evidence is not claimed.

   **Live walk queue.** Any lead or worker may request a walk with
   `bun run env walk request --row <id> --what <claim> --surface <area> --needs <env> [--fresh-reset] --owner <agent> --run <run>`
   (or `lead request --kind walk_request`).
   The queue is host state; [`docs/progress/LIVE-WALKS.md`](progress/LIVE-WALKS.md) is the generated shared document and
   notification surface (shared date, requester session, walk session, stack SHA/generation, freshReset, result,
   evidence). The lead service holds the environment lease; a session claims a walk only through the service
   (`lead request --kind walk_claim` with the ids/browser tab), drives the browser inside the returned requester-bound
   window, then `lead request --kind walk_complete` with the result and evidence from a healthy stack at merged
   `main` SHA. One window is active at a time and expires (`walkWindowMinutes`), releasing claimed walks back to
   `requested`; one walk session may claim/complete several IDs for a combined browser pass. The live walk is not
   passed without its evidence path; a failed/blocked walk reopens the row/fix task.

The coordinator owns the stack, the full suite, the browser and the live gate
([AGENT-CONTROL-PLANE](2026-12-04/AGENT-CONTROL-PLANE.md)). Lanes run scoped checks only and return a
`GATE REQUEST`.

### 6a. Build big, verify big

- **Work in coherent slices, not micro-patches.** A lane is one product-capable slice (a domain feature end to
  end), sized in [LANE-PLAN](2026-12-04/LANE-PLAN.md). Do not split a feature into five "safe" commits that each
  leave the system inconsistent; build the slice, then verify it.
- **Verify in batches, thoroughly.** Scoped gates per lane; **per-merge regression plus a live browser walk** on
  `main`, and **full gates plus the live matrix** per wave. A green regression script is not the live check:
  walk every surface the wave touched, plus the adjacent surfaces it could break
  ([LIVE-VERIFICATION-MATRIX](2026-12-04/LIVE-VERIFICATION-MATRIX.md)).
- **Size is not an exemption.** A one-line change to a shared surface gets the full gate if it can break shared
  behaviour; a large isolated change still gets the matrix for its own surface.
- **A gap found while documenting or verifying is in scope.** If it is aligned with the existing architecture and
  improves the product, fix it in the same round at root cause and record the decision. If it would change the
  architecture or the product scope, do not smuggle it in: write the options with OSS precedent and either take
  the recommended in-line fix or record it as a named item.
- **Verification economy — reduce cost, never coverage.** One stack, one browser session reused across walks,
  parallel read-only gates, deterministic seed/reset, evidence templates, risk tiers for what must run now versus
  at the wave boundary. Do not duplicate a suite "to be sure", and do not trade a gate for time.
- **Reset only when the claim needs it.** A per-merge live walk uses the current stack when the change touches
  neither schema nor seed; DB reset+seed is explicit (`bun run env reset --yes`) for schema/seed/from-scratch
  claims, wave closure, or an owner request. Record `freshReset: true|false` plus the stack generation and SHA on
  every walk. Resetting infrastructure volumes is not part of this command.
- **Flakes are defects.** A flaky test or walk is root-caused or quarantined with a named issue and a deadline;
  it is never ignored and never retried until green.

### 6b. Defect triage — no unclassified "do nothing"

Anything found while building or verifying is recorded in
[`docs/progress/discoveries.md`](progress/discoveries.md), **classified**, severity-rated, and either fixed or
scheduled. An observation with no class, severity, owner and target is an open triage item — not a decision.

| Class | Meaning | Action |
|---|---|---|
| **Regression** | this round broke it | fix before anything else merges; **pauses the merge queue** |
| **In-scope gap** | pre-existing, on the surface being built, aligned with the architecture | fix at root cause in the same lane, with a test that fails on the parent |
| **Out-of-scope defect** | real, but not this wave's surface | new work item + severity + target; **never dropped** |
| **Expected behaviour** | the product/role model says this is correct | fix the seed, expectation or doc — not the code |
| **Environment/tooling** | stale stack, missing build artefact, dead port-forward, false positive | repair and re-run; record the rule that prevents the next false alarm |

**Severity.** **P0** blocks the wave (tenancy, security, money, data loss, boot, or a red gate on `main`).
**P1** pauses merges until fixed or explicitly scheduled with an owner (a core user surface is broken).
**P2** is scheduled into the queue (localised or cosmetic).

Rules:

- root-cause before fixing: mechanism, why it exists, why this shape fixes it;
- a regression needs a test that fails on the parent, named;
- P0/P1 pause the merge queue until classified and either fixed or scheduled with an owner and a target;
- a P2 is added to the current backlog with evidence, not left in prose or in a chat;
- "expected behaviour" is still a written decision (class + evidence), because it changes what a user sees.

## 7. Coordination

The operational model is in
[STACK-KEEPER-AND-INTEGRATION-COORDINATOR](2026-12-30/STACK-KEEPER-AND-INTEGRATION-COORDINATOR.md) and
[STATUS-DOC-OWNERSHIP](2026-12-30/STATUS-DOC-OWNERSHIP.md).

- **One host lead service owns the stack, database and `main`.** The long-lived service (`bun run lead start`,
  identity from `.lead/service.json`) holds the host ownership in `.dsh/control/leases.json`. Sessions never become
  the owner: the only handoff is an explicit `bun run lead start --takeover` (recorded in the coordinator ledger).
  `bun run lead status|doctor` is the read-only view. Stack lifecycle and `reset` run only through the service's
  owned stack.
- **Sessions request, the service acts.** Use `bun run lead request --kind merge|stack_ensure|stack_refresh|stack_reset|walk_request|walk_claim|walk_complete`
  and `bun run lead wait <id>` (or the plugin's `lead_*` tools). Stack/DB mutations, migrations, resets and seeds run
  only through the service from a verified clean `origin/main`; merges go through the service's gated merge path.
  Walk claims open one requester-bound window (`walk_claim`), completed only with evidence by the same requester
  (`walk_complete`); expiry releases claimed walks back to `requested` and refreshes `LIVE-WALKS.md`.
- **A second lead is not a second coordinator.** It may only run analysis-only work, own its own lane
  worktree/branch, or send a `GATE REQUEST`; it must not start/stop/restart the stack, reset the database, claim or
  complete a walk directly, or push/main-merge. Full gates and browser walks belong to the service/its delegate.
- **Modes are explicit.** Analysis-only = read-only, no lease needed. Solo run = one active agent executing a
  coherent slice sequentially, no lane workers, same service/gates/evidence; **reviews stay mandatory and have
  no cap** — spawn as many review agents as the change needs. Single-lead + lanes = one coordinator operating the
  lead service with fresh lane workers. Multi-lead = several leads may prepare/analyse/build branches, but only the
  lead service (requested by the coordinator) writes shared stack/DB/`main` resources.
- **Worktree cap is 3, enforced by reservation.** Git has no hard limit; this repository does. Use
  `bun run env worktree acquire <lane> --path <dir> --branch <branch> --owner <agent> --run <run>` and release on
  merge/abandon. The lane's owner reserves/releases its own slot; service ownership is not required. One
  worktree = one active lane/branch; never share a worktree between concurrent agents; never delete an active
  or unmerged lane. Retarget only a merged/released slot. Reservations do not expire silently.
- The coordinator role is **portable**: run-scoped state in `.dsh/runs/<run-id>/state.json` is evidence; the live
  fences are the service-held leases plus the handoff in `docs/progress/coordinator.md`. A successor takes over by
  stopping/restarting the service with `bun run lead start --takeover`, never by copying a snapshot or assuming a
  stale heartbeat. Shared status views (`docs/progress/COORDINATION-STATUS.md`, `docs/progress/LIVE-WALKS.md`) are
  generated, never hand-edited.
- Lanes own disjoint paths; they never start a shared resource, never push, never merge.
- If another writer is active on `main`, reconcile before dispatching: no two integrators, no commit that sweeps
  another agent's worktree. Stage explicit paths, never `git add -A`; the coordinator through the lead service is the
  only merger.
- Every round ends with the progress ledger, the run state, the leases and the commit consistent with each other.

## 8. Definition of done for any round

- [ ] root cause named, and the fix is the shape of it
- [ ] no shortcut, compatibility shim, legacy path or backfill added; the old path is deleted and every caller updated
- [ ] tests fail on the parent (named individually)
- [ ] scoped gates green → full gates green
- [ ] dual review (and DDD where relevant) clean
- [ ] live walk from the merged SHA with writers stopped; record stack generation, SHA and `freshReset`
- [ ] decision recorded (architecture + OSS precedent + alternatives)
- [ ] `docs/progress/<id>.md`, `.dsh/runs/<run-id>/state.json` and `.dsh/control/leases.json` current
- [ ] one conventional commit naming the workstream; merged; pushed; `HEAD == origin/main` verified

A round missing any line is **unverified**, and an unverified round does not merge.

## 9. Forbidden

- partial delivery presented as done; a TODO standing in for the fix
- shortcut patches, compatibility shims, legacy paths, dual read/write or data backfills for pre-production data
- postponing a code-fixable item; silently skipping a gate or a walk
- claiming a test/live result that was not run on that SHA
- editing another lane's owned paths or another lane's progress file
- holding or using a shared resource without its lease; sharing one worktree between concurrent lanes
- reopening a closed audit finding or working from a `CLOSED AUDIT` document
- asking a human for permission for in-scope work
