# L93 spec-driven-UI review

**Reviewer:** review-l93-ui (spec-driven-ui)
**Lane:** L93 · branch `lane/L93` · pinned commit `295d19c5` (parent `0dca5b82`)
**Scope:** `packages/layout-defaults`, `packages/catalog`, `packages/auth`, `packages/seeding`, and the changed admin client components.
**Verdict:** **PASS WITH FIXES** — no P0/P1; two P2 and four P3 findings. The implementation is spec-driven, flat-prop, registered, permission-classified and safe; it is not ready to merge as a live-DB cutover without the operational steps below.

## Evidence run

No source or test files were modified by this review. No full verify/build, seed/reset, typecheck, lint, contracts or live browser walk was run (lane/coordinator own those; this review was scoped).

- `pnpm exec vitest run` on 9 scoped files (AccessAdmin, users-admin, scope-admin, AdminShell, AdminNav, account-catalogue, admin-shell-parsed-props, catalog capabilities completeness, auth capabilities): **9 files / 77 tests passed**.
- `pnpm exec vitest run` on 4 scoped files (admin-registry-seed, admin-language-pack-seed, catalog-renderer-parity, admin-manifest): **4 files / 45 tests passed**.
- Source inspection: full diff vs `HEAD~1`, plus `AccessAdmin.tsx`, `InviteMemberDrawer.tsx`, `UsersAdminForm.tsx`, `ScopeAdminForm.tsx`, `AdminShell.tsx`, `AdminNav.tsx`, `AdminPage.tsx`, `specs.ts`, `labels.ts`, admin component schemas/registry, capability tables, seed data, fr-CA pack, and server `filter-spec.ts`.

The lane's own record (`docs/progress/L93.md`) claims broader gates (typecheck, biome, contracts, check:surface) and 197 passing tests; those claims were not re-run here.

## Checklist result

| Item | Result | Evidence |
|---|---|---|
| `AccessAdmin` + `AccessTab` in the seeded layout spec | PASS | `packages/layout-defaults/src/specs.ts:491-545`; `packages/seeding/src/profiles/platform/admin-registry-seed-data.ts:150,203,471-523`. |
| Flat label props (no `config`/`labels` split) | PASS | `packages/catalog/src/admin-components.ts:178-199` (`AccessAdmin`), `:1405-1406` (`section`), `:1474-1476` (`teamsHelpText`/`folderAccessHelpText`); labels are top-level in `layout-defaults/src/labels.ts` and in the spec. |
| Registry / schema / permission completeness | PASS | Schema `admin-components.ts:178-199`; client registry import/map/exports `packages/client/src/admin/registry.ts:39,83,94`; `COMPONENT_PERMISSIONS` `packages/auth/src/capabilities.ts:74-75`; `ADMIN_ROUTE_PERMISSIONS.access` `:199`; completeness allowlist `packages/catalog/src/capabilities.completeness.test.ts:38-40`. Parity/registry tests pass. |
| New components not silently public/unsafe | PASS | `AccessAdmin`/`AccessTab` are explicit `{}` structural wrappers (like `AdminShell`); their data-bearing children remain `UsersAdminForm`/`ScopeAdminForm`, both `MANAGE_SCOPE_OR_AUTH` (`capabilities.ts:109-110`). Server projection filters children (`packages/server/src/domains/edge/filter-spec.ts:146-171`); route gate is `MANAGE_SCOPE_OR_AUTH` (`capabilities.ts:199`). |
| No fetch in new/changed registered components | PASS (with legacy debt) | No fetch in `AccessAdmin.tsx`, `AccessTab`, `InviteMemberDrawer.tsx`, `AdminShell.tsx`, `AdminPage.tsx`. Pre-existing direct pager helper calls remain in touched files (`ScopeAdminForm.tsx:109`, `TeamMemberDrawer.tsx:76`) — see P3-4. |
| No hand-written org route | PASS | Page mounts from `admin_access` via seeded panel/route records; AccessAdmin is a catalog component, not a route page. |
| Old panel/spec retirement | PASS in source; **conditional at runtime** | `admin_users`/`admin_scope` removed from `ADMIN_SPECS`/`PANEL_KEYS` and old specs deleted; no package references remain. Existing published DB rows are not retired by re-seed — see P2-1. |
| Tab route behavior | PASS | Old `/admin/settings/users` → people, `/admin/settings/scope` → folder-access; new tab URLs resolve to the same `admin_access` panel. Tests pass (`AccessAdmin.test.tsx`). `activeAdminNavId` maps hidden aliases to the nav route sharing the panel (`admin-manifest.ts:402-421`). |
| Admin shell responsive nav | PASS | Desktop `w-56` sidebar hidden below `lg`, mobile menu button + `role="dialog"` off-canvas, Escape/focus-return/Tab containment (`AdminShell.tsx:46-145`); labels are flat props. Skip-link gap is P3-2. |
| Invite drawer accessibility | PASS | `role="dialog"`, `aria-modal="true"`, `aria-label`, initial focus to email, Escape, focus trap, focus return to opener (`InviteMemberDrawer.tsx:46-113`); tests cover open/submit/Escape/focus return. |
| Copy ownership | PASS with one gap | New copy comes from flat props and fr-CA parity is covered; role option text still renders raw enum tokens (`InviteMemberDrawer.tsx:174`) — P3-1. |
| Page still renders from manifest spec | PASS on fresh seed | `adminAccessSpec` validates and seeds/publishes through `seedAdminRegistry` (test: "seeds every legacy admin panel and route with deterministic ids, validation, publish"); `account-catalogue.test.ts` validates `admin_access` elements and its single page chrome; fr-CA `admin_access` block is present and label-pack test passes. No live render was run. |

## Findings

### P2-1 — Existing published cutover rows are not retired by `seed`; a fresh reset is a hard merge/deploy precondition

`packages/seeding/src/profiles/platform/admin-registry-seed.ts:232` (panels) and `:289` (routes) skip updates for previously published seed records. On an existing seeded database, the old published `admin_users`/`admin_scope` panels and the old `admin_route.users`/`scope` route records remain (nav enabled, pointing at the old panels), while `admin_access`, `access.teams`, `access.folder` are newly created. Consequences on that DB: the old URLs still open the old pages rather than the Access tabs, and the navbar shows the old entries alongside Access. This is documented as a pre-launch reset requirement in `docs/progress/L93.md:44-47`, but it is absent from the lane plan's gate list (only "seed" is listed there) and is not a code-level migration.

**Required before merge/walk:** enforce fresh reset + seed in the coordinator runbook (as the progress file says), then verify `/admin/settings/users` and `/admin/settings/scope` land on the People/Folder access tabs and the nav has one Access item. If a destructive reset is not acceptable for the target environment, add an explicit retire/archive step for the old seed keyed records (`admin_panel.admin_users`, `admin_panel.admin_scope`, and the old route payloads). Without either step this becomes a P1 on every existing environment. **No source change is required if the reset gate is enforced.**

### P2-2 — AccessAdmin re-declares route paths in TSX instead of sourcing active-tab knowledge from the spec/manifest

`packages/client/src/admin/components/team/AccessAdmin.tsx:19-26` hardcodes all five route paths, while the same component renders tab hrefs from spec props (`:37-44`) and the seeded manifest declares those paths independently (`packages/seeding/src/profiles/platform/admin-registry-seed-data.ts:472-523`). Active state ignores the spec hrefs; the old alias paths live only in TSX. If the manifest path or inherited tab URL changes, the tab strip can link one way while the active tab resolves another; nothing in the tests compares the hardcoded mapper against `ADMIN_ROUTE_SEEDS`.

**Fix:** make one source. Either compare the pathname against the spec-provided hrefs for the canonical tabs and carry the alias hrefs as flat spec props (or a shared route constant exported by `layout-defaults` and consumed by both seed and component), and add a test that every seeded access/alias route maps to its expected tab. This is a localized spec-driven drift risk, not a present broken render.

### P3-1 — Invite role options are user-visible raw enum values rather than flat props

`packages/client/src/admin/components/team/InviteMemberDrawer.tsx:174` renders `{option}` (`admin`, `editor`, `publisher`, …) directly. This is carried over from the old form and mirrored in `TeamMemberDrawer.tsx`, but it means this visible text is not owned by flat spec props or the language pack. Add a flat role-label record to `UsersAdminForm` (schema + labels + seeds) if role tokens should be localized/humanized.

### P3-2 — Responsive shell still lacks a skip-to-content link

The analysis this lane implements (`ADMIN-PEOPLE-ACCESS-UX-ANALYSIS.md` §6.4) calls for "a menu button and skip-to-content"; L93 adds the menu button/drawer but `packages/client/src/admin/components/shell/AdminShell.tsx:122-123` has no bypass link to the main content. Keyboard users still traverse the full manifest nav before reaching the page. Add a spec-owned `skipToContentLabel` and an anchor/`id="admin-main"` on the content region; this is a non-blocking accessibility follow-up.

### P3-3 — Retired template name still appears in the project spec-driven-ui example

`skills/spec-driven-ui/examples.md:67` still names `admin_users` as the layout template. The old panel and template are retired from the seed, so this example now teaches a dead key. Update the example to `admin_access` (or another current panel) so future agents do not recreate the retired surface.

### P3-4 — Legacy direct API helpers inside catalog components (pre-existing, not introduced by L93)

`packages/client/src/admin/components/team/ScopeAdminForm.tsx:109` calls `fetchTeamMembers` from a registered catalog component, and `TeamMemberDrawer.tsx:76` (nested inside the registered `UsersAdminForm`) calls `fetchTeamUserAccess` via `useCursorPager`. These are unchanged legacy paths and were not added by this diff, but they remain outside the spec-driven-ui rule that registered components use actions/`$state` rather than fetching. Track separately; do not count this lane as having introduced a fetch boundary regression.

## Notes / residual checks owned by the coordinator

- The full verification, build and live walk are not done yet. This review only establishes source/spec conformance and scoped tests.
- On a fresh seed the fr-CA `admin_access` pack block and shell labels are present and the pack parity test passes. Partially translated labels outside the pilot remain fallback English by the existing owner boundary.
- The new admin `LoadAction` (`loadScopeAdmin`) does populate both scope lists and the team roster (`packages/client/src/core/actions/scope.ts:201-215`), so the People tab no longer depends on the retired `listTeamUsers` mount. `listTeamUsers` remains as an unused-by-spec action; it is not a page/spec regression.

**Signed:** review-l93-ui (spec-driven-ui) · 2026-12-25
