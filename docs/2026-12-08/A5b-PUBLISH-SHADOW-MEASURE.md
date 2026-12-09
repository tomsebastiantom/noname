# A5b part 2b — publish, shadow, measure (L30): round 2

**Status:** **built** on `lane/L30` (base `7852cef8`), **round 2** after dual review (no open P0; twelve P1s, six of them
invalidating the measurement or the handoff). **No cutover, no deletion.**
**Date:** 2026-12-08
**RFC:** [RFC-WORKFLOW-006 §7 steps 3–4](RFC-WORKFLOW-006-MIGRATION.md) (publish → shadow → measure) · §6 (occurrence) · §8
triggers. **The cutover, the deletion, the instance-store end state and the honest revert rule are §6 of this document and
[the end-state decision](DECISION-MACHINE-DOMAIN-END-STATE.md).**

---

## 1. What this lane delivers (round 2 scope, after the owner's cut)

The owner cut the CLI/ops polish (`--retire`, operator-id validation, more apply-CLI surface): cancellation of the migration
is a one-off operator action on the database, not a product feature. What remains is only what protects real behaviour:

| # | Deliverable | Mechanism | Gate |
|---|---|---|---|
| 1 | **Publish** (RFC §7 step 3) | `--apply --operator <id>`: refuses on any gate before writing, publishes through RFC-005's lifecycle under a named human operator, re-plans and requires `reuse` everywhere before exit 0 | `backfill-apply.test.ts` (10) · `backfill-apply.integration.test.ts` (DB-gated, 1) · `backfill-cli.test.ts` (14) |
| 2 | **Shadow** (RFC §7 step 4a) | every `MachineEngine.transition` also computes through the **document computer**, pinned by the map per `(machine, definition.version, event)`: detached, isolated, capped, counted, **no effects** | `machine-shadow.test.ts` (15) · `transition-shadow.test.ts` (7) · `document-computer.test.ts` (13) · `machine-shadow.test.ts` (composition, 4) |
| 3 | **Measure** (RFC §7 step 4b) | edge sweep over **every declared `(state, event)` edge** + the money path, reporting p95, a machine-relative latency ratio, write amplification and the mismatch count against a budget that is a value | `machine-shadow.test.ts` → "sweeps every declared edge…" + "judges each gate independently" |
| 4 | **Occurrence** (RFC §6) | the shadow's run carries `occurrenceKey = "<instanceId>:<revision>"`; one run and one commit per occurrence; a stale retry produces neither | `machine-shadow.test.ts` → occurrence case · the harness's `shadow runs = transitions = distinct occurrences` |
| 5 | **Published-only resolution** (round 2, P1-4) | the map fills `definitionId` **only for `published` rows**, and the computer refuses a non-published pin with `NoTranslatedDocumentError` — so the shadow (and L31's pinned start) cannot execute a draft the service would refuse to start | `document-computer.test.ts` → "refuses a draft version…" · `machine-shadow.test.ts` |
| 6 | **Idempotent, additive guard registration** (round 2, P1-5/P1-6) | `createMachineDomain` registers the vertical's guards through `ensureGuards` (skips names already claimed, logs it once) and **merges** additions over them; the registry itself still refuses two different predicates under one name (VER-05) | `guard-registration.test.ts` (4) |
| 7 | **`known_difference` by cause** (round 2, P1-7) | the rejected arm carries `cause: "unhandled" \| "guard" \| "self_transition"` (set by both computers from the declaration); the shadow excuses the no-op self-transition **only** when the cause says so, so a guard divergence on a self-edge is a mismatch | `machine-shadow.test.ts` → comparator case · `engine-split.test.ts` (tightened) |
| 8 | **Handoff repair** (round 2, P1-8/P1-9/P1-10) | the port, the occurrence key and the guard registry are extracted (`transition-port.ts`, `guard-registry.ts`) so the deletion's step 1 no longer deletes the survivors' dependencies; the instance-store end state is decided; the revert rule is stated as irreversible | `docs/2026-12-08/DECISION-MACHINE-DOMAIN-END-STATE.md` · RFC-006 §7 step 6.0/6.1 · §6.4 below |
| 9 | **Shadow-run marking** (round 2, P1-12/P2) | shadow runs are stamped (`__shadow`), excluded from the due queue, the claim and the lease reclaim (a crashed comparison is never re-advanced through production ports), and purgeable on their own retention (`purgeShadowRuns`, scheduled as `workflows-shadow-retention`) | `shadow-run.test.ts` (3) |

Still owed to a deployment (below, §5): the DB-backed apply, the Postgres-backed measurement, and a live zero-mismatch window.

> **L31 update (2026-12-08, round 2): the shadow is deleted with the XState path, and the measurement changed shape.**
> `measure:machine-shadow` and this section's harness no longer exist. The deployment gate the review asked for (P0-1) is
> `pnpm --dir packages/server measure:machine-shadow-pg` (the name is kept from this document), documented in **RFC-006
> §13.4.1**: it drives the production document computer against the **real estate** (312 published documents, org
> `398655937176469540`, 460 transitions over 18/18 edges) and gates on **0 mismatches**, one run per occurrence, and p95
> against `2 × 14.8 × measured write cost` (p95 338 ms vs a ~676 ms ceiling at ~22.8 ms/write). The numbers in §2 below stay
> as the **in-process** evidence they are; the 70 ms absolute bound is an in-process bound and must not be applied to a
> database run. Every row the PG script writes carries `occurrenceKey = "measure:…"` and is removable with `--purge`.

## 2. Measured numbers (round 2)

```
pnpm --dir packages/server measure:machine-shadow          # 20 repetitions, exit 0  [DELETED in L31: see the note above]
```

```
Machine→workflow shadow measurement — BUDGET OK (single-flight)
  transitions 460 · observations 460 · shadow runs 460 · distinct occurrences 460
  coverage 18/18 edges · live rejections 0 · terminal states refunded 20
  shadow latency p50 9.702 ms · p95 20.992 ms · max 46.814 ms     (second run: 6.709 / 13.615 / 53.793)
  live latency   p50 0.327 ms · p95 0.665 ms · max 9.978 ms
  latency ratio p95 31.567× (ceiling 120×) · absolute ceiling 70 ms   (second run: 26.284×)
  write amplification 13.783 rows+events per transition (budget 16): 6340 total =
    460 createRun + 460 claim + 1960 saveRun + 3460 events + 0 other
  agreement 460 · known difference 0 · mismatch 0 · shadow failure 0 · dropped 0
  classes: none
  gates: mismatch 0 OK · ratio ≤ 120× OK · p95 ≤ 70 ms OK · writes ≤ 16 OK ·
    one run per occurrence OK · coverage OK · live refusals OK
```

**Coverage is a count, not a claim.** `machineTable` enumerates 13 cart edges + 4 inventory edges = **18**, every one is
driven on an instance seeded in its source state (an unhandled-event row is only reachable by seeding it), and the harness
gates `exercised === enumerated` with the missing edges named. The money path is driven 20 times with its terminal state
asserted (`refunded` ×20). Round 1 covered 5 of 18 edges; that is the review's P1-3, closed.

**Write amplification, two shapes.** 13.783 rows+events per transition over the whole sweep (460 transitions: 1 `createRun`
+ 1 `claimRun` + ~4.3 `saveRun` + ~7.5 `appendEvent`), and **14.8** for a money-path transition alone (round-1 run, 100
transitions: 1 + 1 + 4.6 + 8.2). The budget's ceiling (16) is above both; the deployment ceiling's arithmetic uses 14.8, the
peak-cost shape (below). **RFC-006 §4 D6's "~6–10 writes" estimate is wrong by ~50%** and is recorded as corrected.

**The latency gate is machine-relative, and the absolute one is a sanity bound.** Absolute milliseconds are not portable: a
clean machine missed round 1's 25 ms ceiling at 31.3 ms while the same code measured 9–16 ms here (review P1-1). The gate is
therefore `p95(shadow) / p95(live)` — both from the same host in the same run, and a slower host raises both. Measured
**31.567×** against a **120×** ceiling (~3.8× headroom). The absolute ceiling (**70 ms**) is ≥2× the worst observation on the
reference class, and exists only so a pathological host cannot pass on a ratio.

**The reference class, stated rather than assumed:** laptop-class dev machine, Node 24, in-memory stores, the measurement run
on a quiet process. The gate is **not** held by the test suite (which runs beside dozens of files); the suite's in-test
budget uses a loose absolute bound (5 s) and the same ratio gate, and the ceiling is gated by the script above.

**The deployment ceiling has its own basis, stated once in code** (`deploymentCeilingMs` in `shadow-measure.ts`):
`2 × 14.8 writes × the deployment's measured per-write cost`. The earlier 25 ms figure was `~3 ms × ~8 writes` — the *old
estimate* of the write count, contradicting the measured 14.8 (review P1-2). The in-process ceiling is not that number (there
are no network writes in it) and this document no longer pretends otherwise.

**Run-to-run variance:** across two runs on this machine the absolute figures moved (shadow p95 **13.6–21.0 ms**, max
46.8–53.8 ms) while the **ratio stayed in 26.3–31.6×** and the write decomposition (13.783), mismatch count (0) and
occurrence counts (460/460) were identical. The reviewer's clean-but-loaded machine measured 31.3 ms absolute — that is the
same code, and it is why only the ratio is the portable gate.

## 3. Operating procedure

### 3.1 Publish the documents (once per estate, idempotent)

```bash
# 0. Dry run — the default; writes nothing.
DATABASE_URL=… pnpm --dir packages/server plan:machine-backfill -- <orgId> [orgId…]
#    exit 0 = gates pass · 1 = a gate failed (refused/collisions/parity/estate) · 2 = no verdict

# 1. Publish through RFC-005's lifecycle under a NAMED human operator.
DATABASE_URL=… pnpm --dir packages/server plan:machine-backfill -- <orgId> --apply --operator <id>
```

Refuses before writing on any gate failure; `create`/`new-version` → author + publish, `publish` → publish the stored version
(the author→publish crash window), `reuse` → nothing. Then it **re-plans** and exits 0 only when every document is `reuse` at
the same version. Publishing/retiring stays human-only in the lifecycle table; nothing here bypasses it.

**Rollback:** nothing to undo. A published version is immutable and unread until the cutover; to take it out of service an
operator retires it through the normal definition service (`service.retire`, RFC-005) — **deliberately not a CLI feature**
(owner's scope cut: cancelling the migration is a one-off operator action, not a product surface).

### 3.2 Shadow (opt-in per deployment)

```bash
MACHINE_TRANSITION_SHADOW=1     # also accepted: true, on, yes (case-insensitive); anything else is off and reported
```

Boot logs `transition shadow ON`. Every transition is then also computed through its **published** translated document and
compared: `agreement` / `known_difference` (the recorded no-op self-transition, and **only** when the live computer's cause is
`self_transition`) / `mismatch` (`state`, `context`, `rejection`) / `shadow_failure` (`no_document`, `error`, `timeout`,
`dropped`). Metrics: `noname_machine_shadow_observations_total{outcome,class}`,
`noname_machine_shadow_duration_seconds{outcome}`.

Guarantees, as design rather than hope: never awaited (a slow shadow cannot delay or fail a live transition), never throws into
the caller, never writes the machine instance, advances the document with an **empty port set** (no send/export/notify/
projection can fire), and its runs are **stamped** (`__shadow`) so the due-run sweep, the claim and the lease reclaim never
re-drive one, and `workflows-shadow-retention` purges them on their own schedule (`SHADOW_RUN_RETENTION_DAYS`, default 7; the
scheduled task runs `service.purgeShadowRuns`).

**Cost while it runs, and the honest volume:** ≈13.8–14.8 rows+events per transition, i.e. one run row plus its timeline per
commerce transition. At 1 000 transitions/hour that is ≈14 000 rows/hour, all stamped and all purged after 7 days — the
**owner of that volume is the shadow flag's operator** (the coordinator while a window is measured; the scheduled purge is the
control). **Rollback:** unset the flag and restart; no instance row was touched.

### 3.3 Measure

```bash
pnpm --dir packages/server measure:machine-shadow                       # 20 reps → 460 transitions, exit 0
SHADOW_REPETITIONS=50 pnpm --dir packages/server measure:machine-shadow # more evidence
SHADOW_SETTLE=end pnpm --dir packages/server measure:machine-shadow     # the detached backlog (contended), not gated
```

Exit 0 = every gate (`mismatch 0`, ratio, absolute bound, writes, occurrence, coverage, live refusals, transitions > 0).
**This is not RFC-001 §6's load harness**: no checkout load harness exists in this repository and a lane may not start a stack
(review P1-3). It is an in-process cost measurement over the real runner, the real translated documents and every declared
edge; the deployment's numbers are §5. The substitution is recorded, not disguised.

## 4. The occurrence gate

`occurrenceKey = "<instanceId>:<revision>"` is the run's identity: one run per occurrence (460/460 in the harness), one
transition commit per occurrence, and a stale-revision duplicate is refused by the CAS **before** the computer runs, so it
produces neither a commit nor a shadow run. No claim mechanism is needed while translated documents emit no effect step
(RFC-006 §6); the trigger to add one — the first document with an effect step — is unchanged, and `occurrenceKey` is already
in the port for it.

## 5. Still owed to a deployment (coordinator)

1. `plan:machine-backfill` dry run → **exit 0** (`GATES OK`), `--apply --operator <id>` → **exit 0** (`CONVERGED`), dry run again
   → every row `reuse`. (The coordinator's round-2 DB run already did this: 36 versions → 306 documents, gates OK; 306
   authored + 306 published; re-plan 306 `reuse`.)
2. `backfill-read.integration.test.ts` (**5 passed**) and the new `backfill-apply.integration.test.ts` (**1 passed**), both
   DB-gated.
3. A **Postgres-backed measurement**: the same `measureMachineShadow` with `store: createWorkflowPostgresStore(db)` and its own
   `seedInstance`; compare against `deploymentCeilingMs(measuredWriteCostMs)`.
4. A live flag smoke (`MACHINE_TRANSITION_SHADOW=1`, one cart through `checkout`,
   `noname_machine_shadow_observations_total{outcome="agreement"}` = 1) and then a bounded **zero-mismatch window**.

## 6. L31 brief

### 6.1 Cut over the computer

```ts
const workflowsStore = createWorkflowPostgresStore(db);
const resolver = createMachineDocumentResolver({
  sources: createMachineDefinitionVersionReader(db),     // survives the deletion (step 6.7)
  workflowDefinitions: workflowsStore,
  guards: COMMERCE_GUARD_TRANSLATIONS,
});
const machines = createMachineDomain({
  storage: createPostgresMachineStorage(db),
  commerce: commerceStatic,
  computer: createDocumentTransitionComputer({ store: workflowsStore, resolver }), // was: omitted → XState
  hooks: { onTransitionComplete: createTransitionHook({ … }) },                    // unchanged
});
```

The orchestrator, relay, routes, storage and projection tests stay the gate for the half that survives. **Remove the shadow in
the same commit** (its flag, `machine-shadow.ts`'s wiring and the comparison module become dead), and note that this makes the
cutover **irreversible** — §6.4.

### 6.2 Pinned starts

`createDocumentTransitionComputer` already pins per transition by `(machine name, definition.version, event)` through the
map, and the map resolves **published versions only**. Where composition starts a run itself:

```ts
const entry = indexMachineVersionMap((await buildMachineVersionMap(orgId, { sources, workflowDefinitions })).entries)
  .forMachineVersion(instance.machineName, instance.definitionVersion)
  .find((candidate) => candidate.event === event);
if (!entry?.definitionId) refuse(/* never fall back to a name lookup — that is the bug the pinned start prevents */);
await workflows.service.startEngineRun(orgId, { definitionId: entry.definitionId, input, driver: "inline" });
```

### 6.3 The deletion, repaired (RFC-006 §7 step 6)

**Step 0 (done in L30, round 2):** the port, the occurrence key and the guard registry are no longer inside the files step 1
deletes — `transition-port.ts` (the port + `transitionOccurrenceKey` + `RejectionCause`), `guard-registry.ts` (registration,
idempotence, the registry), and `machine-config.ts` (the normaliser the orchestrator uses) all survive. Without that
extraction the deletion list deleted its own survivors' dependencies (review P1-8).

Then, one commit each:

1. the **XState implementation** (`transition-computer.ts`'s actor and `xstateTransitionComputer`), the `xstate` dependency on
   this path, and the **registration of the default computer** — *not* the port, *not* the registry, *not* the normaliser;
2. the **machine HTTP routes + projection-hook composition** (after the orchestrator has moved to its new owner);
3. the **agent-tool normalizer** that speaks the machine definition shape;
4. the **`machine.definition.*` events** and their subscribers;
5. `domains/machines/adapters/postgres.ts` **except** `createMachineDefinitionVersionReader` and
   `createMachineInstancePinnedCounter`, and except the instance/transition write paths the orchestrator owns;
6. the **instance/transition/definition schema** — **only per the end-state decision** ([DECISION](DECISION-MACHINE-DOMAIN-END-STATE.md)):
   the tables **survive** the computer's deletion; they move when a new deliverable (A5c) makes the instance store the system
   of record elsewhere;
7. **last, and only when the map stops reading them:** `machine_definition_versions` + its reader + the pinned-instance
   counter.

`pnpm check:contracts` after each step (publisher-class pins).

### 6.4 Rollback — the honest version

**Status: executed. L31 cut over and deleted the shadow in one commit (2026-12-08).** The rows below are the plan as written
before the cutover; the third and fourth line are the only ones still reachable, and they are the same window.

| Failing thing | Rollback | Correct while |
|---|---|---|
| the shadow misbehaves | ~~unset `MACHINE_TRANSITION_SHADOW`, restart~~ — the flag is deleted | never (was: always) |
| a published version is wrong | retire it through the definition service (RFC-005) and fix the plan | always — and now a retire also answers the machine-instance blast radius (L31 round 2) |
| the cutover (§6.1) | revert the commit — the same instance rows are written through the same CAS | **only until the first post-cutover transition** |
| the deletion (§6.3) | revert that commit | the same window as the cutover revert |

**The cutover is irreversible in practice, and saying so is the point** (review P1-10). RFC-006 §7 step 4 gated revert on "the
shadow's mismatch count is zero" — but §6.1 removes the shadow in the same commit, so after the cutover there is no shadow
whose count could be read. What is true: **the last zero-mismatch window measured before the cutover is the only evidence** —
and since the cutover the equivalent evidence is the **Postgres-backed estate measurement** (RFC-006 §13.4.1: 0 mismatches over
18/18 edges on the real estate), which measures the documents against the definitions rather than against a deleted computer.
After the cutover the documents *are* the computation — a revert restores a computer that agrees with the state it wrote only
if nothing diverged in between. A **reverse shadow** (XState computed beside the document after the cutover, kept for one
deploy) was considered and rejected for L31: it means keeping the XState dependency the deletion exists to remove. Recorded as
the decision; a future migration can budget for it.

**`plan:machine-backfill --rollback` is not this table.** The CLI flag is a no-op by design: publishing is monotonic and an
estate is cancelled by retiring versions through the definition service, not by a script. RFC-006 §13.8.6 states the same.

## 7. Decisions (round 2 additions; round 1's are unchanged)

| # | Decision | Alternative rejected (why) |
|---|---|---|
| D-R2-1 | **The latency gate is the shadow/live p95 ratio** (120×), with an absolute 70 ms sanity bound and a stated reference class | an absolute ceiling alone: it measures the reviewer's host, not the code (31.3 ms failed on a clean machine); no absolute bound: a pathological host passes on a ratio |
| D-R2-2 | **The deployment ceiling is a function of the deployment's measured write cost** (`2 × 14.8 × cost`), stated once in code | a fixed millisecond budget in-process (no network writes exist there); keeping the 25 ms figure derived from the *estimated* 8 writes while measuring 14.8 (self-contradictory) |
| D-R2-3 | **Coverage is enforced** (`exercised === enumerated`) and the money path asserts its terminal state | sampling 5 of 18 edges (round 1) — the review's finding; a "representative sequence" is not coverage |
| D-R2-4 | **A pin resolves published versions only**, in the map **and** in the computer | trusting the map alone: one status filter is one edit away from being skipped; executing a draft "proves" documents production cannot start |
| D-R2-5 | **Guard registration is idempotent (skip claimed names) and additive (merge over the contribution's)** | re-registering (boot re-entry throws — the P0 fix broke a second `createMachineDomain`); replacing (one addition silently unregisters commerce's guards — the P0 class again) |
| D-R2-6 | **`known_difference` is gated on the rejection's `cause`**, which both computers derive from the declaration | classifying by shape: a guard divergence on a self-edge has the same shape as the recorded quirk and would be excused |
| D-R2-7 | **The port, occurrence key and guard registry are extracted before the deletion** (`transition-port.ts`, `guard-registry.ts`) | the round-1 deletion list: step 1 deleted `transition-computer.ts`, which held the orchestrator's own type and the registry the RFC says survives |
| D-R2-8 | **Instance tables survive the computer's deletion**; moving them is A5c ([decision](DECISION-MACHINE-DOMAIN-END-STATE.md)) | deleting the schema in step 6: live rows with no owner and no migration; "L30 decides, L31 does" (round 1's ambiguity) |
| D-R2-9 | **The cutover is stated irreversible**, the last zero-mismatch window is its evidence | a revert rule keyed on a shadow the cutover removes (unfalsifiable); a reverse shadow (keeps the dependency the deletion exists to remove) |
| D-R2-10 | **Shadow runs are stamped and excluded from recovery**; purge on their own retention | unstamped shadow runs: the sweep would re-advance a comparison through production ports where a `send` could fire |

## 8. Defects found and fixed at root cause (unchanged from round 1)

1. **The commerce guard was never registered in production** (P0): `52abc684` dropped `guards:` from bootstrap's
   `createMachineDomain` call; the computer reads an absent guard as `false`, so every `PAYMENT_SUCCEEDED` was refused and the
   cart could not be paid for — silently. The shadow found it; the domain now registers the contribution's guards
   (`guard-registration.test.ts` fails on `7852cef8`), and round 2 made that registration idempotent and additive.
2. **Every transform step re-compiled its JSONata expression**: a bounded cache (`expressions.ts`), measured p50 7.03 → 5.85 ms
   and p95 13.28 → 12.19 ms per shadowed transition, `expressions.test.ts` locking it.

## 9. What this lane did not do

- **No cutover, no deletion** of anything; `createMachineDomain` still defaults to `xstateTransitionComputer`.
- **No deployment measurement** (§5); the in-process numbers are the executable budget until it exists.
- **No CLI/ops surface for cancellation** (owner's scope cut): retiring the published estate is the normal definition
  service's `retire`, an operator action, not a `--retire` flag.
- **No persisted machine→workflow mapping**: still derived (`machine-version-map.ts`), as RFC-006 §8 records.
- **`biome` does not check `packages/**/*.mts`** (only `scripts/**/*.mts`): enabling it surfaces 54 pre-existing errors in
  other lanes' scripts, which is a repo-wide change and not this lane's (recorded as an out-of-scope defect).
