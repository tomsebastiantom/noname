# A5b part 2b — publish, shadow, measure (L30): operating procedure, numbers, L31 brief

**Status:** **built** on `lane/L30` (base `7852cef8`). **No cutover, no deletion.** Commerce still runs on
`domains/machines`; the translated documents are **published and shadowed**, and the cutover is L31, gated on the numbers
below plus the deployment measurement this lane cannot take (no server, no browser — a lane may not start a stack).
**Date:** 2026-12-08
**RFC:** [RFC-WORKFLOW-006 §7 steps 3–4](RFC-WORKFLOW-006-MIGRATION.md) (publish → shadow → measure) · §6 (the occurrence
guarantee) · §8 triggers; [RFC-WORKFLOW-001 §6](../2026-11-25/RFC-WORKFLOW-001-EXECUTION-MODEL.md) (the load harness).

---

## 1. What this lane delivered

| RFC-006 §7 step | Mechanism (file) | Gate (test) |
|---|---|---|
| **3. Publish the documents** | `--apply --operator <id>` on the existing backfill CLI (`domains/workflows/backfill-apply.ts`, `backfill-cli.ts`, `scripts/plan-machine-backfill.mts`): publishes every planned document through **RFC-005's lifecycle** (author → publish) under a **named human operator**, refuses on any gate failure (`refused`, `collisions`, `parity`, `estateComplete`), and **re-plans** afterwards requiring `reuse` everywhere at the same version | `backfill-apply.test.ts` (10 cases: refusal before write per gate, non-human actor refused, the crash window published not re-authored, convergence, the text) · `backfill-cli.test.ts` (14, incl. the `--apply` exit contract) |
| **4a. Shadow** | every `MachineEngine.transition` also computes through the **document computer** (`domains/workflows/document-computer.ts`) pinned by the **map** (`machine-version-map.ts`: `(machine, version, event) → definitionId`), and compares with the XState answer (`domains/machines/transition-shadow.ts`): verdict, mismatch class, latency, run/write counts. Off unless `MACHINE_TRANSITION_SHADOW=1` (composition wires it: `bootstrap.ts`) | `machine-shadow.test.ts` (14: agreement on the money path, mismatch/failure isolation, no effects, occurrence gate, the budget judge) · `transition-shadow.test.ts` (7: cap, timeout, flush, recorder) · `document-computer.test.ts` (10: execution, pin, rejection marker, no ports) |
| **4b. Measure** | `domains/workflows/shadow-measure.ts` + `pnpm --dir packages/server measure:machine-shadow`: a representative commerce sequence through the **real** engine with the shadow on, reporting **p95 latency, write amplification and mismatch count** against a stated budget | `machine-shadow.test.ts` → "reports p95 latency, write amplification and zero mismatches" (numbers present, gates pass) + "judges each gate independently" |
| **4c. Occurrence** | the shadow's run carries `occurrenceKey = "<instanceId>:<revision>"` in its input; one run per occurrence, and the CAS refuses a stale retry **before** the computer runs | `machine-shadow.test.ts` → "one shadow run and one transition commit per occurrence, and a stale retry produces neither" |

Two defects the work surfaced, fixed at root cause in this lane:

1. **The commerce guard was never registered in production** (P0, money path). Mechanism: `createMachineDomain` took an
   optional `guards` object and `bootstrap.ts` passed `commerceStatic.guards` — until `52abc684` rewrote that call and
   dropped the line. From then on nothing called `registerGuard`, the XState computer read every guard as `false` (fails
   closed), and every `PAYMENT_SUCCEEDED` transition was refused as "not allowed"; nothing failed because a refusal is a
   legal answer. The shadow found it by disagreeing with the document exactly on the guarded transition. Fix: the domain
   registers the guards of the contribution it is **already handed**. `domains/machines/guard-registration.test.ts` fails
   on the parent.
2. **Every transform step re-compiled its JSONata expression** (`jsonata(expr)` per step). The measurement put a shadowed
   cart transition at p95 13.3 ms single-flight, ~a fifth of it re-parsing; a bounded compiled-expression cache
   (`expressions.ts`) brought the same probe to p95 12.2 ms (p50 7.03 → 5.85). Modest but measured; `evaluate`, not
   `compile`, dominates — recorded so the next optimisation attempts the right thing. `expressions.test.ts` locks the cache
   (same object, no state between evaluations, bounded at 500).

---

## 2. Measured numbers (evidence)

Command (no database needed — in-memory ports, the real engine and the real translated documents):

```
pnpm --dir packages/server measure:machine-shadow                 # 20 repetitions = 100 transitions
SHADOW_REPETITIONS=50 pnpm --dir packages/server measure:machine-shadow
SHADOW_SETTLE=end pnpm --dir packages/server measure:machine-shadow # the detached-backlog figure, not gated
```

| Run | transitions | shadow p50 | shadow p95 | shadow max | live p50 | live p95 | writes/transition | mismatch | exit |
|---|---|---|---|---|---|---|---|---|---|
| single-flight, 20 reps | 100 | **5.472 ms** | **11.73 ms** | 19.94 ms | 0.250 ms | 0.524 ms | **14.8** | **0** | 0 |
| single-flight, 50 reps | 250 | **6.78 ms** | **15.224 ms** | 24.96 ms | 0.256 ms | 0.593 ms | **14.8** | **0** | 0 |
| contended (`SHADOW_SETTLE=end`), 20 reps | 100 | 36.789 ms | 198.151 ms | 224.96 ms | 0.353 ms | 0.708 ms | 14.8 | 0 | 1 |

Write amplification, decomposed (100 transitions, 1 480 writes): **100 `createRun` + 100 `claimRun` + 460 `saveRun` +
820 `appendEvent`** = 14.8 rows+events per transition. The agreement line also reported
`agreement 100 · known difference 0 · mismatch 0 · shadow failure 0 · dropped 0`, and the occurrence gate
`shadow runs 100 · distinct occurrences 100`.

**Run-to-run variance (stated, because the number is wall clock).** Across **five independent runs** on this machine —
including one immediately after the full scoped test suite — the gated figures ranged **p50 5.27–7.29 ms, p95 9.32–15.61
ms**; the write decomposition (14.8), the mismatch count (0) and the occurrence counts (runs = transitions = distinct
occurrences) were **identical in every run**. One run recorded a single-transition max of 26.93 ms while its p95 was 15.61
ms: the gate is p95 by design, and the 25 ms ceiling keeps ≈1.6× headroom over the slowest observed p95 rather than over an
outlier.

**How to read them.**

- The **single-flight** number is the cost a cutover would add to one request: one document run, one comparison in flight.
  The gate is on it, and it is under the 25 ms ceiling at both sample sizes. The 50-repetition run is slightly slower
  because the **in-memory** store's `appendEvent`/`claimRun` scan growing arrays — the real store is indexed SQL, so this
  figure is pessimistic in the harness's favour of the deployment, not the reverse. **The deployment's p95 is still owed**
  (§5).
- The **contended** number is what a *detached* shadow costs when a backlog of up to its in-flight cap shares one event loop:
  ~200 ms p95 wall clock. That is why the shadow must never be awaited on the request path, and why the cutover's own
  capacity question is a deployment measurement rather than an in-process one.
- **Write amplification is 14.8, not the 6–10 RFC-006 §4 D6 estimated.** The measured shape is one run row + one claim +
  ~4.6 run saves + ~8.2 timeline events for a translated cart transition (2–4 steps). It is recorded as the budget's basis
  (ceiling 16) so a regression — an extra event per step, a second save — fails the gate.
- **The live XState computer costs ~0.25 ms p50**, so the shadow is ~20× the computation it compares. Against a request
  that already writes the instance and the transition row, 5–15 ms and 14.8 writes is the price of the migration; whether it
  fits checkout's budget is the deployment measurement's question, as RFC-001 §6 requires.

**The budget (a value, not a sentence):** mismatch **0**, p95 ≤ **25 ms**, writes ≤ **16** per transition, **one run per
occurrence**. The p95 ceiling is derived: ~3 ms per store write × ~8 writes ≈ 24 ms, i.e. the cutover's added cost must fit
one round-trip-per-write budget.

---

## 3. Operating procedure

### 3.1 Publish the documents (once per estate, idempotent)

```bash
# 0. Read the plan first — this stays the default; it writes nothing.
DATABASE_URL=postgres://… pnpm --dir packages/server plan:machine-backfill -- <orgId> [orgId…]
#    exit 0 = every gate passed · 1 = a gate failed (refused/collisions/parity/estate) · 2 = no verdict

# 1. Apply: publish through RFC-005's lifecycle under a NAMED human operator.
DATABASE_URL=postgres://… pnpm --dir packages/server plan:machine-backfill -- <orgId> \
  --apply --operator <operator-id>
```

What the apply does, in order: plan → **refuse on any gate failure** (`refused`, `collisions`, `parityRed`,
`estateTruncated`) → `createDraft` + `publish` per planned document (or `publish` alone for a version stored but never
published — the author→publish crash window) → **re-plan** and require every document to be `reuse` at the same version.
Exit 0 means "published **and** the plan now says so"; exit 1 means a gate failed, an apply was refused, or the re-plan did
not converge (re-run: it converges); exit 2 means usage/environment (`DATABASE_URL`, no org, no operator).

**Publishing is human-only and stays that way.** The lifecycle table lists `human` for `author`/`publish`; the engine's
kind cannot reach it, and `applyBackfillPlan` refuses an agent/engine/token actor *before* it looks at the plan. There is no
bypass flag.

**Rollback of this step:** nothing to undo. A published version is immutable, unread by anything until the cutover, and can
be retired (`retire`) if it must never be started. The step is idempotent: the plan's `reuse`/`publish` decisions converge.

### 3.2 Shadow (opt-in, per deployment)

```bash
MACHINE_TRANSITION_SHADOW=1   # in the server process environment; boot logs "transition shadow ON"
```

With it on, **every** `MachineEngine.transition` also computes the transition through the published document and compares:

| Result | Meaning | Where it is visible |
|---|---|---|
| `agreement` | same class, same target, same merged context | `noname_machine_shadow_observations_total{outcome="agreement"}` |
| `known_difference` | the engine's self-transition quirk (RFC-006 §2.2 #10) — the engine refuses a no-op self-transition, the document takes the edge. **Explained, outside the gate** | `…{class="self_transition"}` |
| `mismatch` | `state`, `context` or `rejection` — a change the cutover would make | `…{outcome="mismatch",class=…}` |
| `shadow_failure` | `no_document` (not published — run §3.1), `error`, `timeout`, `dropped` (in-flight cap) | `…{outcome="shadow_failure",class=…}` |

Latency per comparison: `noname_machine_shadow_duration_seconds{outcome}`. **God view:** `notAgreeing` in the harness's
summary is `mismatch + shadowFailure`, so a window with drops cannot read as clean.

**What the shadow cannot do** (these are the design, not hopes): it is never awaited (a slow or broken shadow cannot delay or
fail a live transition), it never throws into the caller, it never writes the machine instance, and it executes the document
with an **empty port set**, so no `send`/`export`/`notify`/projection can fire from it
(`document-computer.test.ts` → "cannot fire an effect"). Its only writes are its own workflow run rows.

**Cost while it runs:** ~14.8 rows+events and ~5–15 ms in-process per transition, plus the run rows retained in
`workflow_runs` (see §4's note on retention). **Rollback:** unset the flag / restart. No instance row was touched.

### 3.3 Measure

```bash
# In-process (this lane's numbers, reproducible anywhere; no database, no server):
pnpm --dir packages/server measure:machine-shadow
# exit 0 = every gate passed; 1 = a gate failed; 2 = the harness could not run (plan/apply refused)
```

The harness plans + publishes the documents, pins them through the map, builds the **real** engine with the shadow, drives
`COMMERCE_SHADOW_SEQUENCE` (the money path: `checkout_reserving → checkout_started → PAYMENT_SUCCEEDED → REFUND_ORDER →
REFUND_CONFIRMED`) and prints the numbers in §2. It is the same code `machine-shadow.test.ts` exercises, so a change to the
shadow, the computer or the engine cannot leave the measurement behind.

---

## 4. The occurrence gate, restated for the shadow

RFC-006 §6 requires **exactly one run and one transition commit per occurrence** once the cutover runs on documents, and it
records that **no claim mechanism is needed** while translated documents emit no effect step (`switch`/`transform`/`end`
only; actions refused) because the real effects run **post-CAS**. This lane exhibits the guarantee it can:

- the shadow's run input carries `occurrenceKey = "<instanceId>:<revision>"`, so "which occurrence is this run" is answered
  from the run itself;
- **one run per occurrence**: `machine-shadow.test.ts` drives N transitions and asserts N shadow runs and N distinct
  occurrence keys; the harness reports the same over 100/250 transitions;
- **one commit per occurrence**: the machine store's transition rows equal the transitions, and a duplicate delivery with a
  stale `expectedRevision` is refused by the CAS **before the computer runs** — so it produces neither a commit nor a shadow
  run.

**The trigger to revisit is unchanged:** the first translated document that emits an effect step (`send`/`export`/child
workflow). Then the occurrence must be claimed **before** the effect runs — a unique `(org_id, occurrence_key)` on
`workflow_runs` + `createRun` failing on conflict + every effect keyed on the occurrence. `occurrenceKey` stays in the port
as the identity it will need.

---

## 5. The numbers the deployment still owes (coordinator)

This lane can produce in-process numbers; it may not start a server or a database. What is owed, and the exact commands:

1. **The publication itself** (needs the database):
   ```bash
   DATABASE_URL=postgres://noname:noname_dev@127.0.0.1:5432/app \
     pnpm --dir packages/server plan:machine-backfill -- <seededOrgId>
   # expect exit 0: "GATES OK: refused none, collisions none, parity green, estate complete"
   DATABASE_URL=… pnpm --dir packages/server plan:machine-backfill -- <seededOrgId> \
     --apply --operator <a real operator id>
   # expect exit 0: "CONVERGED: all N documents re-plan as `reuse` at the same versions" and "APPLIED: N authored · N published"
   DATABASE_URL=… pnpm --dir packages/server plan:machine-backfill -- <seededOrgId>
   # re-run the dry run: every row `reuse`, exit 0. This is RFC §7 step 3's gate, from the operator's own command.
   ```
2. **The DB-gated backfill read** (L29's skipped cases): `DATABASE_URL=… pnpm vitest run
   packages/server/src/domains/workflows/backfill-read.integration.test.ts` → 5 passed.
3. **A Postgres-backed measurement** (the deployment's p95/write numbers, not in-process ones). The harness takes its store
   as a dependency, so this is a one-file script variant — the same `measureMachineShadow` call with
   `store: createWorkflowPostgresStore(db)` and a real `createEngine`. `docs/progress/L30.md` records the shape; the
   in-process numbers are the executable budget until it exists, and the *decision* the number must inform is RFC-001 §6's
   exception ("if inline mode cannot hold checkout latency, commerce keeps its in-process path").
4. **A one-transition smoke of the flag on the running stack**: start the server with
   `MACHINE_TRANSITION_SHADOW=1`, take one cart through `checkout`, and read
   `noname_machine_shadow_observations_total` (expect `agreement 1` and `noname_machine_shadow_duration_seconds` ≈ the
   in-process figure plus store latency). The boot log says `transition shadow ON`.

---

## 6. L31 brief — the cutover, then the deletion

**Preconditions:** §5.1–5.3 green (published + converged, DB-gated read, Postgres measurement inside the budget), and a
**zero-mismatch shadow window** on live traffic.

### 6.1 Cut over the computer

One line in composition, exactly the seam L29 built and this lane's shadow already runs:

```ts
// bootstrap.ts
const workflowsStore = createWorkflowPostgresStore(db);
const resolver = createMachineDocumentResolver({
  sources: createMachineDefinitionVersionReader(db),   // survives the deletion (RFC-006 §7 step 6.7)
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

The orchestrator, relay, routes and storage are untouched: log the rejection, CAS the commit, publish + relay marker,
post-commit projection, `replayPersistedTransition` all stay (`engine.ts`), and their tests are the gate for the half that
survives. **Remove the shadow in the same commit** — with the document computer live, a shadow would compute the same thing
twice.

### 6.2 Pinned starts from the map

`createDocumentTransitionComputer` already pins per transition by `(machine name, definition.version, event)` through
`createMachineDocumentResolver` — an instance created on v1 executes v1's documents after v2 is published (proved in
`document-computer.test.ts` → "pins the definition version"). Where composition starts a run **itself** (rather than through
a transition), pin it explicitly:

```ts
const map = indexMachineVersionMap((await buildMachineVersionMap(orgId, { sources, workflowDefinitions })).entries);
const entry = map.forMachineVersion(instance.machineName, instance.definitionVersion).find((e) => e.event === event);
if (!entry?.definitionId) throw /* never fall back to a name lookup — that is the bug the pinned start exists to prevent */;
await workflows.service.startEngineRun(orgId, { definitionId: entry.definitionId, input, driver: "inline" });
```

`startEngineRun` records the platform as the run's actor (RFC-005 §D9) and cannot author/publish/retire.

### 6.3 Delete, in this order (RFC-006 §7 step 6, one commit each)

1. the **transition computer** (`transition-computer.ts`, `machine-config.ts`, the `xstate` dependency on this path);
2. the **machine HTTP routes + projection-hook composition** (after the orchestrator has moved to its new owner);
3. the **agent-tool normalizer** speaking the machine definition shape;
4. the **`machine.definition.*` events** and subscribers;
5. `domains/machines/adapters/postgres.ts` **except** `createMachineDefinitionVersionReader` and
   `createMachineInstancePinnedCounter`, and except the write paths the orchestrator owns;
6. the **`machine_instances` / `machine_transitions` / `machine_definitions` schema** and the orchestrator's storage, once
   the instance store is the system of record elsewhere (L31's decision — these are live rows, not just code);
7. **last**, and only when the map stops reading them: `machine_definition_versions` + its reader + the pinned-instance
   counter — they are the mapping of record until the map becomes a stored row (RFC-006 §8 trigger).

`pnpm check:contracts` after each step (publisher-class pins). **What this lane deliberately leaves alive:** the guard
registry and `registerGuard` (step 2's subject is the computer, not the guards), `machine-migrations`' composition binding,
and the version reader.

### 6.4 Rollback

| Failing thing | Rollback | Correct while |
|---|---|---|
| the shadow misbehaves | unset `MACHINE_TRANSITION_SHADOW`, restart | always — it never wrote the instance |
| the apply published a wrong version | retire it (RFC-005) and fix the plan; published versions are immutable and unread until §6.1 | always |
| the cutover (§6.1) | revert the commit — the same instance rows are written through the same CAS | **only while the shadow's mismatch count is zero** (RFC-006 §7: a revert after a cutover that changed outcomes restores a path whose state was written by a computer that disagreed with it, and no revert repairs that) |
| the deletion (§6.3) | revert that commit (the engine comes back with its orchestrator; published documents stay published and unread) | the same condition as the cutover revert |

---

## 7. Decisions recorded in this lane

| # | Decision | Options and why the others lost |
|---|---|---|
| D-L30-1 | **Publish through the service, under a named human operator; `--apply` never implies an actor** | *A system/service actor* would be a governance bypass RFC-005 exists to close. *A default operator id* would attribute a human act to nobody. The CLI refuses `--apply` without `--operator` before opening a connection |
| D-L30-2 | **Refuse the apply on any gate failure, before writing** | *Publish what passes and report the rest* leaves a half-migrated estate with a log line; the gates exist because that is the failure mode (L29's `estateComplete`) |
| D-L30-3 | **Re-plan after the apply and require `reuse` everywhere** | *Trust the writes* cannot distinguish "published" from "published something else"; the re-plan is the only read that answers it, and it is RFC §7 step 3's stated gate |
| D-L30-4 | **Shadow = detached, non-awaited, isolated, counted, with an in-flight cap** | *Await inline* puts the migration's cost inside the request and lets a slow shadow own the request's latency. *Fire-and-forget unbounded* turns a shadow into an outage. The cap + `dropped` keeps both honest (contended p95 198 ms measured — the reason the cutover is a separate, measured decision) |
| D-L30-5 | **The rejection class is read from the document's step identity (`TRANSLATED_REJECTED_STEP` + the `failed` event's `stepId`), never from the English sentence** | RFC-006 §6's forward risk named this; prose matching would break on the first wording change. The sentence is carried to the caller only as the engine's `ValidationError` text, with the runner's `<kind>: ` label stripped |
| D-L30-6 | **The engine's no-op self-transition is a `known_difference`, not a mismatch** | Counted as a mismatch it makes "mismatch 0" unreachable for real traffic (`addToCart` with no params); ignored it hides an RFC-006 §2.2 #10 difference. It is a third verdict: visible, outside the gate |
| D-L30-7 | **The gated latency is single-flight; the contended figure is reported beside it** | Gating the detached backlog measures the harness's own parallelism. Gating nothing loses the reason the shadow must stay off the request path. Both numbers are printed, mode-labelled |
| D-L30-8 | **The write budget is the measured 14.8 + headroom (16), not RFC-006's 6–10** | The RFC's figure was an estimate; a budget below the real shape fails on day one and teaches operators to ignore it. Recording the estimate's correction is the value |
| D-L30-9 | **A bounded compiled-expression cache in `expressions.ts`** | Measured: p50 7.03 → 5.85 ms, p95 13.28 → 12.19 ms single-flight. Small, safe (evaluations build their own frames; nothing calls `.assign()`), bounded at 500 expressions |
| D-L30-10 | **The domain registers the guards of the contribution it is handed** (the P0's fix) | *Re-add `guards:` to `bootstrap.ts`* fixes one call site and leaves the same footgun for the next refactor. The domain already receives the vertical's contribution; reading its guards makes the wiring a single value |

---

## 8. What this lane did not do

- **No cutover.** `createMachineDomain` still defaults to `xstateTransitionComputer`; commerce is on `domains/machines`.
- **No deletion** of anything, and no schema change.
- **No deployment measurement** (no server, no database — §5).
- **No bootstrap reroute of the transition path.** The one bootstrap change is the **flag** (declared): the shadow has to be
  switchable from composition, and the domain may not read the environment.
- **No persisted machine→workflow mapping**: still derived (`machine-version-map.ts`), as RFC-006 §8 records until the
  cutover needs it without the machines tables.
