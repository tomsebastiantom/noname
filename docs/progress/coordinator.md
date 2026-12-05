# Coordinator — progress

**State:** wave-4-closed (L10, L11, L12 merged; verify/build/regression green)
**Branch / SHA:** `main` @ `360625c2`; tags `d001c-merged`, `l3-merged`, `l2-merged`, `l1-merged`, `l4-merged`, `l6-merged`, `l5-merged`, `l7-merged`, `l8-merged`, `l9-merged`, `l12-merged`
**Coordinator:** generation 1, round 32
**Updated:** 2026-12-05T15:25:00-05:00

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

- **L10 differential** (`lane/L10`, round 3): round 2 (`d4432292`, 234 tests) added exhausted-window refusal, must-verify
  families, ack route, allowlist/expiry/24-sample rules, validate-before-append, tiebreak, stored-checks read-back.
  Verification blocked on (a) 12 mojibake lines introduced in three test files and (b) a newer `unverified` still riding
  an older `pass` — the newest decision must govern. P2 tests/fixes also requested.
- **L10 merged** (`ae43f822` + doc `5a51d940`, tag `l10-merged`): four differential shapes + fail-closed verdict, E1 skip keys, run/read routes, evidence in the gate row, newest-decision-governs promotion (ack of the exact decision, must-verify families, exhausted-window refusal, validate-before-append). No wiring required. **Full server suite 2434 passed**; regression 6/6; the platform two-release walk is owed.
- **L11 merged** (`61075c88` + wiring `2cde27db` + wave-close `360625c2`, tag `l11-merged`): comment aggregate (0054), derived carry-forward/orphaning, one promote guard (409 on blockers; closed/truncated never ackable), decision trace with the guard's own fingerprint, promotion attribution read. Wired: comment store, trace, late-bound promote audit. **Live:** comments/trace routes now 401 (wired, not 503); regression 6/6. **Wave 4 gate:** `pnpm verify` 0, `pnpm -r build` 0, regression 6/6.
- **L11 comments** (history): round 2 (`8ba2982a`, 340 tests) fixed the orphan payload shape, one promote
  guard, P5 re-scope, ordered/capped fingerprint. Verification blocked on the runtime schema drift
  (`preview/schema.ts` in the drizzle config but not `drizzle.ts`) and a 500 on `{acknowledge:true}` for a closed
  changeset; docs/attribution follow-ups requested.
- **Owed walks:** F1 draft apply (Redis queue resets), L9 host-level purge observation, B2 upload/settlement/mail,
  D2 approve walk, D5 S4 script, MCP allowed tools/call with a bearer.

## Next

1. L10 and L11 round-3 heads → verify → merge with wiring in the same round (L11: comment store + trace/audit into
   documents).
2. Wave 4 gate: `pnpm verify`, `pnpm -r build`, regression 6/6, then the differential/comments walks.
3. Owed walks and **D-007 / D-009 / D-012** composition extractions (bootstrap back to ≤861).

## Decisions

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

## Resume here

> Read this file, `docs/progress/L10.md`/`L11.md`, and the lane branches. Verify the two round-3 heads with a fresh agent;
> merge each with its wiring, run the wave gate and the walks. Stage named files only.
