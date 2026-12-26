# Open discoveries closure — 2026-12-26

Run `2026-12-25-open-discoveries` closed the owner-requested open findings with seven disjoint lanes, dual
Standards + Spec/DDD/security review, per-lane parent-red tests, full gates/build and a live walk. Tooling debt
**D-007 / D-009 / D-015 / D-017 is SKIPPED by owner** (2026-12-25). **D-001–D-036/D-043–D-047** requested rows are
CLOSED; **D-039–D-042** were not in the requested set and stay open; **D-048** is the new environment finding from
the live walk.

## Merged lanes

| Lane | Findings | Merge commit / tag | Reviews |
|---|---|---|---|
| L96 | D-043, D-044 | `af8eeb57` / `l96-merged` | Standards PASS; Spec PASS WITH FIXES (P3 residuals) |
| L97 | D-005, D-004 | `c8585082` / `l97-merged` | Standards PASS; Spec/security PASS (3 rounds) |
| L98 | D-045, D-046, D-047 | `ac6dd9f7` / `l98-merged` | Standards PASS; Spec/UI PASS (final) |
| L99 | D-019 | `6d715e6b` / `l99-merged` | Standards PASS; Spec/security PASS |
| L100 | D-021 | `76666f0f` / `l100-merged` (migrations `0028`/`0029`) | Standards APPROVE; Spec PASS |
| L101 | D-022 | `e581d1b9` / `l101-merged` (+ comment nit `5e7bdad6`) | Standards PASS; Spec PASS |
| L102 | D-034 | `a94d4120` / `l102-merged` | Standards PASS clean; Spec PASS clean |

Integration fixes after first full verify: `d0f910d1` (raw-throw/silent-catch ratchets, forms `baseHash` fixture,
platform-admin grant-cache isolation), `bb56fc4c` (biome import order).

## Gates (final code `bb56fc4c` + docs)

- `pnpm verify` **exit 0** — 1163 test files passed / 35 skipped (1198), **8703 tests passed / 142 skipped** (8845);
  contracts, biome, all-package typecheck, deploy checks included.
- `pnpm -r build` **exit 0** (Rspack 2 warnings: entrypoint size; server build done).
- `node scripts/check-import-surface.mjs` **exit 0** (`surface ok`, 1812 files).
- `pnpm verify:db` on a migrated scratch DB **exit 0** — 30 files passed / 2 skipped, **135 tests passed / 3 skipped**.
- `pnpm migrations:classify --block-unsafe` on 0028/0029 **exit 0** (PROMOTABLE; 8 concurrent indexes in
  `drizzle/concurrent/0028_*.sql`).
- Dev DB migrations applied (`0028`+`0029`, 8 concurrent indexes built); `seed:admin-registry` updated 10 panels to
  rev 4 with the label migrations; `seed:admin-language` updated fr-CA.
- Live walk: `docs/2026-12-26/WALK-OPEN-DISCOVERIES.md` — D-043/D-044/D-045/D-046/D-047/D-022/D-034/D-021 observed;
  D-004/D-005 tests+review; D-019 blocked by D-048.

## Residuals / owner actions (honest)

1. **D-048 (open, P2 environment/identity):** dev `POST /api/agents/registry/:id/token` returned 401
   `invalid_client` for a freshly registered agent. Owner/coordinator: re-provision the ZITADEL agent client
   credentials (`init:zitadel` / agent client) and re-run the agent live walk; D-019 authority itself is covered by
   tests + security review.
2. **D-039–D-042 (open, not in this owner-requested set):** fetched-source batch import metadata; AI console fr-CA
   copy; unavailable rows in edit/policy pickers; platform LLM Models table unbounded.
3. **L96 P3s:** concurrent terminal-replace race in `enqueueLlmRefreshOn` (low probability double-click edge);
   domain LLM tests import the composition root. User-visible contract change: old SPA parsing the old immediate
   refresh response must reload (new 202 attempt contract documented in `L96.md`).
4. **L99 residual:** draft audits are HTTP-route-only (`workflow.definition.drafted`/`draft_saved`), not emitted by an
   in-process service call; existing agent grants must be re-minted to include `workflows:draft`. Owner
   coordinator/workflows owner. The signup/provisioning step vocabulary remains six-step (D-102 residual below).
5. **L100 accepted design residuals:** 30 s cached project-role window (L97/L100 ADR); finalized/failed lifecycle
   attempts retained with payload cleared (no sweep); no provider idempotency key in the tiny password-reset crash
   window; lock pool size 2 bounds cross-org concurrency; SUSPENDED has no unlock (explicit decision).
6. **L101 residual:** Keto query count is bounded (`2 + 2×teams`), but each page still reads whole-tenant
   teams/collections and an uncapped `findDocumentsByIds` batch; recorded for a catalog-by-slug/keyset follow-up.
   Client/server must deploy together for the new `document` cursor/entry kind.
7. **L102 residuals:** tenant editor creating a live `welcome` between ensurer read and create is not serialized by
   the platform org lock (future unique partial index); repair walks active tenants synchronously and audits each
   result (large-estate queued follow-up); signup progress closed enum does not list `notification_templates`
   (owner coordinator/owner contract/client slice).
8. **D-007 / D-009 / D-015 / D-017:** SKIPPED by owner 2026-12-25 (tooling debt); not done, not hidden.
9. **D-039–D-042** remain as recorded in the table; D-040/41/42 are lower-priority AI console polish and D-039 is
   batch fetched-source metadata.

## State

- Run `2026-12-25-open-discoveries` complete; live state archived to
  `docs/progress/run-state-snapshots/2026-12-26-open-discoveries-close.json`; `.dsh/runs/<run>` removed; stack left
  running for owner review (API 3300, edge 8787, client 5173); scratch retained for the evidence logs until cleanup.
