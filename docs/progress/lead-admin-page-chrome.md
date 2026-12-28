# lead-admin-page-chrome — remove duplicated admin page headings

**State:** complete — implemented in `73ffe4af`; full verify green; this ledger is the follow-up docs commit
**Branch / SHA:** `main @ 73ffe4af` (base `5859d58a`)
**Wave:** direct owner defect report
**Owns:** admin page-chrome components, their label-parity tests, the page-chrome ownership test,
`docs/2026-12-28/ADMIN-PAGE-CHROME-OWNERSHIP.md`, this ledger
**Updated:** 2026-12-28T08:55:00-05:00

## Root cause

`AdminShell` renders page chrome from the first titled element of the panel spec
(`packages/client/src/platform/admin-layout.ts` `panelChromeFromSpec`). The contract says panel
components do not carry a page header, but page-level components rendered `props.title` and
`props.description` again in their own `h1` / `CardTitle` / card header. The label-parity tests had
been holding the duplicate in place: they required every schema key, including `title` and
`description`, to be referenced in the component source.

The full audit found the same duplicate heading/description on Auth settings, AI & LLM, Forms,
Workflows, Orders, Languages, Site domain, Audiences, Feature flags, Session replay, Traces, Review
queue, Create with AI, Agent run, Platform tenancy, Onboarding, Platform LLM, Admin panels & routes,
Admin fallback language, and the no-access fallback.

## Done

- Removed the duplicate page chrome render from the 20 page-level components and adjusted card
  padding where the removed header was the card's top padding. Section headings inside pages stay
  (Login appearance, Integrations tabs, Account cards, Access tabs, Schedules, etc.).
- Deleted the now-dead `FormsAdmin` `panelTitleFallback` / `panelDescriptionFallback` schema and
  label props; no legacy/backward-compatibility shim was added.
- Added `packages/client/src/admin/page-chrome-ownership.test.ts`: derives the first titled element
  from every admin panel spec, maps it to the component source, and fails if it renders the
  shell-owned title/description again or if a new page component is not mapped.
- Updated the three label-parity tests to exclude shell-owned `title`/`description` for page-chrome
  components, and updated tests that asserted the duplicate title to assert it is absent while
  retaining the existing localized-label/action coverage.

## Decisions

| Date | Decision | Options considered (incl. OSS precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-28 | One page heading per admin page | Keep component header + hide shell header; remove chrome props from schema; runtime DOM dedupe; keep FormsAdmin fallbacks. OSS admin consoles (React-Admin/AdminJS/Payload) keep page titles at the view/route layer. Repo precedent: CLI-10 and UX-GEN-06. | Shell remains the only renderer; page-level components never render chrome; section components keep their headings; delete dead FormsAdmin fallbacks. | Fixes the owner contract with the least surface; no implicit context or compatibility layer; a static guard prevents recurrence. | Restore the removed title blocks from the parent commit; no data or wire migration was involved. |

## Gates

| Gate | Command | Exit | Counts |
|---|---|---|---|
| Full verify | `bun run verify` | 0 | 9257 pass / 159 skip / 0 fail; 9416 tests / 1244 files; all package typechecks included |
| Targeted typecheck | `bun run --filter @noname/catalog typecheck`; `... @noname/layout-defaults`; `... @noname/extensions`; `... @noname/client` | 0 | catalog 96, layout-defaults 131, extensions 153, client 818 files |
| Updated/affected suites | `bun --no-env-file test --timeout=15000 ...` | 0 | 98 pass across 6 files; parity/encoding rerun 29 pass across 4 files |
| Parent-failing proof | same matcher over `git show HEAD:<source>` | — | 20/32 parent source files render a direct page-chrome title/description; 0 on the change |

## Evidence

- Live DSH sidebar browser, `admin@zitadel.localhost` on `http://yogastore.localhost:5173`:
  `/admin/settings/auth` shows **Auth settings** / "Configure sign-in methods, MFA/avatar policy and
  the login page appearance." once (title-count 1, description-count 1); `/admin/settings/ai` shows
  **AI & LLM** once. The rest of the tenant admin walk at 08:14-08:24: Dashboard, Routes, Content
  entries, Forms, Workflows, Layouts, Orders, Languages, Site domain, Integrations, Access, Audiences,
  Agents, Analytics, Feature flags, Session replay, Traces, My account, Agent policy, Review queue,
  Create with AI, and Agent run each had exactly one page heading and one page description.
- Hidden agent routes now load: `/admin/settings/agents/review` -> **Review queue**;
  `/admin/agents/create` -> **Create with AI**; `/admin/agents/runs/nonexistent-run` -> **Agent run**
  error state with one heading. An earlier "No spec found" transient on the first two was resolved by
  the concurrent registry seed/restart and did not reproduce.
- Sidebar currently has 19 unique `/admin` destinations and no `/admin/settings/account` (the
  profile-menu route-placement work); no duplicate nav hrefs were present.
- Screenshot capture was not available: the DSH window was covered (`screenshot` refused with
  "window is covered"); evidence is the sidebar-browser rendered text and URL above.
- Platform console pages (`/admin/platform*`) were not live-walked because the tenant admin is
  refused the platform surface; their components are covered by the ownership/parity tests and the
  `PlatformTenantsAdmin`, `PlatformAdminFallbackForm`, `PlatformLlmAdmin`, `PlatformTenantOnboarding`,
  and `AdminRoutesManager` suites.

## Blockers

None for the fix. Platform-console live evidence would need a platform_operator session.

## Resume here

> This round is implemented and verified on `main` at `73ffe4af` (from base `5859d58a`). No code work
> remains. The command to re-run the proof is
> `bun --no-env-file test --timeout=15000 packages/client/src/admin/page-chrome-ownership.test.ts`
> and then the live DSH sidebar walk on `/admin/settings/auth` and `/admin/settings/ai`.
