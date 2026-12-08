# Coordinator — progress

**State:** wave-9 closed (A5a live, E3 static, A5b part 1 merged); wave-10 L29 seams building
**Branch / SHA:** `main` @ `1088abb9`; tags through `l19-merged`
**Coordinator:** generation 1, round 56
**Updated:** 2026-12-08T13:30:00-05:00
**Updated:** 2026-12-05T21:10:00-05:00

## Done

### Wave 1 (closed)
- **D-001c** (`e270ae43`): edge assertion carries declared vertical role keys; admin orders panel live.
- **L3 release gate** (`e29183b0`): change detection, skip keys, fail-fidelity, vacuous-pass rejection; the release
  control-plane router mounted at `/api/releases` (composed with attestation, D-006).
- **L2 reports** (`28299a1a`): four datasets, split authority, `expired` lifecycle; C1 wired (three read ports + audit),
  live export 201 + link 200.
- **L1 forms logic** (`7f02211f`): one `evaluateForm` for submit + renderer, frozen revision, hidden-answer reject/drop,
  builder transitions through the server validator; live Logic-editor refusal/Save evidence.
- **Wave gate:** `pnpm verify` 0 (**3257 tests**), build 0, regression 6/6; D-008 flake fixed.

### Wave 2 (closed)
- **L4 workflow consumer** (`33790002` + `756bf57b`, tag `l4-merged`): send via the comms gate with the skip reason in
  run facts, await on the delivery-callback enqueue, `wait` in `foreach` with a fingerprinted cursor, C2's seams live.
  **Live:** run parked at `member` (+2d), resume took the default branch, exactly one branch send.
- **L6 preview** (`17f908bf`, tag `l6-merged`): view-context cookie, share/approval/revoke, stale fingerprint, edge
  public policies + cross-site guard; anonymous share entry 404 / session 200. D2 PARTIAL (approve walk owed).
- **L5 forms capture** (`6b9bf725` + `ba448b44` + `d354e01c`, tag `l5-merged`): uploads, payments, partial capture, spam
  stack, double opt-in, wired through routes/bootstrap/checkout/contact + `commerce.checkout.paid`. **Live:** file+partial
  form published; page renders the notice + file input. B2 PARTIAL (bucket upload/settlement/mail owed).
- **Wave gate:** `pnpm verify` 0, build 0, regression 6/6.

### Wave 3 (closed)
- **L9 domain admin** (`5cab4d1b` + `2c025f4e`, tag `l9-merged`): one slug writer (assertReady → fresh read → write →
  audit → purge → directory), tenant + platform routes, edge purge of both keys with a body-bound identity, panel +
  platform override. **Live:** GET/PUT rename 200, revert 200; host-level stop bounded by the edge cache.
- **L7 workflows panel** (`3141ea1b` + `2e473406`, tag `l7-merged`): `/admin/workflows`, builder, run history, and H1
  `GET /api/workflows/runs`. **Live:** lists `welcome-series v1` (7 steps), no console errors.
- **L8 agent drafts** (`ff2b5eed` + `653b054d` + `623536a5`, tag `l8-merged`): drafts (0051), kill switches (0052), claim
  lease + CAS (0053), park→approve→apply, catalogue ceiling, reclaim enqueue. **Live:** catalogue 8 agents/5 kinds;
  kill-switch list/enable/clear 200.
- **Wave gate:** `pnpm verify` 0, build 0, regression 6/6. D-008 closed; D-010/D-011/D-012 recorded.

### Wave 4 (merging)
- **L12 MCP merged** (`4502c3c9` + wiring `508df003`, tag `l12-merged`): `POST /api/mcp` with the shared capability
  idempotency + evidence audit sink, edge public policy (`^/api/mcp/?$`, bearer forwarded), proxy headers. **Live:**
  initialize 200 (2025-06-18), tools/list 200, anonymous tools/call **401 `-32001`**; allowed-call walk owed. Regression 6/6.

## In flight

- **L29 returned** (`b6fec759`): engine split (pure computer + orchestrator; injected port; fake-computer proof), engine actor (start/call/settle only, unreachable from credentials) + `startEngineRun` version pin, guard equivalence moved into `verticals/commerce` with a differential corpus, real `machine_definition_versions` reader + plan gates. My runs: DB backfill 4/4, 528/16 tests, plan **GATES OK** on the seeded org. **Spec found 5 P1s:** the port is synchronous and lacks org/instance/revision (cannot host the document computer — RFC §12.1 overclaims "substitutable by construction"); truncation is not a gate (GATES OK over a partial estate); retirement strands live machine instances; the mapping of record does not survive the cutover; occurrence idempotency is unowned (one-run-per-transition can re-fire sends after a crash). Also the plan CLI **hangs after printing GATES OK** (no exit/close). **Standards adds 4 P1s:** biome is red on the lane (16 errors; the ledger never ran `pnpm check`), `machineVersionMapping` drops `orgId` (multi-org collision while L30 resolves `definitionId` from it), the guard-equivalence class table has an unnamed false-negative (string amount) and the shipped expression **throws** on non-string currency, and truncation is not a gate — all four are in round 2 along with the tsconfig 362/363 correction, exit-code contract, `createMachineDomain` forwarding test, frozen `ENGINE_ACTOR`, uuid validation and RFC path/type fixes. **Round 2 done `52a3bc1f`:** async three-way computer port (`transitioned`/`rejected`/`failed`, occurrence key, contract-checked targets), `estateComplete` gate, retirement reports live machine instances (before the CAS), a persisted/derived version map with `orgId`, the occurrence obligation in RFC §6 + L30 gate, biome repo-wide 0, total guard expression (19 cases/8 divergences, string-amount false-negative closed), CLI exit contract with the pool closed. **My runs:** repo biome 0, machines+workflows+verticals 559/17, server tsc 0, DB backfill 5/5, plan CLI **returns** (exit 2 without env in 6 s; exit 0 with DB in 14 s, `GATES OK`). **Delta review: mergeable, no P0** (port async/three-way verified, XState path preserved, all gates reproduced). Three P1s to close: a machines-read failure can **veto an emergency retire** (make it best-effort/null), the blast-radius seam can be **partial/stale while reading as measured** (cache never invalidated; truncation discarded), and the occurrence gate as worded **cannot be exhibited** (translated documents emit no `send`/`export`; no run-store claim socket) — restate §6/gate as "one run/one commit per occurrence" with the trigger named. **Round 3 in flight.** split `engine.ts` into transition computer vs orchestrator (rejection log, CAS + row, publish/relay marker, projection pipeline, replay) with behaviour-identical tests; engine-actored internal start + version-pinned start (governance decision); move the guard equivalence into `verticals/commerce` with a differential test; backfill over a real `machine_definition_versions` read. **No cutover, no deletion** — that is L30, gated on this plus a measured shadow.
- **L28 returned** (`32790cde`): the migration was blocked on a **mapping**, not an adapter — a machine is an event-multiplexed transition table over persisted state, a workflow document is a linear process started by one event (no `await any`), so the translator emits **one document per `(version, event)`** = the transition function, and **refuses** the 10 unexpressible constructs with 13 typed codes rather than dropping them. RFC-006 (7 decisions incl. shadow-then-one-shot over dual-write, live instances not migrated), pure translator, two-read parity harness (cart 130 assertions, inventory 44), dry-run idempotent backfill; 341/12 tests; parent-failing: a naive translation passes the publish gate then fails parity with 20 named mismatches. **Standards:** no P0; three P1s — the backfill would author **duplicate documents** for two pinned versions (plan not indexed by the documents it plans), parity **false-fails** a final state reachable only via an unreachable one (expected side filtered by reachability, actual not), and a re-run after a crash between author and publish **duplicates versions** (fingerprint matched only among published). P2s: unread `stepIds`, two tautological harness rows, guard params unexecuted, document-name collisions, unlisted final-with-outgoing construct, locale-compare determinism, RFC accuracy, assertion pinned `>=18` vs 20, dead shims/exports. **Spec found a P0:** the emitted dispatch is `when: {"input.state": S}` but the runner's condition scope is top-level (`{...input,...facts}`), so **every translated document rejects every transition** — proven by executing the golden document through `advance()` (`branch:default` → failed); the suite only *validates* documents, which is why 49 tests and 130/44 parity coexist with unusable output. Also P1s: version not preserved (start always newest), the start path needs a human actor (engine-acted seam missing), `engine.ts` owns the rejection log/CAS/publish/projection pipeline (deletion risk), shadow is not "no I/O" (6–10 writes/transition, load harness deferred), and the rejection reason is lost as `[object Object]`. **Round 3 done** (`d4409845`): P0 fixed to `when: { state: S }` and now proven by **execution** — `translate-execution.test.ts` advances all 17 seeded documents over 17 transition rows through the real `advance()`, asserting `done`, `machine-final:`/`machine-state:` against the definition, effect fact against a JS merge, the unhandled-state rejection sentence and guarded pass/fail-closed; the rejection reason survives as the real sentence (runner `messageOf` reads `.message`). Round-2 P1s also fixed: backfill is a running ledger (13 create + 13 new-version), crash-between-author-and-publish emits `publish` and converges, name collisions refused, terminal classification over transition targets, `step_shape`, `final:true`+outgoing refused, codepoint ordering, naive mismatches pinned at 20. Gates: 356/12, 64 translate tests, tsc 0, biome 0. **Round 4 `549c9fd2` closed both delta P1s** (`revision` really deleted; RFC §7 handoff restored with the shadow's start mechanism; collisions wording; condition-scope refusal + execution case). **Merged `a650a245` (+ `06a90ed0` for two silent parity probes the ratchet caught), tag `l28-merged`; A5b part 1 = BUILT (cutover open).** `pnpm verify` 0, regression 6/6.
- **L27 merged** (`354c90d9`, round 2 `97128810`): PageVisit.navigationError **and** observationError as facts, one `visitFailure()` guard in front of B1.render/B1.structure/B4.content/B2.console; the gated real-browser test now uses an unbound high port and passed (183/183 with a real Playwright server); shared `NAVIGATION_FAILED_PREFIX`; ANSI stripped. `pnpm verify` 0. `PageVisit.navigationError` as the fact, one `navigationFailure()` guard in front of B1.render/B1.structure/B4.content/B2.console, each failing with the reason; real pages unchanged; 179 eval tests pass; parent-red reproduced (8/14). **Review:** product fix mergeable; one P1 in the lane's own gate test (port 1 is a Chromium unsafe port → `ERR_UNSAFE_PORT`, assertion can never pass) and a same-class hole (post-navigation read failure still passes). **Round 2 in flight.**
- **L26 round 4** — docs/validator P2s from the delta review (consumer rule FQDN + drainer fallback, literal-env message, RBAC `namesAllowList` conflict, stale netpol/README comments, P3 tests). No `packages/eval/**`.
- **L26 `warm-pool` (E3/V4)** — building on `3f155037`: choose KEDA vs HPA-vs-Cron warm pool with options + precedent, manifests (warm minimum, idle behaviour, PDB, CRD/RBAC prerequisite), deploy-validator coverage + negative test, operator install note. Deploy-only.
- **L25 returned** (`492149d3`): RFC-WORKFLOW-005 (8 decisions with options/cost/rollback, OSS precedent, not-done list, rollback) + lifecycle-as-data (`draft → published → archived` CAS, per-version retire with head-fallback, pinned runs always settle, `drafter` may author but not publish/retire), `listDefinitionsByName` replaces the 404-prone `findPublishedByName`, `POST /definitions/:id/retire`, no migration, no second version table. Gates green; **DB lifecycle test executed by me: 2/2 passed** on the live Postgres. **Spec found 3 P1s:** publish/retire record no evidence-chain entry while D6 claims they do; "human only" is declared but enforced only at the HTTP edge (service discards the actor); retiring a callee silently re-versions or breaks published callers and is undocumented (and the D3 fallback is unobservable). P2s: duplicated retire predicate in adapters, settle-state doc mismatch, withdrawn-draft reported as retired, pinned version not addressable, mint for a fully-retired name, stale caller clause, ledger line counts. **E3/L26 merged** (`3b4ae525`, tag `l26-merged`): ScaledObject warm pool (floor 1, max 6, no scale-to-zero), prod overlay replaces the browser HPA, worker wired to the pool (`EVAL_CDP_ENDPOINT`/`EVAL_API_BASE`) with the previously-missing `worker → api:3000` edge and `scaledobject-consumer`/`worker-role` rules, 90/90 deploy tests; E3 row = BUILT (static) with live scaling owed. `pnpm verify` 0, regression 6/6. **Standards adds 1 P1:** D7's "agent may draft" is unreachable — no non-human actor can hold `machines:define` (agent tokens intersect with `AGENT_ALLOWED_PERMISSIONS`, the guard re-intersects with the grant), so the `drafter` widening is a no-op proven only by a mock; decision for this lane is to revert `POST /definitions` to `writer` and declare D7 not delivered with the prerequisite. P2s: concurrent-retire code mislabel, dead uncoded guard, wire codes belong in contracts, RFC call-vs-start code, `human`→`session` naming, publish status literal, `listDefinitionsByName` loading every document, vacuous memory-store immutability test, ledger counts, one missing HTTP publish-refusal case. **Round 2 done `6070081a`:** definition audit seam wired to both routes; `WorkflowActor` + `mayPerform` enforced before reads in every mutating method (agents refused, workflow token may start not publish); D3b retire reports published callers + `fallbackFrom` on `run_started`; D7 reverted to `writer` and declared not delivered (prerequisite: a security-reviewed draft-only `workflows:draft`); P2s folded (codes in contracts, concurrent-publish re-read, dead guard deleted, by-id definition read, copies in the memory store, CAS parity tests, ledger counts). **A4 live walk done 2026-12-08** (`order-after-pay` → `pay-wait`): parent parked with `subWorkflow` payload, backlog `parkedOnChild:1`, event → child done with parent fields, parent finished exactly once. **Delta re-review: all four P1s CLOSED.** Merge-blocker: the DB test still calls the removed `listDefinitionsByName` (lane fixing; I will re-run on Postgres and correct the ledger). Eight small fixes requested: `fallbackFrom` must ignore withdrawn-but-never-published versions, callee message must pass `withdrawn`, blast radius must count only the winning published version, compute callers **before** the retire CAS (a post-CAS read failure can 500 with no audit), `cancelRun` refusal message/subject, stronger store-untouched + settle-state tests, D-019 row newline, requestId/service-account nits. **Merged** (`b10a59b8` + wiring `0f5ea1a8`); **A5a live walk done 2026-12-08**: duplicate publish 409, edit→v2 draft, v1 pin, v2 publish, retire v2 → fallback to v1 with `fallbackFrom:2`, retire v1 reported `callers {published:1,names:['gov-caller']}`, new start 409 `WORKFLOW_RETIRED`, all parked runs settled; retired callee failed a caller run with its reason. L26 round 3 returned (`3d688d5d`) with consumer wiring + 55th edge; delta review running. Known limit: a `workflow` step pins its callee at call time (name-only), revisit trigger recorded.
- **L24 returned** (`9e898919`, 268 tests): the existing workflow routes are the external API (session or `nnwf_` token, token verified first, every request/response parsed, new events cursor + token routes, explicit codes); scoped HMAC token with a documents-row revocation list (no migration, no new issuer, 503 without a store) and **delivery scoped into the query** (base let a scoped delivery advance both workflows); generated `@noname/contracts/workflows-sdk` with `--check` and a drift test; projections hide lease/permissions/reserved facts. **Standards:** no P0; P1s are a silent catch in the new SDK tree (outside the server-only ratchet) plus bare `Error` guards, and two false ledger rows (uncontracted "was 96" → 103; "zero errors in changed files" while two changed tests keep pre-existing errors). P2s: row `scopes` not authoritative, capabilities/validate bypass the caller router, `--check` not byte-exact, mint unvalidated workflow + row-before-sign, dead exports, SDK drops `issues`, `afterSeq` in memory, token-env/test gaps, ports budget. **Spec adds 3 P1s:** the backlog DTO now strips `parkedOnChild` (regression on merged A4), the edge `optionalAuth` handoff cannot carry an `nnwf_` token (needs public/opaque-credential policy), and the handed walk is unrunnable because every origin call needs the edge HMAC. P2s: `afterSeq` cost/limit, machine-readable scope map, coded 403 on capabilities/validate, token audit, mint validation + sign-before-row, row-scope intersection, stop exporting `verifyWorkflowToken`, Postgres delivery-scope case, TTL/README/doc drift, 202-body compatibility note. **Round 2 done `2ea0a340`:** backlog DTO + projection guard restored `parkedOnChild` (A4 regression closed structurally), SDK silent catch replaced by typed failures + the ratchet scans contracts, bare throws typed, evidence rows corrected (103 at base, 362=362 type errors), edge policies made public/opaque for the six token ops, token row authoritative for scopes, mint validates + signs before writing, audit sink, coded 403 on capabilities/validate, real `afterSeq`+`limit` paging, stop exporting `verifyWorkflowToken`, Postgres delivery-scope case, walk rewritten for `:8787`. **Merged `e0b1f3c6`, wiring `ee7f3460`, tag `l24-merged`; A3 = BUILT (live).** Walk 2026-12-08: mint 200, start parked with the token, read 200, deliver 202 → `done`, resume 200 → `done`, events page 200, wrong workflow 403, revoke → reuse 401. Regression 6/6.
- **L23 returned** (`229b1edc`, 164 workflow tests): a parking callee parks the parent (`waiting`,
`next_step_at: null`, link in `facts.__subWorkflow`) and the child terminal state drives the parent exactly once
  (CAS claim; push/double-push/sweep/recovery single winner), done/failed/cancelled mapping, cancel cascade both
  ways, one child per step via `mode start|settle`, no migration, no wiring. `reclaimExpiredLeases` also coalesces
  `next_step_at` (latent stranding fix). **Standards found 2 P1s:** the "10/13 fail on base" row is not reproducible (the test imports lane-only helpers, so base runs 0 tests), and the corrupt-link recovery is untested while the memory store drops corrupt links that SQL includes. P2s: document the re-armed wait deadline, test settle guards, fix `stepId: null` in the cancel cascade, unify `cancelled` payloads, reuse the kernel terminal-status guard, settle an already-terminal child on manual resume, add a two-level chain test. **Spec adds:** the crash-recovery SQL is untested (needs a Postgres integration test); a crash between child create and first save leaves an unleased running child that strands the parent (reclaim must treat running+no-lease as recoverable); the settle advance drops the abort signal; the SQL hard-codes the reserved facts key; the recovery join can treat a foreign link as purged and start a second child; the operator panel cannot show the child; acklog()/dry-run do not count parked parents. **Round 2 done `6db5a39b` + fixture `ec8fb4e0`: evidence re-run (19/22 fail on base with helper shim), memory=SQL recovery parity, corrupt/foreign-link tests, a Postgres recovery suite (7/7 when run alone; 3 timeouts under full parallel load are the cluster/pool), lease-less running child recoverable, signal threaded, reserved key interpolated, `parkedOnChild` in backlog + dry-run, cascade `stepId` fixed, kernel terminal predicate reused, RFC counts fixed. **Merged `9f3c0f6e`, tag `l23-merged`; A4 = BUILT (walk owed).**
Nothing. Wave 7 is closed: **L18** (E4 deploy, tag `l18-merged`), **L19** (B3 residuals, tag `l19-merged`),
**L21** (replay I1–I3) are merged. Gates on `1088abb9`: `pnpm verify` **0** (contracts + biome + typecheck +
deploy 50 tests + full vitest), `pnpm -r build` **0**, regression **6/6**. No lane, review or dispatch is running.

**What remains is verification, not code:** `docs/progress/WALKS.md` W1–W14 (W2 partial; W13/W14 replay; W1 collab;
W4/W5 preview; W6 differential; W7 drafts; W8/W12 purge; W9 capture; W10 share; W11 staging checks), plus the
operator-only E4 steps and EXT-02. Nothing is started or half-merged.

## Next

0. **Wave 7 in flight:** L18 (E4 deployment topology) and L19 (the five B3 residuals) → verify → dual review → merge.
1. **Close every partial explicitly (no silent partials):** E4 via L18; A4 parking sub-workflow; D2 full share→approve walk;
   D5 S4/S5; E3 progressive delivery V4. Each becomes a lane or a walked item — none stays "PARTIAL" unnamed.
2. **Owed walks:** collab two-tab, forms search/bulk/retention/close/embed, AI generate/apply (with a provider), L10
   differential, D2 approval, B2 bucket upload/settlement, L9 host purge. MCP allowed call is already done.
3. **Session replay (new, findings-driven):** H1/H2/H3 in `SESSION-REPLAY-PLAYBACK-FINDINGS.md` — playback (recorder flush + UI states + port), usability (identity/grouping/filters), optional retention. L18 owns the s3 PVC; a replay lane owns the rest; W13/W14 are its walks. No work had started on it.
4. **Suspended by owner decision (out of the plan, docs kept):** E5 eval container layer, E6 release verifier,
   E7 pack trust model, G4 marketplace — resume only on the named business decision.
5. **D-007 / D-009 / D-012** composition extractions (bootstrap back to ≤861).

## Decisions

- **2026-12-05 — park E5/E6/E7/G4.** The owner marked the eval container layer, the release verifier, the pack trust model and the marketplace **suspended**: they are recorded with resume conditions, removed from every active list, and no lane will be dispatched for them until that decision changes. E1's stale row was corrected to BUILT via E2.

- No lane merges on a red regression; a green wave gate closes a wave.
- Dual review (Standards + Spec, DDD for domain changes); author fixes own findings; re-review pinned to the new SHA.
- Live = DSH sidebar browser + `verify-ui` 6/6; each change walks from the merged SHA.
- Branch retention: merge → verify → tag → remove worktree → delete merged branch; never delete unmerged.
- Ratchet exceptions are stated where the number lives (bootstrap 891, publish sites 25) with the extraction owed.

## Gates (latest)

| Gate | Result |
|---|---|
| `pnpm verify` (wave 3) | 0 |
| `pnpm -r build` | 0 |
| regression `verify-ui` | 6/6 |
| full server suite (L12 merge) | 2399 passed / 29 skipped, 0 failed |
| contracts | interfaces 18/18, routes 305 |
| encoding guard | green on main (lanes must run the full suite) |

## Hazards

- **Concurrent writer:** an unowned analysis doc (`docs/2026-12-05/ANALYSIS-DECISION-MODELS-UI-AND-MACHINES.md`) and its
  README link were committed accidentally in `519b4c32`; the author is still editing it in the worktree. Do not stage
  docs wholesale; stage named files.
- ZITADEL's port-forward dies/binds stale (restart before blaming login); duplicate `tsx` watchers fight for 3100 (one
  instance only); dev DB needs `db:migrate` after a migration lane; Dragonfly resets can block queue walks.

## Live walks

**Tracker:** `docs/progress/WALKS.md` (W1–W12). A row flips from "BUILT (walk owed)" to **VERIFIED** only when its
walk is recorded there from the merged SHA; a failed walk reopens the row as a fix task. Nothing is retired as
"partial forever": each row either passes its walk or becomes a named fix.

## Resume here

> Read this file, `docs/progress/L10.md`/`L11.md`, and the lane branches. Verify the two round-3 heads with a fresh agent;
> merge each with its wiring, run the wave gate and the walks. Stage named files only.
