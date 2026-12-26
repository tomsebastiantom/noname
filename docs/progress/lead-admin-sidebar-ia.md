# lead-admin-sidebar-ia — revised admin sidebar grouping from OSS precedent

**State:** complete — docs-only follow-up written and checked; no product code changed
**Branch / SHA:** main @ `4be46243` (parent `199074a4`); source-read baseline `199074a4`
**Wave:** docs-only UX research (no product code)
**Owns:** `docs/2026-12-26/ADMIN-SIDEBAR-IA-OSS-PRECEDENT.md`, the UX-GEN-03 row and issue-register
cross-link in the 2026-12-25 set, the `README-2026-12` entry, this ledger
**Updated:** 2026-12-26T16:43:00-05:00

## Done

- Re-read the current seeded admin sections/orders and the first-label rule in `AdminNav` /
  `adminNavSections`.
- Fetched primary-source navigation documentation from Medusa (main/settings split, profile quick
  actions, search/notifications), Directus (top-level modules and module bar), Cal.com (flat
  primary nav; settings groups and empty-group permission behavior), PostHog (product categories,
  settings, customization), GitLab (context sidebar, separate Admin area, lifecycle groups),
  Grafana (navigation sections/Administration) and WordPress (flat domain menus).
- Wrote the revised research and rule: flat primary work list; domain groups AI, Targeting,
  Observability; Settings last as cross-cutting config; Account in the profile menu; Platform as a
  separate console; no new nav levels.
- Marked the old UX-GEN-03 grouping proposal superseded and linked the follow-up from the
  issue-register index.
- Ran the link, external-URL, table, ID-coverage and whitespace checks; all green.
- Committed as `4be46243` (`docs(ux): revise admin sidebar grouping from OSS precedent`) and pushed;
  `git push origin main` moved `199074a4..4be46243`, and HEAD == origin/main immediately after.

## In flight

- Nothing; this ledger update is the only pending docs commit.

## Decisions

| Date | Decision | Options considered (incl. OSS precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-26 | Replace Authoring/Operations groups | phase groups vs domain/object groups | **Domain/object groups; flat primary work list** | Most OSS products with multiple domains use flat work areas and domain labels (Medusa, Cal.com, Directus, PostHog, WordPress). GitLab's phase groups work because its users share one DevSecOps lifecycle. | keep old row; no product impact |
| 2026-12-26 | Settings placement | middle group vs bottom/separate mode | **bottom group now; a separate settings context later** | Medusa's settings item opens a separate sidebar; Grafana/ClickHouse-style Administration is separate; WordPress puts Settings at the end. Current seed order (100) makes Settings render before AI (170) and Observability (200). | keep current order if not adopted |
| 2026-12-26 | AI grouping | keep AI with AI & LLM + Agents vs split config/work | **keep AI as a product domain** | A product domain owns its own configuration; this preserves the accepted 2026-12-25 AI settings IA. The original blanket "settings vs work" rule was too crude. | revisit if Settings becomes a pure config mode |
| 2026-12-26 | Flags home | keep in Observability vs Targeting vs top-level | **Targeting (Audiences + Feature flags)** | Flags are a targeting/release control, not observation. PostHog files flags under Product engineering, not Analytics/Monitoring. | if users reject "Targeting", test "Audience & flags" |
| 2026-12-26 | Unlabelled first section | add a visible "Authoring" label vs keep it unlabelled | **keep it unlabelled as the primary work list** | Medusa/Cal.com/WordPress primary navs are flat/list-like; the shell already hides the first label. Rename the internal `Navigation` key to `Primary`, not the visible UI. | add a label only as a separate design decision |

## Gates

| Gate | Command | Exit | Counts |
|---|---|---|---|
| Internal links | `node .dsh/scratch/check-admin-sidebar-ia.mjs` | 0 | changed docs + new doc + README + ledger: 0 broken |
| External URLs | same checker | 0 | 14 cited URLs in the new doc, 0 failures |
| Markdown tables | same checker | 0 | 2026-12-25 set + new doc: 0 column errors |
| ID coverage | scratch regex comparison | 0 | 137 IDs, register 137, 0 missing/extra |
| Old-set links/URLs | previous `check-admin-ux-links.mjs` / `check-admin-ux-urls.mjs` | 0 | 7 files / 57 URLs, 0 failures |
| Whitespace | `git diff --check -- ...` | 0 | no output |
| Push | `git push origin main` | 0 | `199074a4..4be46243`; HEAD == origin/main at push time |
| Code tests / build / live walk | not run — docs only | n/a | n/a |

## Evidence

- Current sections/order: `packages/seeding/src/profiles/platform/admin-registry-seed-data.ts`
  (Navigation 10–70, Settings 100–160, AI 170–184, Observability 200–230, Account 300).
- First-label hidden: `packages/client/src/admin/components/shell/AdminNav.tsx:207-208`; group order
  derived from min route order: `packages/client/src/platform/admin-manifest.ts:349-393`.
- Primary-source pages are listed in the new document's Sources section.
- Follow-up doc: `docs/2026-12-26/ADMIN-SIDEBAR-IA-OSS-PRECEDENT.md`.
- No product code changed.

## Blockers

- none.

## Resume here

> The revised sidebar IA is documented, checked and committed. For implementation, use the mapping
> and validation section in
> `docs/2026-12-26/ADMIN-SIDEBAR-IA-OSS-PRECEDENT.md` and keep the main nav at one level. Do not
> migrate data or change route URLs for a label/order change.
