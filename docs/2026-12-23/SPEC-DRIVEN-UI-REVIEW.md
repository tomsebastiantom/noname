# Spec-driven UI review — locale admin surfaces

**Review input:** the locale-admin diff (`SiteLocalesForm`, `SiteLocalesForm` catalog registration,
the locale data/action modules, route-editor locale controls, platform Languages disclosure, and the
panel/route seed).
**Standard:** `C:\Workspace\noname\.dsh\skills\spec-driven-ui\SKILL.md`.

## Findings and resolution

### Checklist

1. **New direct fetch in a registered admin component — fixed.** The route list's new enabled-locale
   lookup (`PageEntryAdmin.tsx` `RoutesList`) called `listEnabledContentLocales()` in a `useEffect`.
   It now mounts `loadRoutingLocales`, a registered catalog action that writes
   `/admin/routing/locales/loaded|loading|error`; the component reads that state. The route list's
   filter error and preview availability follow the same state.
2. **Test-only registry type erasure — fixed.** Both component tests now use the production
   `platform/handlers` map instead of a local `{ actions: ... as never }` registry. The production
   handler module's pre-existing catalog seam is unchanged.

### UI/correctness/accessibility

3. **Tenant state race / stale form — fixed.** The loaded state now carries the requested `orgId`
   and the form refuses to render settings for a different org. Load/save/apply share a generation
   guard, and preview has its own guard, so a slow load/preview can no longer overwrite a newer
   tenant. Covered by action tests including a superseded-load race.
4. **Edits during a pending save were discarded — fixed.** All mutating controls (add, remove,
   policy, migration target, review/confirm/cancel) are disabled while any save/preview/apply is
   pending.
5. **409 left the old digest actionable — fixed.** A stale-preview 409 now clears the reviewed
   preview and shows the "review again" notice, so the old confirmation cannot be resubmitted.
6. **Preview could fall back to the wrong URL — fixed.** The route list loads its default locale via
   the routing-locale action and disables preview until it exists; the route editor also requires a
   known default locale before preview. The test covers a `fr-CA` route previewing
   `/fr-ca/about?edit=true`.
7. **Locale-scoped content picker was silent — fixed.** The route editor now says content choices
   are scoped to the route language and explains an empty locale scoped list. The scoped choice is
   documented: entries with no published locale slice are not offered as new choices.
8. **Single-locale content editor lost status and tab semantics — fixed.** The single-locale header
   shows its publication state again, and the content region no longer carries `role="tabpanel"` /
   `aria-labelledby` without a tab.
9. **Accessibility gaps — fixed.** Remove buttons include the locale in their accessible name (and
   the default reason); the add-language error is an `alert` linked by `aria-describedby`; single
   locale labels no longer point at non-labelable text; the platform Languages disclosure has
   `aria-expanded` and `aria-controls` with a matching row id.

## Remaining pre-existing boundary

`PageEntryAdmin` still contains older direct data calls for routes, layouts and content entries.
This change did not migrate those unrelated surfaces; the locale filter/loader introduced by this
feature is action-driven. Copy for the locale surfaces remains in flat props/seeded labels, and no
new editor→admin imports were introduced.

## Live-walk follow-up

The merged stack exposed that the new labels were absent from already-published admin panels: the
platform Languages button had no label and the route editor crashed on the new content-picker
templates. The platform label prop is now optional with a heading fallback, and the registry seed
merges missing string props from the current seed into an existing published panel while keeping
operator values. The combined walk and cleanup are recorded in
`docs/2026-12-23/LIVE-WALK-LOCALE-ROUTING.md`.
