# Lane plan — My account and account-level user preferences

**Date:** 2026-12-24 (America/New_York)
**RFC:** [RFC-MY-ACCOUNT-AND-USER-PREFERENCES.md](./RFC-MY-ACCOUNT-AND-USER-PREFERENCES.md)
**Contract:** [AGENT-OPERATING-CONTRACT.md](../AGENT-OPERATING-CONTRACT.md)
**Run state:** `.dsh/runs/2026-12-24-my-account-preferences/state.json`
**Base:** `8643a21f` (main; uncommitted implementation WIP already present in main and adopted);
final implementation commits `cb22631c`, `84e2f876`, `9c9bc09e` (+ docs `e4836ad3`) on
`91fbdbaf`/`039d50a9`
**Lane:** L92 (one coherent lane — every changed area shares contracts, the account panel seed and
the self-preference contract; splitting would create cross-lane merge conflicts)
**Owner:** lead implements; dual review by independent agents (`Standards`, `Spec/DDD`) plus a
`spec-driven-ui` UI review. No subagent writes while the lane is building.
**Older run:** the concurrent `2026-12-24-first-admin-invite` coordinator run remains active and
owns `.dsh/current-run`; L91 belongs to it. Its shared-index collision with this lane's staged
renames is recorded in `docs/progress/L92.md` and its own ledger (final tree is consistent at
`cb22631c`).

## WIP adopted

An uncommitted implementation WIP was present in main and stable for >10 minutes when this run
started. It already added the tenant display-language card, platform `AccountPage`/My account
panel, admin language label moves and seed-retirement helpers. The seed-retirement helpers were
discarded in favour of the RFC D6 fresh reset; the WIP is preserved at
`.dsh/scratch/2026-12-24-my-account-preferences/wip-before-takeover.patch` and is treated as L92's
starting point, then corrected/extended to the RFC (generic account preference storage and API,
any-signed-in-user self service, no old table/API names).

## Work packages

1. **UI and seeds.** Tenant `admin_account` includes the Display language card; platform
   `admin_platform_account` at `/admin/platform/account`; old Account/Platform Admin language
   panels and routes retired/removed; fr-CA keys moved; labels renamed "Display language".
2. **Generic account preferences.** `admin_user_preferences` → `user_preferences` keyed by
   `user_id` with `display_locale`; account-level self endpoint `GET/PATCH /api/me/preferences`
   (every seeded pack, strict self-only patch, null clears); old `/api/admin/language` removed.
3. **Fallback naming.** Platform fallback endpoint becomes
   `GET/PUT /api/platform/admin/admin-language-fallback`; permission and table unchanged; old
   `/api/platform/admin/language` removed.
4. **Client/contracts/permissions/tests.** Update contracts, client document/actions/state,
   component/action naming, capability tables, seeds and all affected tests. Update label-pack
   and seed tests for the moved cards and the fresh reset (no seed-retirement compatibility path).
5. **Verification.** Scoped typecheck/biome/tests during the build; then coordinator-only
   fresh reset + migrate + seed, full `pnpm verify` + `pnpm -r build` + `pnpm check:surface`,
   and real-browser walks on both admin surfaces from the final tree.

## Acceptance and gates

The RFC §9 acceptance criteria are the lane definition of done. The mandatory reviews are
Standards (typed errors, dead code, tests that fail on the parent, naming, no shims) and Spec/DDD
(RFC conformance, ownership, data shape, no lost user prefs, retirement/reset policy). The UI
review explicitly checks the spec-driven-ui checklist: seeded spec/catalog rendering, flat labels,
no hand-written route, no `fetch()` in catalog components, MountAction loads, `useCatalogSubmit`,
keyboard/label accessibility, registry completeness.

## Evidence and scratch

Scratch: `.dsh/scratch/2026-12-24-my-account-preferences/`. The lane ledger is
`docs/progress/L92.md`; final walk evidence goes to
`docs/2026-12-24/WALK-MY-ACCOUNT-AND-USER-PREFERENCES.md`. No shared stack, database reset or
browser walk is started until the build and reviews are complete.
