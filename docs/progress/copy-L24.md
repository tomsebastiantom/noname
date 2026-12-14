# copy-L24 — spec-driven UI labels for platform/admin panels

**State:** built, scoped gates green, committed on `lane/copy-L24` (no push, no merge)
**Branch / SHA:** `lane/copy-L24` @ base `7815eed4`
**Owns:** the six assigned admin components and their catalog/label/seed/action wiring

## Done

- Evaluated `AudiencesAdmin`, `AuthAppleProviderSection`, `LoginBrandingForm`, `PageTreeAdmin`,
  `PlatformTenantsAdmin`, `SchedulesAdmin` against `.dsh/skills/spec-driven-ui` (flat props, copy from label
  defaults + seed, catalog actions/mount hooks, schema/spec alignment).
- Moved all component copy to flat catalog props backed by `layout-defaults/src/labels.ts` and wired through
  `admin-components.ts` + `specs.ts`; registered mount loads for platform/schedules in the layout spec and moved
  dynamic audience loads to `useMountAction`.
- Moved action result copy/confirmations for platform/schedules into flat props/action params and state codes.
- Added `previewLoginHref` / `pageDocumentsHref` behavior props so link targets come from the layout.
- Did not edit `packages/client/src/lib/no-hardcoded-copy.allow.json`; no new compliance test/ratchet.

## Gates

| Gate | Command | Exit | Counts |
|---|---|---|---|
| Client typecheck | `pnpm --filter @noname/client typecheck` | 0 | clean |
| Catalog typecheck | `pnpm --filter @noname/catalog typecheck` | 0 | clean |
| Layout-defaults typecheck | `pnpm --filter @noname/layout-defaults typecheck` | 0 | clean |
| Targeted vitest | `pnpm exec vitest run packages/client/src/admin/components/audiences/AudiencesAdmin.test.tsx packages/client/src/platform/admin-layout.test.ts packages/client/src/admin/components/auth-settings/avatar-visibility-section.test.tsx packages/catalog/src packages/layout-defaults/src packages/client/src/core/actions/admin-action-schemas.test.ts packages/server/src/label-single-source-guard.test.ts` | 0 | 14 files, 45 tests passed |
| Copy count | `pnpm exec tsx -e "...countCopy()..."` filtered to the six files | 0 | all six `null` (empty) |
| Biome check | `pnpm exec biome check` on all 13 changed source files | 0 | clean |

## Decisions

| Date | Decision | Options considered | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-14 | Action notices/confirm copy | leave strings in action handlers vs pass from flat props | encode notices as codes/data and pass confirmations in action params | keeps user-visible copy in layout labels without changing API endpoints | restore string writes in action handlers |

## Resume here

> Branch from `7815eed4` on `lane/copy-L24`. Next: coordinator reviews/lowers the hardcoded-copy allowlist and merges.
> Re-run the scoped commands in the Gates table.
