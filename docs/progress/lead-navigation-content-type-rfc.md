# lead-navigation-content-type-rfc — RFC for explicit admin/site navigation menus

**State:** complete — RFC written and README-linked; no product code changed
**Branch / SHA:** main @ `dc5a9587`; working tree docs only (not yet committed)
**Wave:** admin-ux rollout follow-up (owner request 2026-12-28)
**Owns:** `docs/2026-12-28/RFC-ADMIN-NAVIGATION-MENUS-AS-CONTENT.md`, `docs/README-2026-12.md`, this ledger
**Updated:** 2026-12-28T09:45:00-05:00

## Done

- Read the owner's direction and the existing `ADMIN-NAVIGATION-MODELS-OSS.md` primary-source survey,
  `ADMIN-ROUTE-PROFILE-MENU.md` interim account change, and the approved
  `2026-12-17/RFC-PLATFORM-ADMIN-PANELS-AND-ROUTES.md`.
- Checked the repo's existing platform-seeded content types (`auth_provider`, `notification_email`,
  `editor_prefs`, `product`) and the content-type write/validation seam.
- Wrote the RFC choosing an ordinary `navigation_menu` content type in the platform org for admin
  menus (`admin.sidebar`, `admin.profile`), with the same schema reusable later by tenant orgs for
  content/site menus. It removes route `nav`/`profileMenu`/`section`/`order`/`icon` rather than adding
  a placement enum, system flag or reserved admin-navigation document family.
- Documented the manifest projection, link target model, labels, extension conversion, anti-lockout,
  phases, alternatives, risks and acceptance criteria.
- Added the README entry.
- Clarified the content-type boundary after review: navigation types are ordinary per-owner content
  types; they must not enter `DOCUMENT_TYPE_RULES`/`PLATFORM_DOCUMENT_TYPES` (that would bypass
  schema/locale validation and force singleton semantics). The shared navigation validator is a
  content-type capability/field validator used by writes/projection, and tenants/domains can add
  their own navigation content types, schemas and extra fields while keeping the shared menu tree
  contract.

## Decisions recorded in the RFC

- **Storage:** ordinary content type `navigation_menu` in the platform org for admin menus; platform
  org owns one entry per menu, not per-tenant copies.
- **Routes:** remain the page/resolution/permission/extension authority; navigation fields removed.
- **Projection:** route projection first, then link filtering, recursive empty-group pruning, admin
  language-pack application after projection; malformed trees fail typed.
- **Extensions:** contribute routes/panels and menu entries separately; platform seed writes the
  menu entries.
- **Phases:** Phase 1 admin cutover (seed + manifest + client), Phase 2 guarded navigation editor,
  Phase 3 tenant content/site menus.

## Open points for owner/implementation

- Confirm Phase 1 is seed-owned only (no navigation editor yet) and Phase 2 adds operator editing.
- Confirm the platform-org `navigation_menu` content type is acceptable under the approved platform
  admin RFC's platform-only content allowance (it is not tenant route/layout reuse).
- Confirm the admin navigation write guard/permission in Phase 2 (`platform:admin_routes_manage`)
  and whether the generic content API should still expose the platform-org navigation type.

## Gates

| Gate | Command | Exit | Counts |
|---|---|---|---|
| Docs changed | `git diff --check -- docs/2026-12-28/RFC-ADMIN-NAVIGATION-MENUS-AS-CONTENT.md docs/README-2026-12.md docs/progress/lead-navigation-content-type-rfc.md` | pending | — |
| Product code | not changed | n/a | n/a |

## Resume here

**Next action:** owner review of the RFC; if approved, start Phase 1 as its own lane (contracts →
seed/content-type → manifest projection → client → tests/live walk) with a clean reset+seed.
**Command:** `bun run dev:stack` / `bun run seed:admin-registry` as the implementation plan requires;
**SHA to start from:** `dc5a9587`.
