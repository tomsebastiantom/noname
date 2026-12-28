# Admin page chrome ownership — one heading per panel

**Status:** implemented and verified. **Date:** 2026-12-28. **Implementation:** `73ffe4af` on `main`.
**Scope:** admin page-level components, their label-parity tests, and the dead FormsAdmin fallback
title props.

## Problem

`/admin/settings/auth` showed **Auth settings** and its description twice: once in the shell page header
and again in the Auth settings card. `/admin/settings/ai` repeated **AI & LLM** the same way. The audit
found the same duplicate heading/description on 18 more visible admin pages and on the hidden agent
pages: Forms, Workflows, Orders, Languages, Site domain, Audiences, Feature flags, Session replay,
Traces, Review queue, Create with AI, Agent run, Platform tenancy, Onboarding, Platform LLM, Platform
admin routes, Admin fallback language, and the no-access fallback.

## Root cause

`AdminShell` renders the panel's page chrome from the first titled element in the panel spec
(`mergeAdminShellWithPanelChrome` -> `panelChromeFromSpec`, `packages/client/src/platform/admin-layout.ts`).
That contract says the panel spec owns the copy and the shell renders the single heading, so panel
components do not carry a page header. The page-level components had drifted from it: each still
rendered its own `props.title` / `props.description` as an `h1`, `CardTitle`, or card header, so the same
copy appeared once as chrome and once as content.

The drift survived because the label-parity tests treated `title` and `description` as component labels
that must be referenced by the component source. The only way to satisfy that test was to render the
chrome copy again. The contract now records that these two props are shell-owned for page-level
components, not component labels.

## Decision

- Keep the existing single owner: the panel spec owns page copy and `AdminShell` renders it once.
- Page-level components render only their own content. Section components inside a page (tabs, cards
  under a page, the "Login appearance" card on Auth settings) keep their own headings because they are
  not page chrome.
- Keep `title` / `description` as flat spec props so the seed and manifest still carry the page copy;
  the shell reads them, the page component does not render them.
- Delete the now-dead `FormsAdmin` `panelTitleFallback` / `panelDescriptionFallback` props from the
  catalog schema and label table instead of carrying an old fallback path. No compatibility shim is
  added: this is pre-prod and the current spec is the only supported shape.

## Alternatives rejected

| Option | Why not |
|---|---|
| Keep the component header and suppress the shell header when the component renders one | Violates the single-owner contract and would need a magic flag/context; every future component could reintroduce the split. |
| Remove `title`/`description` from the catalog schema | The panel spec still needs them for `panelChromeFromSpec`; removing them breaks spec validation and the manifest copy. |
| Deduplicate at runtime (match text and hide the second heading) | Hides the defect instead of fixing its owner, and would also hide legitimate repeated words. |
| Keep the FormsAdmin fallback props | Dead pre-prod compatibility surface; the user explicitly does not support legacy or backward-compatibility layers. |

## Precedent

This continues the repo's existing CLI-10 decision (page copy is a layout-document concern, rendered by
the shell) and admin UX finding UX-GEN-06 (page widths and titles need one shared frame; some panels
duplicated the shell title inside a card). OSS admin consoles such as React-Admin, AdminJS and Payload
likewise keep the page title at the view/route layer rather than in each form widget.

## Changes

- Removed the duplicate title/description render from the page-chrome components listed above, and
  adjusted card padding where the removed header was the card's top padding.
- Kept every section heading (Login appearance, Integration tabs, Account cards, Access tabs, Schedules,
  etc.).
- Added `packages/client/src/admin/page-chrome-ownership.test.ts`: derives the first titled element of
  every admin panel spec, maps it to its component source, and fails if that source renders the
  shell-owned title/description again or if a new page component is not mapped.
- Updated the three label-parity tests to exclude the two shell-owned props for page-chrome components.
- Updated existing tests that used to assert the component's duplicate title to assert the title is not
  rendered, while keeping their real coverage (localized labels, section content, actions).

## Tests and live gate

- New ownership test fails on the parent: 20 parent source files render a direct page-chrome title or
  description (verified by reading `HEAD:<path>` through the same matcher); it passes on the change.
- `bun --no-env-file test ...` on the affected suites: green after updating the parity tests.
- Full `bun run verify`, typecheck and live walk evidence are recorded in
  `docs/progress/lead-admin-page-chrome.md`.
