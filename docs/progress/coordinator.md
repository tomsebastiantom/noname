# Coordinator — progress

**State:** wave-2-building
**Branch / SHA:** `main` @ `675702f1`; worktrees `lane/L4|L5|L6` at the same SHA
**Coordinator:** generation 1, round 20
**Updated:** 2026-12-05T03:30:00-05:00

## Done

- **All three lanes returned**: L1 forms-logic (30 files, 162 scoped tests), L2 reports-datasets (75 tests),
  L3 release-detection (137 tests). None pushed, none merged.
- **Reviews complete** for L2 and L3 (Standards + Spec):
  - **L3 P1s (3):** duplicate supplied results collapsed last-wins (a `fail` can become `pass`); `POST /gate`
    guarded by a read permission while writing Evidence; the decision DTO accepts `pass` with skipped gates (a
    contract test blesses it). Plus P2s (no outcomes producer, `verdict.ts` reads `eval.run` not
    `release.gate`, inert skip key, no weekly sweep).
  - **L2 P1 (1):** a workflow run can never hold a vertical permission, so `commerce.orders` is unexportable from
    the RFC's own worked example (kernel-only `actor.permissions` + `isPermissionKey` filter). Plus P2s (naive
    date-time TZ, permission root cause patched at the caller, no `expired_at`/reason, untested SQL, evidence
    counts overstated, `RangeError` leak).
  - Both reviews say the lane work is sound and the P1s are merge conditions.
- **L1 returned** (no review yet): full RFC-FORM-002 slice, one evaluator shared by server + renderer, hidden-answer
  rejection, computed/aggregate AST, steps/endings/piping, logic builder. Recorded deviation: builder is
  hand-written React inside the existing panel, not spec-driven.
- **D-001 root-caused through three layers:** (a) the ZITADEL project lacked the vertical role keys — added
  `commerce:viewer`/`commerce:operator`; (b) the demo admin had no grant — now `["admin","commerce:operator"]`,
  fresh JWT + session carry `commerce:orders_view`; (c) **remaining:** the edge assertion still carries only
  platform roles, so the origin's projection drops `OrdersAdmin` (`dropped: [{component:"OrdersAdmin",
  reason:"permission"}]`).
- **D-003 fixed:** `.gitignore`'s `data/` hid `packages/client/src/data/folder-tree.ts`; the pattern is now
  `/data/` and the file is tracked (`51c57b8d`). `pnpm -r typecheck` is green on a clean tree.
- **Fix landed:** `permissionsForAssertedRolesWithVerticals` unions kernel + vertical role expansion in the schema
  resolver, with a test that fails on the parent (`239540b4`). It is necessary but unreachable until (c) lands.

## In flight

- **L4 returned** (`d848f5bc`, 370 scoped tests): A1 send→wait→resolve→switch with the gate reason in run facts and
  a delivery-callback bus seam; A4 `wait` inside `foreach` with a per-item cursor (parking sub-workflow recorded,
  not built); C2's three seams live (run id, skip-driven withdrawal with the 2+-exports "withdraw nothing +
  undetermined" choice, vertical permissions end to end). Bootstrap handoff: +5 lines and `MAX_LINES` 765→769
  (D-007 absorbs the extraction). **Spec/DDD found 4 P1s:** `send.channel` dropped in the composition closure (run
  records the requested channel), seed idempotency broken by jsonb key order, C2 expiry/callback not composed
  (must be worded "live on merge"), quiet hours never applied to a workflow send. **Standards adds:** handoff step 2
  passes the wrong argument (`createExportExpiryHandler(reports.service)`, not `{service}`), `MAX_LINES` is +4 not
  `no_recipient`, and the evidence/live-walk wording needs correcting. **Round 2 done `98ba9d73`** (389 scoped
  tests): `notify-port` forwards the channel (one-line handoff), canonical-JSON seed idempotency, quiet hours on an
  immediate send (defer to `comms_scheduled` or refuse `quiet_hours`), one `CommsSkipReason` union (a skip cannot
  exist without a reason), the callback enqueues instead of advancing inline, cursor `total` + fingerprint, reserved
  facts stripped from the API, and the handoff is 4 edits net −3 (no `MAX_LINES` change). **Verification blocked round 3:**
  the full server suite is red on the publisher ratchet (new `DELIVERY_OUTCOME` publisher unclassified; 22 vs 21), and
  the deferred-send result returns a `deliveryId` its own rule says it cannot have. **Round 3 done `fbc3d72e`:**
  publisher classified + `PUBLISH_SITES` 22 with justification; `scheduled: true` arm has **no** `deliveryId` and the
  runner refuses an `await` keyed on a deferred send instead of parking; cursor bounds + typed push reason. Full
  server suite red only on `tracing-start` (D-008, pre-existing on base, passes alone). **Scope correction sent:**
  both L4 and L6 edited the coordinator-owned `discoveries.md`; they revert it and keep the row in their ledger.
- **L5 returned** (`6ae3e701`, 194 scoped tests): signed single-use upload (ticket row as the authorization;
  presign binds size/type/digest; finalize re-reads head+magic and spends once); `FieldPayment` from the frozen
  revision, `awaiting_payment` before money, mismatch refused; partial capture same-row with retention/resume and a
  visible notice; spam stack + double opt-in writing both withdrawal and suppression; `closeAfter` enforced.
  Migration `0049_forms_capture` (tickets + nine nullable submission columns), `0050–0052` reserved. Handoff A–E:
  mountFormRoutes capture, registerFormCapabilities, settlement subscriber, two ports, catalogue lines.
  **Spec/DDD found a P0 and several P1s — B2 is NOT deliverable:** uploaded bytes have no deletion path (the
  retention promise is false); the digest is signed but never verified; no 2 GB quota; the settlement subscriber
  names a non-event; no checkout adapter; the partial notice is never rendered; the spam response leaks its status;
  captcha publishes a form that rejects every submit; and the renderer has no file/payment field. **Standards adds:**
  a retried submit can un-pay a paid row, the presigned PUT can rewrite bytes after finalize, confirm/opt-out
  hard-code the `email` key, `consent_granted` is emitted before confirmation, and the documents-test evidence claim
  is false. **Big fix round in flight; ledger must say B2 PARTIAL.**
- **L6 returned** (`42c177c1`, 173 scoped tests): preview is now a **view context** in the signed cookie (locale /
  audience / revision + snapshot) with one precedence rule, per-request `tenant:manage`, live dropping the
  snapshot, legacy cookies honoured; share + approval is a durable `review_share` document row, a signed
  `{org,shareId,exp}` link, a server-rendered reviewer page (no login redirect), revoked 404 / expired 410, and a
  stale-approval fingerprint. D5 script + recorded S5 trigger. Wiring: `shareStore` into `createPreviewRoutes`,
  optional contracts/catalogue exports, and the promote guard (stale → 409) in the documents lane.
  **Spec found: P0 — the reviewer link/approval are 401 through the edge** (route manifest declares only
  `/api/preview/exit`); plus P1s: no revoke route, a session survives revocation for up to an hour, the share binds
  an unvalidated snapshot id, and the approval query can miss the governing share (no ordering/paging). **Standards
  adds:** the reviewer's bound **audience is silently dropped** (anonymous caller lacks `tenant:manage`), an **open
  redirect** via `/\evil.example`, and **three repo ratchets** the scoped gate missed (silent catch, raw throw in
  the test store, mojibake). **Round 2 in flight, with a declared workers-manifest exception.**

## Next

1. **Wave 2 dispatch** (fresh worktrees from the wave-1 tip): **L4** workflow first consumer (A1 + A4), **L5**
   forms capture (B2), **L6** preview toolbar/share (D1 + D2 + D5). One migration lane per wave (L5), one client
   lane (L6), no catalogue lane.
2. **C2 remainder** rides L4: `workflowRunId` into the export handler, the expiry call site from `executeSend`'s
   skipped branch, and recording the run's vertical permissions (the fifth wiring point).
3. **D-007** owed: extract `composition/reports.ts` and return bootstrap to ≤753 in that commit.
4. L1's catalogue label-props handoff (B1) is a small integrator follow-up, not a blocker.

## Decisions

- D-001 is an architecture gap, not a projection bug: the guard is correct; the asserted facts are incomplete.
- The `schema-permissions` union stays even though D-001(c) is needed — both are required, not alternatives.
- No lane merges on the current red regression.
- **Branch retention:** merge → verify → optional tag → remove worktree → delete the merged lane branch; the
  ledger and commit message carry the SHA. Unmerged branches are never deleted.

## Gates

| Gate | Command | Exit | Counts |
|---|---|---|---|
| main typecheck | `pnpm -r typecheck` | 0 | all packages, clean tree |
| schema permissions | `npx vitest run .../schema-permissions.test.ts` | 0 | 6/6 |
| regression | `node scripts/verify-ui.mjs` | 1 | **4/6** — `/admin` orders nav + panel (D-001c) |
| L1 scoped | 15 paths | 0 | 162 tests |
| L2 scoped | reports + contracts | 0 | 75 tests |
| L3 scoped | release + contracts | 0 | 137 tests |

## Blockers

- **D-001 (P0):** the regression gate is red until the edge assertion carries vertical roles. No merge.

## Merge prep (known, do at the merge)

- **L3 barrel handoff:** add `type ReleaseGateChangeDto`, `type ReleaseGateDecisionDto`,
  `releaseGateChangeDtoSchema`, `releaseGateDecisionDtoSchema` to the `from "./release"` block in
  `packages/contracts/src/index.ts` (alphabetical, integrator-owned).
- **D-001c:** after merge, `pnpm install --offline` in the root (workers gain `@noname/verticals`), then restart
  the **edge** before regression. The live evidence is `verify-ui` check 4; the doc's curl now inspects
  `layout`/`shell` element types, not a non-existent `components` array.
- **Merge order:** D-001c first (turns the gate green) → L3 → L2 (C2 PARTIAL) → L1. Each: per-merge gates,
  regression `6/6`, live DSH walk.

## Resume here

> Read [discoveries](discoveries.md) D-001. Fix the edge assertion to carry vertical role keys, restart the edge,
> rerun regression to 6/6. Then send the P1 review findings to L2/L3 and dispatch L1 reviews. Merge only after
> the gate is green.
