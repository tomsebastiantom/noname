# Lane plan — parallel delivery without conflicting writes

**Date:** 2026-12-04 · **Planning base:** `e1dc1d11` (HEAD moved during/after writing; `.dsh/run-state.json` records the
dispatch base) · **Backlog:** [RFC-BACKLOG-VERIFIED](RFC-BACKLOG-VERIFIED.md)
**Control plane:** [AGENT-CONTROL-PLANE](AGENT-CONTROL-PLANE.md) · `.dsh/run-state.json` ·
**Contract:** [AGENT-OPERATING-CONTRACT](../AGENT-OPERATING-CONTRACT.md) ·
**Progress:** [docs/progress/](../progress/README.md) ·
**Machine-readable:** [rfc-lanes.json](rfc-lanes.json) · **Loop:** `noname-issue-loop` skill · **Stack:** `noname-dev`, `noname-test`

This is the execution plan for the 28 product workstreams that remain (34 rows including gated and operator-config
items). It exists to answer one question:
**which agent may write which file, in which wave, and in what order do the results reach `main`.**

---

## 1. The rules that decide everything

**Rule zero — one coordinator owns the environment.** The lead/integrator starts and restarts the stack, runs the
full suite, holds the one browser and runs live verification. Lanes return `GATE REQUEST`s; they never start a
server, the browser, the suite or a walk. Environment ownership, locks and the request/result format are in
[AGENT-CONTROL-PLANE](AGENT-CONTROL-PLANE.md); the live view is `.dsh/run-state.json`.

1. **One integrator.** Only the lead agent writes `main`, the register, generated docs and the shared files in §6.
   Lanes never `git push`, never merge, never edit `main`'s tip.
2. **A lane is a path set, not a project.** Two lanes in the same wave own **disjoint paths**. If work needs a path
   another lane owns, it waits for the next wave — it does not negotiate mid-flight.
3. **Hot files are handoffs, not shared.** `bootstrap.ts`, the contracts barrel, the client registry, the catalogue
   barrel and the migration journal are edited by the integrator from a lane's handoff note (§4).
4. **One writer per wave for migrations and schema.** At most one lane per wave declares a migration; it reserves a
   number range in advance. A second migration request waits a wave. This avoids `0049` existing twice and
   `_journal.json` conflicts.
5. **Review reads a commit, not a worktree.** A lane commits on a private branch; both review axes read
   `git show <sha>`. A review that lands mid-edit is discarded.
6. **Read-only gates run in parallel; writers serialise.** lint/typecheck/contracts/tests/live check can overlap.
   `--write` tools, migration generation, `git add/commit`, the register and the browser do not.
7. **One browser.** Live walks are serialised across lanes. A lane that cannot be walked says so in its handoff; it
   does not claim a walk it did not run.
8. **Nothing is merged without its own gate run.** Per-merge scoped gates, per-wave full gates, one live `6/6` per
   merged wave.

Why three lanes per wave and not more: review bandwidth is the constraint the repo measured, not compute. Two
review axes plus a domain reviewer per lane, four lanes deep, produces a review queue longer than the build.

---

## 2. Clubs → lanes → waves

Workstream IDs are from the backlog document. `≈` size is the RFC's estimate. A lane is one coherent
product-capable slice, not a micro-patch: build the slice, then verify it (contract §6a).

| Wave | Lane | Club | Workstreams | Owns (write scope) | Why it is parallel-safe | ≈ |
|---|---|---|---|---|---|---|
| **0** | **I0** | integrator | preflight | register, docs, hot files | serial by definition | 1–2 h |
| **1** | **L1** `forms-logic` | B | B1 FORM-002 | `documents/src/forms*`, `server/domains/forms/**`, `client/src/core/components/forms/**`, `FormBlock.tsx`, `core/actions/forms.ts`, contracts `forms` file, migration **0049–0052** | only client lane; only migration; no hot file | 9–13 d |
| **1** | **L2** `reports-datasets` | C | C1 + C2 | `server/domains/reports/**`, **new** `read-*.ts` ports in commerce/audiences/notifications, contracts `reports` file | server-only; touches new files in other domains, never their services | 4–7 d |
| **1** | **L3** `release-detection` | E | E1 | `server/domains/release/**`, contracts `release` file | server-only; no migration; no client | 2–3 d |
| **2** | **L4** `workflow-consumer` | A | A1 + A4 | `server/domains/workflows/**`, `server/domains/notifications/**` (notify seam only), `seeding/src/profiles/**`, contracts `workflows` file | automation is server-only; L1/L2/L3 already merged out of the forms/reports/release paths | ~1 wk |
| **2** | **L5** `forms-capture` | B | B2 FORM-003a | same forms paths as L1 (L1 has merged), `deploy` untouched, migration **0053–0056** | forms paths are free after L1; only migration | 7–10 d |
| **2** | **L6** `preview-toolbar` | D | D1 + D2 + D5 | `client/src/editor/**`, `server/domains/preview/**`, contracts `edge` file | the wave's only client lane; preview paths disjoint from forms | ~1.5 wk |
| **3** | **L7** `workflow-builder` | A | A2 | `client/src/admin/components/workflows/**` (new), `catalog/src/workflow/**` (new), `layout-defaults`, contracts `workflows` file | only client/catalogue lane this wave; registry lines are handoffs | ~2 wk |
| **3** | **L8** `agentic-drafts` | F | F1 + F2 | `server/domains/agent/**`, `client/src/admin/components/agents/**`, contracts `agent` file, migration **0057–0059** | server + its own client subdir; no catalogue barrel | 1.5–2 wk |
| **3** | **L9** `tenant-surface` | G | G1 + G2 | `server/domains/tenant/**`, `tenant-registry/**`, `client/src/admin/components/settings/**`, contracts `tenant` file | disjoint from L7/L8; bootstrap wiring is a handoff | 1 wk |
| **4** | **L11** `forms-distribution` | B | B3 | forms paths (free after L5), `catalog` form components (handoff), migration **0060–0062** | forms only, and the wave's only migration | 7–10 d |
| **4** | **L12** `release-diff-topology` | E | E2 + E4 | `server/domains/release/**`, `deploy/**`, contracts `release` file | release server + manifests; no client | ~1.5 wk |
| **4** | **L13** `workflow-sdk` | A | A3 | new `packages/workflow-sdk`, `packages/cli`, contracts workflow file | new package; no existing writer | 1–2 wk |
| **5** | **L10** `machine-retirement` | A | A5 | `server/domains/machines/**` (delete), `domains/workflows/**`, `verticals/src/commerce/**`, load harness, migration **0063–0065** | the whole wave is one risky refactor; no competing writer on commerce | ~1 wk + harness |
| **5** | **L14** `preview-review` | D | D3 + D4 | `client/src/editor/**`, `server/domains/preview/**` | preview only | ~1.5 wk |
| **5** | **L15** `progressive-eval` | E | E3 + E5 | `server/domains/release/**`, `packages/eval/**`, `deploy/**` | release/eval/deploy only | 2–3 wk |
| **6** | **L16** `forms-ai` | B | B4 | `domains/ai-generation/**`, forms paths, contracts `forms` file | AI target + forms; no client registry | 3–5 d |
| **6** | **L17** `collab-dedupe` | D | D6 | `client/src/editor/collab/**`, `server/domains/collab/**`, `packages/auth` (token helper) | deletes a duplicate; the two paths are otherwise frozen | 2–4 d |
| **6** | **L18** `signup` | G | G3 | `tenant-registry/**`, `client/src/signup/**` (new), contracts `tenant` file, migration **0066–0069** | last wave; depends on L9 | 1–2 wk |
| **9** | **L25** `workflow-governance` | A | A5a | `domains/workflows/**`, contracts `workflows` + sdk | no bootstrap/client/deploy/migration; A5b stays L10 | ~1 wk |
| **queue** | — | — | E6, E7, F3, F4, G4, A6, H1–H4 | — | start on trigger or owner action | — |

**Order rationale.**
- **B1 first** because it is the gate for three other form workstreams (B2 needs `evaluateForm` for hidden fields,
  B3 needs the step/ending shape, B4 needs the validator to retry against). One lane now saves three later.
- **C1/C2 before the agent work** because reports is the only club that is *one lane from done*: one dataset registry
  entry + two rules closes a PARTIAL RFC.
- **E1 early** because release-gate change detection is small, independent, and every later release round reads it.
- **A1 before A2** is the build sequence's own rule: the client must render flows that already run.
- **L10 last of the automation chain** — deleting `machines` is the one irreversible step; it needs A1 (consumer),
  A2 (operator) and A3 (SDK) evidence, plus a load harness. **A5 was split 2026-12-08:** A5a governance is L25
  (merged, no migration); L10 keeps A5b (translator, commerce inline driver, machines deletion) and the 0063–0065 range.
- **Never two client lanes, never two migration lanes, never two catalogue lanes in a wave.**

---

## 3. Wave 1 — the lanes that can start now

### L1 `forms-logic` — RFC-FORM-002

**Goal.** One server-side truth for visibility and computation: the submit handler and the renderer import the
same `evaluateForm`.

**Scope.** Closed AST (`add/sub/mul/div/sum/min/max/avg/round/count/length/map/if`), depth ≤10, ≤20 per form;
visibility re-derived on the server; answer to a hidden field rejected (or dropped by recorded policy);
`required` = required-when-visible; forward references rejected at publish so the graph is acyclic by construction;
steps (presentation only), endings stored per submission, piping as presentation.

**Owns.** `packages/documents/src/forms.ts` + new `form-logic.ts`; `packages/server/src/domains/forms/**`;
`packages/client/src/core/components/forms/**`; `FormBlock.tsx`; `client/src/core/actions/forms.ts`;
the contracts forms file; migrations `0049–0052`; every test that pins the above.

**Must not touch.** `packages/catalog/**`, `client/src/platform/registry.ts`, `bootstrap.ts`, any other domain's
service, `package.json`, the register.

**Done means.** The seven plumbing cases (L1–L7) plus the feature case (L8) from the RFC; a test that fails on the
parent for each claimed behaviour; the renderer and submit disagree on nothing; the condition builder is
spec-driven (json-render), not hand-written React.

**Live walk.** Admin form with one conditional field → publish → submit the visible branch (accepted) → submit a
hidden-field answer (rejected) → the renderer preview shows the same branch decision.

**Split rule.** If it exceeds ~2 weeks, split at "server truth first (evaluateForm + re-derivation), builder second" —
never leave a grammar half-validated.

### L2 `reports-datasets` — RFC-REPORTS-001 remainder

**Goal.** Three more datasets and the two §8 rules, with no scan above the row cap.

**Owns.** `server/src/domains/reports/**`; **new** `read-*.ts` port files in `domains/commerce`, `domains/audiences`,
`domains/notifications` (new files only — do not edit their services); contracts reports file.

**Must not touch.** `domains/forms/**` (L1 owns it), `bootstrap.ts`, `deploy/**`.

**Done means.** `commerce.orders`, `audiences.members`, `comms.deliveries` registered with permission, PII class,
row cap and typed filters; run-time permission check; gate-skip expiry shortening; a test per dataset asserting the
real row shape and the cap; the export still applies `csvValue` and the four CSV rules.

**Live walk.** Admin export → choose each new dataset → download → headers and row count match the source query.

### L3 `release-detection` — RFC-RELEASE-GATE remainder (part 1)

**Goal.** A gate that did not change is skipped, and the skip is recorded rather than silent.

**Owns.** `server/src/domains/release/**`; contracts release file; the evidence/verdict tests.

**Must not touch.** `deploy/**` (L12), `packages/eval/**` (L15), `bootstrap.ts`.

**Done means.** Change detection over the release unit, skip keys, `Evidence` records the skip and its reason,
verdict never upgrades a skip to a pass; tests for changed/unchanged/unknown.

**Live walk.** Admin release surface → promote a release where one gate changed and one did not → the unchanged
gate shows `skipped` with a reason, not `pass`.

---

## 4. Lane contract (what every lane is told, and what it returns)

**Given to the lane**

- Its workstream row from the backlog, the RFC section that defines done, and its owned path set.
- Its exclusion list, the hot-file list, and "never git-write `main`".
- The scoped gates to run, and the review/verify protocol.
- The base SHA. The lane branches from it in its own worktree.

**Returned in the handoff note (required fields)**

```
lane: L<n> / <name>
base: <sha>            head: <sha> (branch lane/L<n>)
workstreams: <ids>
changed: <paths>
wiring request: <function to mount, file to edit, exact lines — or "none">
migrations: <range/file, or "none">
gates: <command → exit code, per gate>
gate request: <full-suite | live-6/6 | merge — and the walk you expect>
progress: docs/progress/L<n>.md updated (state, next, decisions, evidence)
tests that fail on the parent: <names>
review: <standards verdict / spec verdict / ddd verdict>
live: <walk result or "not possible: <reason>">
known limits: <what this does not prove>
```

A lane that finds a defect outside its paths **reports it**; it does not fix it.

---

## 5. Per-round loop (the same loop for every lane)

```
0. coordinator creates worktree + branch lane/L<n> at base, records the SHA in `.dsh/run-state.json`
1. lane reads the RFC + backlog row, writes the root-cause paragraph
2. lane implements; scoped typecheck + its own test file (~40 s loops)
3. lane commits on lane/L<n> (private, never pushed), writes the handoff, returns a GATE REQUEST
4. coordinator dispatches reviews in parallel, pinned to the lane commit:
      standards · spec · (ddd-code-reviewer for server/domain/layering)
   and queues the request (wave -> merge order -> FIFO)
5. lane fixes findings at root cause; reruns the affected scoped gates
6. coordinator rebases the lane onto current main, resolves the hot-file handoff,
   merges (fast-forward), runs per-merge gates
7. after the last lane of the wave: coordinator restarts the stack from the merged SHA,
   runs full gates + live 6/6, records generation + evidence in `.dsh/run-state.json`
```

A lane that starts a shared resource has voided its round: its branch is not reviewed until the coordinator
confirms the stack generation and the lock table are clean.

**Per-merge gates (must run after every merge because a merge is a write):**

```powershell
pnpm -r typecheck
pnpm check:contracts
npx vitest run <the merged lane's test paths>
pnpm check
node scripts/verify-ui.mjs        # automated regression gate: must print 6/6
```

Restart the stack from the merged SHA before the regression gate when the merge touched boot, auth, storage,
permissions, contracts or the edge; otherwise record the generation and run against the watching dev stack.

**Then the live check — after the merge, on the merged build, never during lane work.** The coordinator drives the
**DSH sidebar browser** (not the headless script) and verifies the RFC's acceptance for the surface just merged:
open it, sign in if needed, perform the action the RFC describes, confirm what the user sees, and record a
screenshot + snapshot text + URL. `verify-ui` is the regression gate; this walk is the evidence of record for
"what we built works as the RFC says". A green 6/6 does not replace it, and the walk never replaces the tests.

**Per-wave gates (once, after the last merge, before the next wave starts):**

```powershell
pnpm verify                       # contracts + biome + typecheck + full vitest
pnpm -r build                     # production build, client + edge
node scripts/verify-ui.mjs        # regression 6/6 again on the wave-tip SHA
# plus the live matrix rows (DSH browser) for every touched surface and its neighbours
```

Do not start the next wave on a red wave gate. If a gate fails for an external reason (vendor, credentials),
record it as open and move only independent work inside the wave.

---

## 6. Hot files and the serialisation points (measured)

| Path | Why serial | Who edits | How a lane requests it |
|---|---|---|---|
| `packages/server/src/bootstrap.ts` | composition root, **753-line ratchet** | integrator | "wiring request" block in the handoff: function + mount + line |
| `docs/2026-11-28/AUDIT-STATUS.json` (+ generated `WORK-QUEUE.md`, closeout §48–§50) | single register; generated files are not hand-edited | integrator | lane returns status/evidence, integrator writes the row |
| `packages/contracts/src/index.ts` | one barrel; additive lines | integrator | lane owns its **per-domain file**; integrator adds the export |
| `packages/client/src/platform/{registry,admin-registry,app-navigation,use-app-page-loader}.ts` | one route/surface registry | the wave's single client lane, then integrator | register the surface in the lane; integrator reconciles |
| `packages/catalog/src/{admin-components,index,action-contracts}.ts` | one catalogue; every surface reads it | the wave's catalogue lane only | prop + component in a **new** file where possible; integrator adds the registry line |
| `packages/server/drizzle/_journal.json` + `meta/*_snapshot.json` | sequential numbering; generated | the wave's migration lane + integrator | reserve a range in §2; integrator resolves the journal at merge |
| `package.json`, `pnpm-lock.yaml` | installs affect every lane | integrator only | a dependency request is a separate integrator round |
| `.env`, `deploy/**/secrets*` | shared environment | ops lane only | never from a feature lane |
| `scripts/**` | wired gates/operator tools | integrator only | a lane may *use* a script, never add one |
| `docs/2026-12-04/*` | this plan | integrator | — |

**Why these and not others.** They are the files every feature touches at the end (wiring, route, catalogue,
barrel, migration journal). Everything else in the repo is directory-scoped and safe to own.

---

## 7. Review protocol

- **Two axes, in parallel, both read-only**, pinned to the lane commit: `git show <sha>` — never the worktree.
- **Standards axis:** repo rules — no raw `throw new Error` in server src, no silent catches, contract parsing at
  every wire boundary, path-literal and cast ratchets may only shrink, UTF-8 without BOM, Biome renames.
- **Spec axis:** the RFC's own acceptance criteria, line by line. "It compiles" is not a criterion.
- **`ddd-code-reviewer`** additionally for any server/domain/aggregate/layering/repository change (L1, L2, L4, L5,
  L8, L9, L10, L11). P0 blocks the merge; P1 is fixed in the lane; P2 is recorded.
- Reviewers **must not write**. If a reviewer leaves a scratch directory, the next red run is suspect until
  `git status --porcelain` is clean of it.
- Every finding is fixed at root cause and the affected scoped gate is rerun. A "review fix" that changes shared
  files is re-reviewed.

---

## 8. Live verification protocol

Per merged wave, with the stack from current source (`noname-dev`), never a stale instance. **Only the
coordinator runs this**; lanes read the result from `.dsh/run-state.json` and never perform the walk
([AGENT-CONTROL-PLANE](AGENT-CONTROL-PLANE.md) §6).

**Thorough by wave.** The core `6/6` is the floor, not the ceiling: walk every surface the wave touched plus the
adjacent surfaces it could break, using [LIVE-VERIFICATION-MATRIX](LIVE-VERIFICATION-MATRIX.md). A wave that
changed boot, auth, storage, permissions, contracts or the edge walks the whole catalogue once.

| Step | Check |
|---|---|
| 1 | `http://127.0.0.1:3100/health` 200, `/ready` all true |
| 2 | `node scripts/verify-ui.mjs` → **6/6** (storefront, login, admin, content list, editor, orders) |
| 3 | the lane-specific walks named in the lane handoffs — recorded with URL and what was seen |
| 4 | any failure that is a 504 is the edge worker, not the change: restart, rerun once |

Rules that cost time before: the ZITADEL port-forward dies silently (restore with
`kubectl -n noname port-forward svc/zitadel 8080:8080`); the edge serves a stale built client, so walk the client
dev origin `yogastore.localhost:5173`; public routes are plural and site-scoped
(`/api/tenants/resolve/<slug>`, `/api/tenants/<slug>/bootstrap`), a singular path 401s and looks like a broken edge.
One browser instance: walks queue, they do not overlap.

A structure-only round states that the walk is a smoke check and names what it does not prove — the repo's standing
rule against dressing a shape pin up as behavioural proof.

---

## 9. Failure playbook

| Symptom | First move |
|---|---|
| red tests naming files a lane did not touch | `git status --porcelain`; check for a reviewer's scratch dir or a stale snapshot before believing the red |
| `check:contracts` count moved | a writer ran before the read; regenerate after the last edit, rerun |
| typecheck green but the app breaks | `vitest` transpiles without typechecking — `pnpm -r typecheck` is the gate, and `scripts/` is outside it |
| a patch "applied" but nothing changed | Biome reformatted the anchor; assert the outcome, don't trust the edit |
| `wrangler`/`workerd` crash, `SQLITE_BUSY` | two `wrangler dev` instances share `.wrangler/state`; kill all, start one |
| edge build "Access is denied" | `--outdir` outside the workspace; keep it inside the repo |
| a lane reports green but `main` is red | the lane is scoped-green; the integrator's half-rename is red. Trust the report, fix `main` first |
| a register row says fixed, tests say otherwise | the row and its evidence ship in the same commit; re-read the row after writing it |

---

## 10. Wave 1 dispatch sheet (copy-paste)

**Every brief carries these two lines.** They are not optional and not "unless it is quick":

> Never start a server, the edge, the client, the browser, the full suite or live verification. Return a
> `GATE REQUEST`; the coordinator runs it. A lane that starts a shared resource has voided its round.

**And keep the ledger.** Copy `docs/progress/TEMPLATE.md` to `docs/progress/L<n>.md` before starting, update it
before every return, and treat a stale file as a stale handoff ([AGENT-OPERATING-CONTRACT](../AGENT-OPERATING-CONTRACT.md) §2).

**L1 — forms-logic**

> You own RFC-FORM-002 only. Worktree at `<base>`; branch `lane/L1`; never touch `main`, never push.
> Own: documents forms contract + logic, `server/domains/forms/**`, client form components, contracts forms file,
> migrations 0049–0052. Do not touch catalogue, registry, bootstrap, other domains.
> Deliver: shared `evaluateForm` used by submit + renderer; hidden-field answers rejected; required-when-visible;
> forward-reference rejection at publish; steps/endings/piping; tests that fail on the parent, named individually.
> Run scoped typecheck + your tests. Commit once. Return the handoff block from LANE-PLAN §4, including the wiring
> request if any. Report outside-scope defects; do not fix them.

**L2 — reports-datasets**

> You own C1+C2 only. Branch `lane/L2`; never touch `main`.
> Own: `server/domains/reports/**`, new `read-*.ts` ports in commerce/audiences/notifications, contracts reports file.
> Do not edit those domains' services, forms, or bootstrap.
> Deliver three datasets (`commerce.orders`, `audiences.members`, `comms.deliveries`) with permission/PII/cap/typed
> filters, the two §8 rules, and a row-shape + cap test per dataset. Return the §4 handoff; name any wiring request.

**L3 — release-detection**

> You own E1 only. Branch `lane/L3`; never touch `main`.
> Own: `server/domains/release/**` + contracts release file. Do not touch `deploy/**`, `packages/eval/**`, bootstrap.
> Deliver change detection, skip keys, recorded skips, and a verdict that never upgrades a skip to a pass; tests for
> changed/unchanged/unknown. Return the §4 handoff.

---

## 11. Open decisions (owner)

1. **Stop or coordinate the concurrent writer.** At planning time `HEAD` moved and the collab paths were being
   edited by another session. Lane ownership assumes one integrator and one writer per path; dispatch only after
   that session reports done or is stopped.
2. **Start Wave 1?** Recommended: yes, all three lanes. The backlog is code-anchored and the three lanes touch no
   hot file.
3. **Lane commits.** Recommended: each lane commits on a private branch for review, the integrator rebases and
   merges; no lane ever pushes. The alternative (patch handoff) is slower to review and loses `git show` evidence.
4. **Priority swap.** If a customer demo outranks internal work, swap L3 for D1+D2 (preview toolbar + share link):
   same size, visible surface, still no hot file.
5. **Ops items** (H1–H4) need the owner: bucket policy, bucket credentials, an external OAuth IdP, credential
   rotation. No lane can close them.

---

## 12. Worktree reuse (owner instruction 2026-12-08)

A lane **reuses an existing merged-lane worktree** instead of creating a new folder. Creating a worktree costs a full
node_modules install, and every abandoned folder is expensive to delete on Windows. The retarget sequence:

`powershell
cd C:\Workspace\noname-lane-<pool>
git fetch origin
git checkout -B lane/L<N> origin/main
git reset --hard origin/main
git status
`

Rules: only reuse a worktree whose branch is already merged (tag lN-merged); create a new one only when no reusable
worktree is free; keep at most 3 lane directories; delete merged worktrees only when no lane is running and never delete
an active one (L31/L32 today). The cleanup script skips any directory whose registered branch is lane/L31 or lane/L32.
