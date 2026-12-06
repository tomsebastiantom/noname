# Coordinator — progress

**State:** wave-7-building (E4 topology, B3 residuals, session replay)
**Branch / SHA:** `main` @ `fe77d4a1`
**Coordinator:** generation 1, round 44
**Updated:** 2026-12-05T22:05:00-05:00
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

- **L18 merged** (`dd0d299b`, tag `l18-merged`): E4 — 31-policy default-deny tree (54 required edges incl. 9 internet),
  HPA/PDB, limits, nightly Postgres backup + restore runbook, s3 mirror + decision, `s3-data` PVC, prod overlay with R2
  pinning, and `scripts/check-deploy.mjs` (50 tests; parent 105) wired into `pnpm verify`. Gate on main: validator 0,
  contracts 0, typecheck 0, biome 0, build 0, regression **6/6**. **E4 BUILT (static)**; enforcement/apply/restore
  rehearsal are named operator steps.
- **L19 forms residuals (B3)** — round 2 `fd49c7c4`, final verification running: published-revision gate (stale tab
  refused), audit-before-delete on both surfaces, `keylen: 0` refusal, one bounded settings schema shared by PUT/PATCH,
  census fixed (18/17/17; totals 322/311/208), `search_text` declared in drizzle with `generatedAlwaysAs`, docs on
  `db:migrate`. Edge manifest entry for the password route is mine at merge.
- **L21 session replay (I1/I2/I3)** — round 2 `efaf568d`, final verification running: fail-closed retention on an
  unreadable policy, keepalive removed, gzipped unload beacon with persistence, per-key DeleteObjects errors honoured,
  `found|missing|unavailable` storage states, client identity dropped at ingest, audit events, per-session paging, chunk
  route counted, dry-run sizes, local-day dates, catalog declarations.

**Incident (resolved):** the demo tenant's `slug` was wiped from `tenant_settings` (org 398…) by the concurrent
writer's slug-wipe experiment, which broke resolve/schema/bootstrap and made regression fail 6/6. Restored the slug to
`yogastore`; regression is 6/6 again. The edge does not cache resolve failures, so no cache purge was needed.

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
