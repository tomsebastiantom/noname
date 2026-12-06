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

- **L21 returned** (`5776874f`, code `82b4be70`, 164 tests): recorder seals on a chunk-start timer with a full snapshot per
  chunk and a retried outbox (no 60 s prune); UI states `loading/ready/empty/missing/unavailable/error` with counts and
  player destroy; one S3 port (30900) everywhere; oldest-first keys; identity through ZITADEL with cache-aside and client
  identity dropped at ingest; visitor grouping/filters/HEAD badge; retention budget 30 d/5 GiB, admin-settable
  1–3650 d / 50 MiB–1 TiB, "indefinite" refused, enforced on blobs **then** ClickHouse replay rows with whole-session cap
  eviction. **Standards + Spec/DDD review running.**
- **L18 returned** (`93e80779`, code `241ab744`): E4 — 24-policy default-deny tree + DNS allow + per-pod edges, HPA
  (api/client/browser) with replicas removed, PDBs, job resources, Postgres nightly backup CronJob + restore runbook,
  ClickHouse no-backup decision, client/browser probes, the two previously-unapplied manifests wired, `s3-data` PVC
  for replay durability, and `check-deploy.mjs` (30 tests; parent = 80 violations). Kustomize renders and dry-runs pass.
  **Spec/ops found 1 P0 + 8 P1s:** api/worker are denied the internet (R2/email/webhooks/AI break in prod); the client
  nginx proxies to a nonexistent `edge` Service so it cannot start; the restore runbook can't stop HPA-managed writers;
  the first s3 rollout destroys the current objects; the retention prune is a silent no-op (`aws s3 ls PRE` parsing);
  the object store has no backup; cold restore can't authenticate; removing `replicas` breaks `pnpm rancher up`
  (browser min 1 on a 3.9 GiB laptop); no connection budget. **Round 2 in flight; E4 → BUILT (static) only.**
  **Standards adds:** the validator misses five of the six browser `except` ranges and any `ipBlock` allow toward a
  private range; worker's asserted edges (5) are narrower than its granted set (10); the ClickHouse decision is a name
  test; several docs overclaim (replicas rule, "every rule" tested, "verified" commands); RESTORE.md's pods have no
  egress policy and its NodePort/HPA/password steps fail; s3 image must be pinned and its chown made non-recursive;
  add a client PDB. **Integrator owns** the root `check:deploy` / `test:deploy` scripts and their `verify` wiring.
- **L19 `b3-residuals`** (`lane/L19`): the five named B3 residuals — password gate (hashed + signed cookie), bulk
  tag (migration), force-delete with settlement metadata, settings PATCH, and the search-text generated column +
  GIN trigram index.
- **L17 merged** (`30587f3f` + wiring `6636ad73`, tag `l17-merged`): search over answer values, date bounds, bounded bulk with per-row auth (paid refused for spam and delete; archive tombstone vs purge), retention/quota panel over B2 usage, the §5.3 closed page with `closedMessage`/`closeAfter`/`closeAt` and a frozen window, and `embed.js` served at the edge from `_assets/embed.js` (build copies it) with the redirect receiver. Wired the bulk audit sink (real evidence rows, no more `audited: 0`). **B3 BUILT** with named residuals (password gate, tag, force-delete, index, settings PATCH); walks owed. **Wave 6 gate:** verify 0 (4332 tests), build 0, regression 6/6.
- **L16 merged** (`5fcca34d` + Handoff A `3a9abe5e`, tag `l16-merged`): the Forms-admin AI surface (prompt → diff → Apply via POST/PUT), mock labelled with no Apply, 9 seeds as the 503 fallback, concurrent-save guard, catalogue ratchet closing D-011. **Handoff A landed:** `baseHash` on `PUT /api/forms/:id` (409 `FORM_PATCH_STALE`, digest in the kernel), which the AI apply now sends. **B4 BUILT** (live provider walk owed); D-014 (ordinary saves still last-write-wins) remains open and is recorded.
- **L16 returned** (`c3872c05`, 65 tests): the AI authoring view inside FormsAdmin — prompt + context, proposal
  diff, Apply (definition via `POST /api/forms`, patch via `PUT`), canonical digest parity with the server's
  `formPatchBaseHash`, stale hidden/re-checked, mock banner with no Apply, 503 degrades to 3 templates, named codes
  printed. Handoffs: server-side `baseHash` on update (client-only stale binding today), action names in the catalogue,
  tenant templates. **Standards + Spec/DDD review running.** **Spec found 4 P1s:** regenerate-mode templates create a
  second form; the stale binding is client-only and the PUT reverts a concurrent save (settings included); A4 ships 3
  seeds vs the RFC's 8–12; entering the AI view from the list shows a false "form no longer available". **Round 2 in
  flight; B4 stays PARTIAL until server-side `baseHash` (Handoff A).** **Standards adds:** no in-flight guard on Apply
  (double-click duplicates the write); `applicable` ignores the base for patch proposals; the request-normalization
  digest round-trip is unpinned; the ledger says +5 contract tests (it is +4); a tautological seed assertion; missing
  `update`/rename-exists/reorder-unknown applier cases; a catalogue completeness guard; and the lost-update window should
  be a forms-domain discovery row. **Round 2 done `a4811c17`** (86 AI tests): templates create-only, the apply path
  re-reads the stored row and refuses a concurrent save (baseline at generation), 9 seeds (RFC band 8–12), the false
  not-found fixed, apply guarded, digest round-trip pinned, a server-produced applier fixture, labels bag, and the
  catalogue completeness ratchet — **D-011 CLOSED**. New **D-014** (the ordinary `PUT` has no revision guard, P1,
  pre-existing) is Handoff A's wider form; I will land `baseHash` on update in the merge round rather than postpone it.
  **Final verification running.**
- **L17 returned** (`4c39ae14`, code `27dc9848`; 251+294 tests): search over answer values with escaped terms, date
  bounds, per-row authorized bulk (paid unspammable, idempotent, honest `audited`), a retention panel over B2's real
  usage with a revision-frozen window, the three-answer close page (archived `closed`/draft 409/unknown 404, 410 on
  submit), and `embed.js` with a redirect receiver. Handoffs: audit sink, `/embed.js` serving + R2 copy, search index.
  **Spec found 2 P1s:** the submissions list 500s on any row (Date vs ISO contract parse); §5.3's operator half
  (`closedMessage`/`closeAfter` UI, `closeAt`, password) is missing while claimed shipped. **Round 2 in flight; B3
  stays PARTIAL.** **Standards adds:** the `/embed.js` handoff uses a nonexistent `env` (the handler has `c.env`) and
  omits the build copy; search drops terms past the fifth before the length check; two full form scans per public
  render; an invalid `data-target` throws out of the embed; auto/exit triggers untested; the retention `saving` prop is
  never supplied; single-row delete purges files that bulk archive keeps; a mid-batch purge failure is a plain 500;
  delete has no money guard; the ratchet row is 319/195/112 → 320/197/111. **Round 2 done `bc8b4059`** (263 forms
  tests): list wire projection (ISO dates), the §5.3 editor + `closeAt` enforcement with a frozen window, archive/delete
  unified (paid refused for both), per-id purge failures become `skipped`, the index handoff rewritten as a generated
  column + GIN trigram, one retention bound, a re-read retention save, a named 400 past five terms, `findByIds`, and
  tested auto/exit triggers. Password gate, bulk tag, force-delete, index and settings PATCH are named residuals.
  **Final verification running.**
- **L13 merged** (`bfc04791` + edge `50b871dc`, tag `l13-merged`): `/f?mode=embed|popup` over one published revision, public-origin share/QR URLs, a shipped iframe listener with frame-based success navigation, one-key preset upserts/deletes, `partial` counts/filters, `parseQuery` 400s, a 271-byte v10 QR test. Edge: `serveIndexHtml(env, pathname)` + `frame-ancestors 'self'` for `/f`, `'none'` elsewhere — **live: `/f/contact` allows `'self'`, `/admin` denies**. **B3 PARTIAL** (bulk/retention/search/§5.3/embed.js open). Full server suite 2569 passed; regression 6/6.
- **L14 merged** (`b00617bd` + mount `1e9663b3`, tag `l14-merged`): `generateForm` as the fourth target, publish-validator parity, settings/fixtures stripped and preserved on regeneration, one retry scoped by `ContentParseError`, `baseHash`/409, provider 503, injection, `mode`, semantic patches; `/api/ai` mounted with a server-side checkout probe. **Full server suite 2590 passed**; build 0; regression 6/6. **B4 PARTIAL** (A3/A4 open); generate-form walk owed.
- **L15 merged** (`42694d8b` + containers `a3d228df`, tag `l15-merged`): one `@noname/collab` protocol (both copies deleted; acyclic edges), one `@noname/auth/service-account` token helper (scripts/eval/kernel/management copies gone; capability guard 12/12 with mutation proof), dead surface pruned, cache honours `expires_in`, `noteSwallowed` restored. **Full server suite 2535 passed**; `pnpm -r build` 0 (the package bundles and emits); regression 6/6; container manifests copy `packages/collab`. **Two-tab collab walk owed.**
- **L13 returned** (`23a6201a`, 313 tests): `/f/<slug>` with `?mode=embed|popup` over the same published revision;
  distribution API with absolute URLs + escaped snippets + a locked-down QR SVG (local encoder, no dependency); export
  presets stored on the form document and applied in the query before the cap; `partial` with grouped counts, filters and
  admin badges. No wiring; the only blocker is the path-scoped `frame-ancestors` edge diff (handoff). **Standards +
  Spec/DDD review running.** **Spec found 4 P1s:** share URLs/QR/snippets use the API origin instead of the public
  `x-forwarded-host` origin; `?columns=contact&statuses=,` leaks partial/spam rows into a contacts export; the embed
  redirect has no listener and popup loses it (`targetOrigin:"*"` leaks the URL); and B3 is over-claimed (ops residue,
  `embed.js`, popup trigger missing). **Round 2 in flight; B3 → PARTIAL.** **Round 2 done `513bbeba`** (365 scoped):
  shared `requestOrigin` for all links/QR, three-layer contacts-bypass fix, a shipped iframe listener with frame-based
  success navigation (top-level → assign), one-key preset upserts/deletes with a visible load error, `parseQuery` 400s,
  contract enums/range refine, 271-byte v10 QR test, archived 410, and a B3 PARTIAL register with the exact edge request.
  **Final verification running.**
- **L14 returned** (`7450869d`, 52 tests): `generateForm` as the fourth AI target through one registry/dispatcher,
  validated by the **same** publish validator pair + the contract schema as a gate; one bounded retry, semantic
  field-level patch for regeneration, injection/unvalidatable/provider errors as named 422/503, and the result is a
  `draft` proposal with no id/slug/write. Mount handoff: +2 lines, +1 mount (ratchet 951/16). **Spec found 2 P1s:**
  model-chosen `settings`/`presentation` pass the gate (payment/captcha availability unchecked, so "accepted ⇒
  publishable" is false), and provider HTTP failures become 422 after two calls instead of 503. P2s: patch base hash,
  ratchet is 952, injection false positives, mock fallback with no degradation signal, bare `FormPatchError` 500.
  **Round 2 in flight; B4 will be recorded PARTIAL (A1/A2 built; A3/A4 open).** **Verification blocked round 3:** the
  `SyntaxError` catch retries storage/programmer failures too (a storage `SyntaxError` makes a second paid call and
  returns 422); needs a `ContentParseError` scoped to the two content parses + a regression test. **Standards adds:** the injection
  detector misses "Ignore instructions…" (needs an optional-qualifier pattern while keeping the benign email case);
  `checkoutAvailable` is trusted from the request; the regeneration candidate is not schema-parsed; `FormPatchError` is a
  bare `Error` with unclamped indexes/silent unknown ops; broad catches misclassify storage/evaluator failures; mock mode
  needs an explicit signal; one route test is tautological; evidence count is "15 failed / 1 passed" and the ratchet is
  952 unless the import merges.
- **L15 returned** (`78579ff1`, code `ab543cf5`, 248 tests): one automerge layout protocol in a new
  `@noname/collab` package (both copies deleted; client → collab ← server; dependency-free `spec-equal` subpath),
  one ZITADEL service-account token implementation in `@noname/auth/service-account` (three copies deleted; node-only
  subpath excluded from the browser build), and a mutation-checked guard that fails on a second definition/module/copy
  import/barrel re-export. **Spec found 2 P1s:** the token seam still has three live ZITADEL exchanges in `scripts/init`
  (the guard cannot match their unexported/inline shape), and the guard is name-based, so it cannot prove one owner.
  **Round 2 in flight** (call auth from the scripts, capability-based allowlist guard, cache/doc corrections, prune the
  dead package surface). **Standards adds:** the guard needs optionally-exported names + a content anchor; `collab`
  tsconfig must set `types: []`; the guard must forbid client/workers imports of the token subpath; restore the
  `noteSwallowed` signal for the moved body-decode catch; anchor the guard on `import.meta.dirname`; rename the reset
  helper `…ForTests`; and note the container-manifest `COPY packages/collab` handoff. **Round 2 done `a7b8b1b3`**
  (256 tests): both scripts now call auth (ZITADEL copies gone; only auth + the FCM adapter remain), the guard is
  capability-based with a stale-allowlist failure and a browser-subpath ban (mutation: 7 fail), cache honours
  `expires_in` with a 30 s margin, the dead package surface is pruned, `typecheck:test` disclosed, `noteSwallowed`
  restored. **Final verification blocked round 3:** the guard's own *comment* contains `from "../collab/automerge-spec"`,
  which the repo's raw-text `test-imports-resolve` guard reads as an import, so the full server suite is red (1 failed);
  `.cjs`/`.cts` and per-entry stale checks also requested. **Round 3 in flight (comment-only).**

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
