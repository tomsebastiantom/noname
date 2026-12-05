# Coordinator — progress

**State:** wave-4-merging (L12 merged; L10/L11 verifying)
**Branch / SHA:** `main` @ `508df003`; tags `d001c-merged`, `l3-merged`, `l2-merged`, `l1-merged`, `l4-merged`, `l6-merged`, `l5-merged`, `l7-merged`, `l8-merged`, `l9-merged`
**Coordinator:** generation 1, round 30
**Updated:** 2026-12-05T13:40:00-05:00

## Done

### Wave 1 (closed)
- **D-001c** (`e270ae43`): edge assertion carries declared vertical role keys; admin orders panel live.
- **L3 release gate** (`e29183b0`): change detection, skip keys, fail-fidelity, vacuous-pass rejection; the release
  control-plane router mounted at `/api/releases` (composed with attestation, D-006), mount guard allowlisted.
- **L2 reports** (`28299a1a`): four datasets, split authority, `expired` lifecycle, per-export withdrawal; C1 wired
  (three read ports + audit), live export 201 + link 200.
- **L1 forms logic** (`7f02211f`): one `evaluateForm` for submit + renderer, frozen revision, hidden-answer
  reject/drop, builder transitions through the server validator; live Logic-editor refusal/Save evidence.
- **Wave gate:** `pnpm verify` 0 (**3257 tests**), build 0, regression 6/6; D-008 flake fixed.

### Wave 2 (closed)
- **L4 workflow consumer** (`33790002` + `756bf57b`, tag `l4-merged`): send via the comms gate with the skip reason
  in run facts, await on the delivery-callback enqueue, `wait` in `foreach` with a fingerprinted cursor, C2's three
  seams live. **Live:** run parked at `member` (+2d), resume took the default branch, exactly one branch send.
- **L6 preview** (`17f908bf`, tag `l6-merged`): view-context cookie, share/approval/revoke, stale fingerprint, edge
  public route policies + cross-site guard; anonymous share entry 404 / session 200. D2 PARTIAL (approve walk owed).
- **L5 forms capture** (`6b9bf725` + `ba448b44` + `d354e01c`, tag `l5-merged`): uploads, payments, partial capture,
  spam stack, double opt-in, wired through routes/bootstrap/checkout/contact + the `commerce.checkout.paid` publish.
  **Live:** file+partial form published; page renders the notice + file input. B2 PARTIAL (bucket upload/settlement/
  confirmation mail owed).
- **Wave gate:** `pnpm verify` 0, build 0, regression 6/6.

### Wave 3 (closed)
- **L9 domain admin** (`5cab4d1b` + `2c025f4e`, tag `l9-merged`): one slug writer (assertReady → fresh read → write →
  audit → purge → directory), tenant + platform routes, edge purge of both keys with a body-bound identity, admin
  panel + platform override. **Live:** GET/PUT rename 200, revert 200. Host-level stop bounded by the edge cache and
  not yet observed uncached.
- **L7 workflows panel** (`3141ea1b` + `2e473406`, tag `l7-merged`): `/admin/workflows`, the builder, run history, and
  H1 `GET /api/workflows/runs`. **Live:** panel lists `welcome-series v1` (7 steps), no console errors.
- **L8 agent drafts** (`ff2b5eed` + `653b054d` + `623536a5`, tag `l8-merged`): drafts (0051), kill switches (0052),
  claim lease + CAS (0053), park→approve→apply, catalogue tool ceiling, reclaim enqueue. **Live:** catalogue 8 agents /
  5 kinds; kill-switch list/enable/clear 200 (migrations 0051–0053 applied to dev).
- **Wave gate:** `pnpm verify` 0, `pnpm -r build` 0, regression 6/6.
- **D-008 closed** (30 s timeouts); **D-010/D-011/D-012** recorded.

## In flight

- **L10 returned** (`71fd0f74`, code `fb1fe0cc`, 212 tests): the four differential shapes + fail-closed verdict,
  `POST/GET /api/releases/:id/differential` (E1 skip keys; executor only for unskipped gates; posted envelope suppresses
  execution), evidence in the existing gate row (no second store; read-back re-derives), and a promotion gate wired
  before the approval write on pointer/channel/server-selector (newer pass clears, newer block refuses, unverified never
  launders). No wiring required. **Spec/DDD found 4 P1s:** the 20-row promotion window can evict a block (laundering),
  `unverified`/`missing` promotions are allowed with no acknowledgement and must-verify gates are not enforced, `expected`
  samples pass without allowlist evidence, and executor output is never validated (writer can persist evidence the reader
  refuses). **Fix round in flight.** (Lane-name collision with LANE-PLAN is mine to reconcile.)
  **Standards adds:** `record` appends evidence **before** validating it, so a posted diff naming another release
  permanently poisons the gate history (500 on every later read/promotion); fix by validating before append and
  rejecting identity mismatch at the route.
- **L12 merged** (`4502c3c9` + wiring `508df003`, tag `l12-merged`): `POST /api/mcp` mounted with the shared capability idempotency + evidence audit sink, the edge public policy (`^<MCP_ENDPOINT_PATH>/?# Coordinator — progress

**State:** wave-4-merging (L12 merged; L10/L11 verifying)
**Branch / SHA:** `main` @ `508df003`; tags `d001c-merged`, `l3-merged`, `l2-merged`, `l1-merged`, `l4-merged`, `l6-merged`, `l5-merged`, `l7-merged`, `l8-merged`, `l9-merged`
**Coordinator:** generation 1, round 30
**Updated:** 2026-12-05T13:40:00-05:00

## Done

### Wave 1 (closed)
- **D-001c** (`e270ae43`): edge assertion carries declared vertical role keys; admin orders panel live.
- **L3 release gate** (`e29183b0`): change detection, skip keys, fail-fidelity, vacuous-pass rejection; the release
  control-plane router mounted at `/api/releases` (composed with attestation, D-006), mount guard allowlisted.
- **L2 reports** (`28299a1a`): four datasets, split authority, `expired` lifecycle, per-export withdrawal; C1 wired
  (three read ports + audit), live export 201 + link 200.
- **L1 forms logic** (`7f02211f`): one `evaluateForm` for submit + renderer, frozen revision, hidden-answer
  reject/drop, builder transitions through the server validator; live Logic-editor refusal/Save evidence.
- **Wave gate:** `pnpm verify` 0 (**3257 tests**), build 0, regression 6/6; D-008 flake fixed.

### Wave 2 (closed)
- **L4 workflow consumer** (`33790002` + `756bf57b`, tag `l4-merged`): send via the comms gate with the skip reason
  in run facts, await on the delivery-callback enqueue, `wait` in `foreach` with a fingerprinted cursor, C2's three
  seams live. **Live:** run parked at `member` (+2d), resume took the default branch, exactly one branch send.
- **L6 preview** (`17f908bf`, tag `l6-merged`): view-context cookie, share/approval/revoke, stale fingerprint, edge
  public route policies + cross-site guard; anonymous share entry 404 / session 200. D2 PARTIAL (approve walk owed).
- **L5 forms capture** (`6b9bf725` + `ba448b44` + `d354e01c`, tag `l5-merged`): uploads, payments, partial capture,
  spam stack, double opt-in, wired through routes/bootstrap/checkout/contact + the `commerce.checkout.paid` publish.
  **Live:** file+partial form published; page renders the notice + file input. B2 PARTIAL (bucket upload/settlement/
  confirmation mail owed).
- **Wave gate:** `pnpm verify` 0, build 0, regression 6/6.

### Wave 3 (closed)
- **L9 domain admin** (`5cab4d1b` + `2c025f4e`, tag `l9-merged`): one slug writer (assertReady → fresh read → write →
  audit → purge → directory), tenant + platform routes, edge purge of both keys with a body-bound identity, admin
  panel + platform override. **Live:** GET/PUT rename 200, revert 200. Host-level stop bounded by the edge cache and
  not yet observed uncached.
- **L7 workflows panel** (`3141ea1b` + `2e473406`, tag `l7-merged`): `/admin/workflows`, the builder, run history, and
  H1 `GET /api/workflows/runs`. **Live:** panel lists `welcome-series v1` (7 steps), no console errors.
- **L8 agent drafts** (`ff2b5eed` + `653b054d` + `623536a5`, tag `l8-merged`): drafts (0051), kill switches (0052),
  claim lease + CAS (0053), park→approve→apply, catalogue tool ceiling, reclaim enqueue. **Live:** catalogue 8 agents /
  5 kinds; kill-switch list/enable/clear 200 (migrations 0051–0053 applied to dev).
- **Wave gate:** `pnpm verify` 0, `pnpm -r build` 0, regression 6/6.
- **D-008 closed** (30 s timeouts); **D-010/D-011/D-012** recorded.

## In flight

- **L10 returned** (`71fd0f74`, code `fb1fe0cc`, 212 tests): the four differential shapes + fail-closed verdict,
  `POST/GET /api/releases/:id/differential` (E1 skip keys; executor only for unskipped gates; posted envelope suppresses
  execution), evidence in the existing gate row (no second store; read-back re-derives), and a promotion gate wired
  before the approval write on pointer/channel/server-selector (newer pass clears, newer block refuses, unverified never
  launders). No wiring required. **Spec/DDD found 4 P1s:** the 20-row promotion window can evict a block (laundering),
  `unverified`/`missing` promotions are allowed with no acknowledgement and must-verify gates are not enforced, `expected`
  samples pass without allowlist evidence, and executor output is never validated (writer can persist evidence the reader
  refuses). **Fix round in flight.** (Lane-name collision with LANE-PLAN is mine to reconcile.)
  **Standards adds:** `record` appends evidence **before** validating it, so a posted diff naming another release
  permanently poisons the gate history (500 on every later read/promotion); fix by validating before append and
  rejecting identity mismatch at the route.
, bearer forwarded) and the proxy's `mcp-protocol-version`/forwarded-host/proto headers. **Live:** initialize 200 (2025-06-18, serverInfo noname), tools/list 200, anonymous tools/call **401 `-32001`**. Allowed-call walk with a bearer still owed. Regression 6/6.
- **L11 returned** (`d26337ff`, 128 tests, migration 0054): per-section comments as a durable aggregate with derived
  carry-forward/orphaning, reviewer token writes (author derived, no resolve), resolve/reopen under `content:draft_write`;
  a derived decision trace (governing verdict, approve-vs-current fingerprint using the promote guard's own
  `snapshotFingerprint`, blockers, revoked links, timeline) and a collapsed client review panel. Bootstrap 2-line
  handoff; routes 503 until it lands. **Spec found 3 P1s:** the promote guard is not connected and two lanes wrote
  incompatible guards (D4 not delivered until one guard lands); the shipped trace is the promotion trace, not P5's
  resolution trace (build it or record the re-scope); the fingerprint scan is unordered and silently capped, so a
  stale approval can look fresh. **Standards adds a P0:** orphan detection reads `data.elements` but the stored layout
  payload is `{spec:{root,elements}}`, so every element comment is orphaned in production (and the fixture encodes the
  same wrong shape); plus a P1 duplicate fingerprint/governing rule. **Fix round in flight.**
  **Round 2 done `8ba2982a`** (340 tests): reads `data.spec.elements` with the real fixture; one promote guard (503
  unmounted, 409 on any blocker, ack flag, audit) and one `governingEntry`; P5 re-scope recorded with D4 PARTIAL;
  fingerprint ordered by id with a 20k refusal and a `fingerprint_truncated` blocker, one scan per trace; orphan
  resolve, counts, form gating, bar props, roles, tie-break, 503 coverage, bar render test. **Final verification
  blocked round 3:** the full server suite is red on `schema-lists` (preview schema in the drizzle config but not the
  runtime), and `{acknowledge:true}` on a closed changeset throws 500; trace attribution never wired; two docs still
  contradict round 2. **Round 3 in flight.**
- **L12 returned** (`38c50873`, 78 tests): `POST /api/mcp` (streamable HTTP, revision 2025-06-18) with
  `initialize`/`ping`/`tools/list`/`tools/call`; tools derived from the capability registry (18 today), one
  authorization path (`invokeCapability`), one audit path (`capability.call` with surface), org only from the edge,
  denial as 401/403 + JSON-RPC error, replay-safe idempotency. Bootstrap + edge policy are handoffs. **Spec found a P0:**
  the actor's token is never bound to the edge-resolved org (a bearer for tenant A on tenant B's host runs with org B);
  P1s: HTTP lost the command `Idempotency-Key` requirement, actor resolution differs by transport (audit parity false;
  commerce owner/guest branches differ), version negotiation over-claims 2025-11-25/2025-03-26. **Fix round in flight.**
  **Standards adds:** the silent-catch ratchet is red (3 bare catches), audit parity is false through the real edge
  (public routes sign an empty `x-user-id`), and pre-identity denials are an unthrottled write into the tamper-evident
  chain. **Round 2 done `09017fe4`** (full server 2399 passed): identity resolved once + org membership (cross-tenant
  403, disagreement 401), Idempotency-Key restored for commands, one actor resolver/parity, one MCP revision, silent
  catches reported, pre-identity denials counted not chained, 403/-32002 + 409/-32009 + 503/-32003, anonymous `_meta`
  keys, neutral descriptor, full-origin check, trailing slash. **Final verification running.**

## Next

1. Collect the three Wave 4 handoffs; verify each ledger; dual review (Standards + Spec, DDD for L11) pinned to the SHA.
2. Re-review fixes; merge sequentially with per-merge gates, regression 6/6, and each lane's live walk.
3. Owed from earlier: F1 draft-apply walk (mock orchestrate), L9 host-level purge observation, D5 S4 script,
   B2 bucket upload/settlement, preview approve walk.
4. **D-007 / D-009 / D-012** composition extractions (bootstrap back to ≤861).
5. Wave 5: B3 forms distribution, A3 API+SDK, G2 boot consolidation (integrator round — hot files).

## Decisions

- D-001 is an architecture gap, not a projection bug: the guard is correct; the asserted facts were incomplete.
- No lane merges on a red regression; a green wave gate is a precondition for closing a wave.
- **Review protocol:** dual review (Standards + Spec, DDD for domain changes), author fixes own findings, re-review
  pinned to the new SHA; reviewers never write.
- **Live verification:** DSH sidebar browser + `verify-ui` 6/6; a change's own walk runs from the merged SHA.
- **Branch retention:** merge → verify → optional tag → remove worktree → delete the merged lane branch; unmerged
  branches are never deleted.
- **Ratchet exceptions** are stated where the number lives (bootstrap 891, publish sites 24) with the extraction owed.

## Gates

| Gate | Result |
|---|---|
| `pnpm verify` (wave 3) | 0 |
| `pnpm -r build` | 0 |
| regression `verify-ui` | 6/6 |
| full server suite (latest) | 2302 passed / 29 skipped, 0 failed |
| contracts | wire interfaces 18/18, routes 297 |
| encoding guard | green |

## Blockers

- No code blockers. Environment hazards: ZITADEL's port-forward dies/binds stale (restart it before blaming login);
  duplicate `tsx` watchers fight for 3100 (one instance only); dev DB needs `db:migrate` after a migration lane merges.

## Owed walks

- F1: draft apply (mock orchestrate park → approve → apply → draft document). **Attempted:** API restarted with MASTRA_ORCHESTRATE_MOCK/AGENT_ORCHESTRATE_ENABLED/RUN_WORKERS=true; a typed agent registered and an orchestrate task created (201), but it stays pending because the Redis connection to Dragonfly keeps ECONNRESET-ing (queue worker cannot drain). Environment blocker, not code; retry when the queue is stable.
- L9: host-level stop after a rename on an uncached slug (or KV inspection).
- B2: real bucket upload + provider settlement + confirmation mail (external credentials).
- D2: create → approve → stale → revoke with a real changeset.
- D5: S4 staging script against the stack.

## Resume here

> Wave 4 lanes are building on `main` @ `8c36825f`. On handoff: verify the lane ledger, dispatch dual reviews, fix at
> the root, then merge with the lane's wiring in the same round. After the last lane: `pnpm verify`, build,
> regression 6/6, the live walks, and only then close the wave.
