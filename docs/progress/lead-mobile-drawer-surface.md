# lead-mobile-drawer-surface — opaque mobile admin navigation drawer

**State:** fixing — code, test and live check done; dual review pending
**Branch / SHA:** `main` @ `928028ad` (edge fix forked in the working tree)
**Wave:** direct owner defect report (admin shell mobile chrome)
**Owns:** `packages/client/src/admin/components/shell/AdminShell.tsx`,
`packages/client/src/admin/components/shell/AdminShell.test.tsx`, this ledger
**Updated:** 2026-12-28T07:45:00-05:00

## Root cause

`AdminShell` renders the mobile drawer as a floating `div`
(`packages/client/src/admin/components/shell/AdminShell.tsx:155`) with no background, and reuses
`AdminNav`. `AdminNav`'s root `<aside>` carries `bg-muted/30`
(`packages/client/src/admin/components/shell/AdminNav.tsx:269`) — a 30%-opaque muted tint that is
correct on the desktop docked sidebar because an opaque `bg-background` shell sits underneath it. In
the mobile drawer there is no opaque parent: the tint composites directly over the dimmed page and
backdrop, so the navigation links overlap the page's text and the drawer reads as transparent.

This exists because the L118 shell chrome reused `AdminNav` for both docked and floating use and
parameterised only its width (`props.className ?? "w-56"`), not the surface. The editor's narrow
floating panels already set the missing rule: a floating panel must carry its own opaque background
so the docked tint cannot bleed through (`packages/client/src/editor/components/shell/editor-layout.css`
`@media (max-width: 899px) .editor-layout-panel--side { background: hsl(var(--background)); }`).

## Fix

Give the floating mobile drawer container its own opaque surface: add `bg-background` to the
`role="dialog"` drawer wrapper. The docked `AdminNav` tint stays unchanged and now composites over an
opaque surface in both contexts. The hamburger (`Open navigation`) already opens this drawer; no new
trigger or navigation path was added.

Test: `AdminShell.test.tsx` — *gives the mobile navigation drawer an opaque surface so page content
cannot show through*. On the parent (`928028ad` + test only) it failed at
`expect(dialog?.classList.contains("bg-background")).toBe(true)`; after the fix the file is 9/9.

## Done

- Reproduced live at 375 px with Playwright as `admin@zitadel.localhost` on
  `http://yogastore.localhost:5173/admin`: before the fix the open drawer showed the page's
  "Create with AI" card through the navigation links; after the fix the drawer is opaque and the page
  only shows behind the dimmed close backdrop.
- Added the red-on-parent unit test above and the one-line fix in `AdminShell.tsx`.
- Gates: `bun test packages/client/src/admin/components/shell/AdminShell.test.tsx` 9/9; workspace
  `bun run typecheck` exit 0; `bun run check:contracts` exit 0 (447 routes / 424 responders / 353
  validated); `bun run lint` exit 0 (3078 files); `bun run format:check` exit 0 (3148 files).

## In flight

- Dual review (Standards + Spec) of the commit; then push.
- The shared `main` working tree concurrently contains another writer's `accountLink` changes in
  `AdminShell.tsx`, `AdminTopBar.tsx`, `admin-manifest.ts`, `use-app-page-loader.ts` and seeding.
  They are not ours; stage only this round's test, one-line wrapper change and ledger blob.

## Next

1. Commit the staged code/test/ledger, run the two reviews pinned to that commit, fix findings if any.
2. Push to `origin/main`, verify `HEAD == origin/main`.
3. Re-run the live 375 px check on the merged SHA if the pushed history changed.

## Decisions

| Date | Decision | Options considered (incl. OSS precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-28 | Where to give the mobile drawer an opaque surface | (a) add `bg-background` to floating wrapper; (b) add a `surface` prop to `AdminNav` and pass an opaque class; (c) make `AdminNav` opaque everywhere | (a) | The tint is intentional for a docked sidebar; only the floating container lacks a surface. Matches the editor's narrow floating-panel rule and keeps `AdminNav`'s contract unchanged. (b) adds an API for one caller; (c) changes the desktop look. | Remove `bg-background` from the drawer wrapper; revert the test. |

## Gates

| Gate | Command | Exit | Counts |
|---|---|---|---|
| Focused test (parent, test only) | `bun test packages/client/src/admin/components/shell/AdminShell.test.tsx` | 1 | 8 pass / 1 fail (new test) |
| Focused test (fix) | same | 0 | 9 pass / 0 fail |
| Typecheck | `bun run typecheck` | 0 | all packages, client 817 files |
| Contracts | `bun run check:contracts` | 0 | 447 routes / 424 responders / 353 validated |
| Lint | `bun run lint` | 0 | 3078 files, no problems |
| Format | `bun run format:check` | 0 | 3148 files formatted |
| Live 375 px | Playwright context, `admin@zitadel.localhost`, `/admin` | 0 | drawer 288x812, opaque background, screenshot |

## Evidence

- Before: `.dsh/scratch/mobile-admin-drawer.png` (pre-fix screenshot) showed page text through the
  navigation; after: `.dsh/scratch/mobile-admin-drawer.png` (post-fix) shows an opaque drawer.
- Script: `.dsh/scratch/mobile-sidebar-probe.mjs` (375x812, signs in, opens `Open navigation`).
- `docs/2026-12-26/WALK-ADMIN-SHELL-UX.md` proves the drawer's links/icons/width but never asserted
  its surface opacity; this round adds that assertion.

## Blockers

- none.

## Resume here

> Start from this commit on `main`. The fix and test are `AdminShell.tsx` (drawer wrapper
> `bg-background`) and `AdminShell.test.tsx` (opaque-surface test). Collect the dual review, push,
> verify `HEAD == origin/main`, and re-check the 375 px drawer after any merged change.
