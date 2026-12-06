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

- **L18 deploy (E4)** — round 2 at `9274cf58`: internet egress for api/worker (full six-range exclusion), validator
  blind spots closed (private ipBlock counts as a grant, ClickHouse tool+destination, worker edges = 13), client made
  static-only with a rule, RESTORE.md repaired (HPA, password, labels, port-forward), prune fixed with a fixture test,
  s3-mirror + object-store decision, connection budget, prod overlay, client PDB, s3 pinned. Gate: validator 0 (46
  tests), parent 101 violations; `deploy/overlays/prod` renders. **Round 3 done `eada11e3`:** the restore reset now feeds
  `ALTER ROLE` on stdin with `\getenv` (secret out of argv) plus two mechanism-level rules with mutation tests, a
  line-based fence extractor, required browser internet edges, BOM stripped from 17 files with a `utf8-bom` rule,
  `node --check` green, client header corrected, aws-cli pinned. Gate: 50/50 tests, parent 105 violations.
  **Round 4 (text-only):** the verify found 7 claim/doc defects — the BOM rule scans only `deploy/**` (scripts
  excluded), the ledger says 17 BOMs (measured 8) and "applies to parent" (parent has 0), stale 101 / 37–50 numbers, a
  stale client `/api` comment, and an overstated PSA line. Behavior verified. E4 → BUILT (static); enforcement/apply/restore rehearsal are operator steps.
- **L19 forms residuals (B3)** — returned `b9f03eab`: scrypt password gate (frozen with the revision, signed cookie,
  throttled, nothing leaked in a gated render), bulk tag (0055 text[] + GIN), force-delete with settlement metadata on
  both surfaces, RFC 7396 settings PATCH with redacted baseHash, and the generated `search_text` + trigram index.
  Forms responders now 12/12 contract-parsed (deficit 115→103). **Dual review running.** Edge route-manifest entry for
  the public password route is mine at merge. **Standards found 3 P1s:** the forced single-row delete writes no audit row;
  a `/*` inside a line comment swallows 8 responders, so the census (and the new ratchet) undercounts forms (true totals
  322/311/208); settings PATCH stores values PUT refuses (email bounds, closeAfter 0, unbounded messages). **Round 2 in
  flight.** **Spec adds a P0:** the gate is checked against the client-named revision, so a pre-gate tab submits without a
  token; plus the settlement audit is written after the irreversible delete, `verifyFormPassword` opens on a `keylen: 0`
  digest, and the documented `db:push` path never creates `search_text`. B3 stays BUILT (edge + P0 + walks owed).
- **L21 session replay (H1/H2/H3)** — returned `5776874f`: chunk-start timer + full snapshot per chunk + retried
  outbox; truthful player states; one S3 port; oldest-first keys; ZITADEL identity with cache-aside; visitor grouping;
  retention budget 30 d/5 GiB admin-settable, enforced on blobs then ClickHouse rows. **Dual review running.** **Spec
  found P0 + 4 P1s:** a policy read failure purges on the 30-day default; client `meta.userId` is trusted; the unload
  beacon loses the last chunk; the purge/policy change is unaudited. **Standards adds:** `keepalive` caps chunks at
  64 KiB (normal chunks fail); the player retry cannot work; `DeleteObjects` per-key errors are ignored (orphan blobs);
  a storage outage reads as "missing"; plus unscheduled purge, unbatched 200k purge, dead state and an uncounted chunk
  route. **Round 2 in flight.**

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
