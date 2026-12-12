# RFC-WORKFLOW-008 — Vocabulary: state machines and workflow documents; publish compiles

**Date:** 2026-12-11 (America/New_York)
**Status:** **Proposal — vocabulary decided, nothing implemented.** The names in §1 are the decision; the publish change
in §4 is the work. No code, schema or behaviour change accompanies this document.
**Area:** `packages/server/src/domains/{workflows,runtime}`, `packages/seeding`, `scripts/`, `CONTEXT.md`
**Supersedes:** the 2026-12-08 naming ADR **for these tables only** (`machine*` → `aggregate*`). The rest of that ADR
stands: one generic runtime, one store, no per-domain tables or branches.

---

## 1. Vocabulary (decided)

The engine executes **workflow documents**. A kind of stateful thing — a cart, an order — is described by a
**state machine**. The two are different artifacts and the words must not overlap.

| Concept | Name | Table | Where the word comes from |
|---|---|---|---|
| The kind, and its current definition (`cart`) | **state machine** | `state_machines` | AWS Step Functions, XState, SCXML |
| Its versions | **state machine version** | `state_machine_versions` | AWS state-machine versions/aliases; Camunda process-definition versions |
| One live cart | **state machine instance** | `state_machine_instances` | Camunda "process instance" (durable, unlike AWS "execution") |
| One move | **transition** | `state_machine_transitions` | Camunda's history tables |
| What the engine executes | **workflow document** | `workflow_documents` | Temporal "workflow definition", n8n "workflow" |
| One execution of a document | **workflow run** | `workflow_runs` | n8n "execution", Temporal "workflow execution" |

**Why not "aggregate".** "Aggregate" is an event-sourcing word, and there it names the *entity*, never the state chart —
so using it for the definition table was non-standard twice over. It also promised a rich DDD root (invariants enforced
through one object) that this model does not have: the guarantees are the instance row's CAS revision, the guard inside
the document, and the transition log. **Why not "machine" alone:** it is the mechanism, not the content; every reader
has to ask "what machine?". **Why not "process"/"flow":** both collide with the workflow side of the same domain.

**compile** — the one verb for the step this RFC is about: it turns a state machine version into that version's workflow
documents, one per event. Same idea as a compiler: a declaration in, executable units out. It runs inside publish; there
is no command, script or CLI for it. (Not "translate": that word also names the unrelated guard translation, where a
guard name becomes an expression.)

Read out loud, the vocabulary is unambiguous: *"the cart **state machine** has 9 states and 13 events; each event
executes a **workflow document**; the engine records a **transition** on the **state machine instance**, and a
**workflow run** for the document execution."*

### Physical rename

| Now | New |
|---|---|
| `aggregate_types` | `state_machines` |
| `aggregate_type_versions` | `state_machine_versions` |
| `aggregate_instances` | `state_machine_instances` |
| `aggregate_transitions` | `state_machine_transitions` |
| `workflow_definitions` | `workflow_documents` |
| `workflow_runs` | unchanged |

**No migration history and no compatibility.** This repository is pre-production and the database is disposable, so the
journal is **squashed into a fresh baseline** that creates the new names directly: delete the 63 dated migration files and
their snapshots, regenerate one baseline from the schema, then drop and recreate every dev database and reseed. Renaming
inside `schema.ts` alone would leave the journal recreating the old names — that is the drift that made this week's dev
database unreconstructible, and it must not be repeated. There are **no aliases, no shims, no dual names, no support for
anything built before the model**: any database created earlier is invalid by definition and is recreated. That is
accepted once, because nothing deployed depends on it. The schema's evolution stays in the dated documents, not in the
journal.

Code identifiers follow: `aggregateTypes` → `stateMachines`, `AggregateTypeDefinition` → `StateMachineDefinition`,
`domains/runtime` keeps its name (it is the runtime of the machine), and the glossary entries are added to
[`CONTEXT.md`](../../CONTEXT.md).

---

## 2. The defect

A **state machine version** is data. The engine cannot run it: each event executes a **workflow document**, and only a
**published** document (`draft → published → retired`, RFC-WORKFLOW-005) may run.

1. `POST /api/runtime/definitions` (`domains/runtime/http/routes/definitions.ts:31`) writes a `state_machine_versions` row
   and returns `201`. There is no publish, no `status`, no author, and **no compilation call**. The XState engine that
   used to compute these transitions is gone (`xstate`: 0 references in `packages/server/src` and the manifests); what
   survives is this data plus the compiler.
2. The runtime refuses to start an instance whose events have no published documents
   (`domains/runtime/start-pin.ts:38`), so the failure surfaces on the first cart interaction instead of at the write.
3. The only thing that generates and publishes the documents is the operator CLI
   (`scripts/compile-aggregates.mts` → `domains/workflows/compilation-{plan,apply,run}.ts`).

Observed on a from-scratch database (2026-12-12): migrate → seed → storefront, admin and login all work, and
**`Add to Cart` answers 400** — `no published compiled document set serves any version of aggregate "cart"`. Running
the CLI (`GATES OK` → `17 authored · 17 published` → `CONVERGED, 17 reuse`) fixed it.

The same reset surfaced two unrelated seeder defects, fixed separately and not part of this RFC: `upsertPublished`
handed a pending Promise to `api()` (async body builders), and the seed CLI never closed its pool, so
`seed:demo:full` hung after its last step and never reached the chained evidence script.

---

## 3. Why two artifacts

They answer different invariants, and neither can answer the other's:

- **The state machine is the only artifact checkable as a whole** — every event has a target, no two constructs slug to
  one document name, no `final: true` state keeps outgoing edges, a startable version exists. The parity harness and the
  plan's gates are all whole-machine checks.
- **A document is the only artifact the engine can execute, version, publish and attribute.** A machine cannot run; a
  per-document `status`/`created_by` is what makes "what is live, and who published it" answerable.

**Rejected — documents only (delete the machine):** coherent (n8n/Logic Apps have no machine) and it would delete the
compiler, the parity harness and the CLI. The cost is the completeness guarantee: 13 hand-written documents per
machine, and a missing one is discovered when a customer triggers that event. Needs its own RFC; not decided here.

**Rejected — compile lazily on first instance start:** publishes documents with no attributable author, races across
replicas on the money path, and hides whether the published document set is complete. The current refusal is the honest behaviour.

---

## 4. Decision: publish compiles

**A state machine version is "published" only when its documents are published, and the server does that inside the
publish operation.**

| # | Decision |
|---|---|
| **D1** | Add a real publish step for a machine version: `status` + `created_by` + `published_at` on `state_machine_versions`, or an explicit `POST …/definitions/:name/publish` whose own row records actor and time. **Recommended: the explicit action** — smaller schema change, and "which version is live" becomes a row rather than a convention. |
| **D2** | Inside publish, compile **that version only** and publish the resulting **workflow documents** through the RFC-005 lifecycle (author → publish), attributed to the caller. No new write path, no bypass. |
| **D3** | If compilation refuses (uncompilable guard, name collision, parity failure) the **publish fails** and names the refused construct. A machine whose events cannot all run is not published; no half-live state. |
| **D4** | The publish response reports counts and refusals (`{ published: n, reused: n, refused: [...] }`), so the UI can say what happened. This extends the runtime wire contract and the client that renders it. |
| **D5** | **There is no CLI and no recovery path.** Nothing predates this model: the database is rebuilt from a fresh baseline and reseeded, so there is no published set to catch up and no command to run. Compilation is internal server code called by publish, never a shell command. |
| **D6** | The seeder publishes machines through the new publish action, so its machines compile as part of the same call. **No seed-side compilation step is shipped at all** — this RFC is executed as one change, so the temporary `seed:demo:*` chain in the working tree is removed, not kept. The seeder stays API-only (SEED-01). |

### Naming

The capability is **compilation**: a state machine version becomes workflow documents. The word "backfill" goes away with
the CLI — it named an operation for data that predates a feature, and here nothing predates anything: the model is
introduced with the feature that uses it. Modules are `compile-plan.ts`, `compile-apply.ts` and the slim
`compile-run.ts` the publish path calls; `planCompilation` / `applyCompilation` / `runCompilation`. The
argument-parsing, usage text and exit-code contract exist only to serve a CLI and are deleted with it. The refusal text in
`start-pin.ts` names the publish action, not a command. Dated documents (`docs/2026-*`, `docs/progress/*`) keep the old
words — they record what the code was.

---

## 5. Work required

1. **Vocabulary sweep** (§1): schema objects and table names, ~67 identifiers, contracts, live docs. Squash the journal
   to one baseline; drop and recreate the dev database; reseed.
2. **D1** — lifecycle columns or an explicit publish route; `domains/runtime/schema.ts`, `adapters/postgres.ts`
   (`define` today upserts a version row), and the drizzle journal.
3. **Version-scoped compilation** — today's entry point takes org ids and plans every version. Publish needs
   "compile this `(org, state machine, version)`"; the plan gains a version filter, and the whole-tenant form is kept
   only because the seeder uses it while it still has its own step.
4. **Composition** — `domains/runtime/composition` gains the workflow service
   (`createWorkflowService({ store, ports: {} })`) and the compiler; the route passes the authenticated actor.
5. **Permission** — publishing documents is `RUNTIME_DEFINE` today; decide whether machine publish is the same or
   narrower.
6. **Contract + client** — extend `runtimeRouteTable`, parse on the client, and surface the outcome. There is **no UI
   that publishes a machine today**; the seeder is the only caller of `POST /definitions`.
7. **Tests that must exist:**
   - publish compiles and publishes exactly the new version's events; a re-publish writes nothing (`reuse`);
   - publish refuses, and writes nothing, when compilation refuses;
   - the documents created by publish carry the caller as `created_by`;
   - publish in tenant A does not touch tenant B;
   - after publish, `POST /instances` for the new version succeeds where it refused before;
   - no CLI survives: `scripts/` contains no compilation entry point and `package.json` no compilation script.
8. **Delete the CLI** — `compilation-cli.ts` (arg parsing, usage, exit codes, 14 tests) and its script and npm entry are
   removed; `compile-run.ts` keeps only what the publish path needs. The seed-side compilation step is never shipped:
   the seeder publishes through the new action, and a fresh database is proven usable with migrate + seed + login only.
9. **Recovery is re-publish, not a command.** A machine whose compilation failed or lagged is fixed by publishing the
   version again: the plan re-reads the published documents, writes only what is missing (`create`/`new-version`/`publish`) and reports
   `reuse` for the rest. That is a user action through the same route, with the same attribution — which is why deleting
   the CLI loses no capability.
9. **Docs** — this RFC, the glossary in `CONTEXT.md`, the live docs that name the command
   (`apps/docs/docs/concepts/runtime-and-aggregates.md`), and the `noname-dev` skill's seed step.

---

## 6. Open questions (owner decisions)

| # | Question | Options |
|---|---|---|
| Q1 | Inline in the request, or a queued job? | **Inline** while a version adds a handful of documents (typical: 1–3); queue above a threshold with a status the UI polls. |
| Q2 | Does the state machine ever become user-facing? | Today no UI exists and only the seeder writes it. If it stays internal, D1 can be an internal service call and the user-facing action is "publish version" on whatever authors machines. |
| Q3 | How does the seeder publish? | It calls the new publish action (a real user action through the API), or the seeder grows an internal publish call. **Prefer the API call** — it proves the flow the product will use. |
| Q4 | Documents-only redesign? | Out of scope; needs its own RFC (§3). |

---

## 7. Non-goals

- Changing the step vocabulary, the runner or the RFC-005 document lifecycle.
- Resurrecting XState or any second engine (the cutover-boundary test keeps it out).
- A machine-authoring UI.
- Any change to tenant isolation, permissions or audit beyond the actor recorded on publish.

---

## 8. Evidence behind this RFC (run 2026-12-12, this machine)

| What | Result |
|---|---|
| `pnpm test` (after the two seeder fixes) | 857 files passed, **5823 passed / 68 skipped**, exit 0 |
| `pnpm -r typecheck`, `pnpm check`, `pnpm check:contracts`, `pnpm test:deploy` | all exit 0 |
| Fresh DB `db:migrate` | 63/63 migrations, 76/76 tables |
| `seed:demo:full` | platform + commerce + order evidence; exit 0 after the pool-close fix |
| `Add to Cart` before compilation | **400** — no published document set for `cart` |
| CLI dry run → apply | `GATES OK` → **17 authored · 17 published** → `CONVERGED (17 reuse)` |
| `Add to Cart` after compilation | **Open cart 1** (instance created, `addToCart` transition recorded) |
| Storefront + admin + login | all render on the fresh database |

---

## 9. State of the working tree when this was written

Uncommitted and **not** part of this RFC's proposal — it is the evidence run, plus an interrupted rename:

- `packages/seeding/src/upsert-published.ts` + test — await async body resolvers (fresh-DB seed was impossible before).
- `packages/seeding/src/cli.ts` — close the ledger pool and exit 0 on success (the chain hung forever before).
- `package.json` — `seed:demo:commerce` / `seed:demo:full` chain the compilation step (**temporary; deleted under D6**).
- the `backfill-*` → `translation-*` → `compile-*` module rename is in progress (imports are mid-flight, so the tree does
  **not** currently typecheck). The CLI half of it (`compile-cli.ts`, its script, its npm entry) is deleted, not finished.

`docs/2026-12-11/RFC-WORKFLOW-008-PUBLISH-COMPILE.md` is this document; the `README-2026-12` entry indexes it.
