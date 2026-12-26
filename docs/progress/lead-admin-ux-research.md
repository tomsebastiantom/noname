# lead-admin-ux-research — admin UX research, issue register and AI-native top-bar proposal

**State:** complete — docs-only research set committed; no product code changed
**Branch / SHA:** main @ `b61611b1` (review-fix commit, pushed; first docs commit `cbc9b455`);
source-read baseline was `91a362dde598cb97f6096f428301fba6714b4655`
**Wave:** docs-only UX research (no product code)
**Owns:** `docs/2026-12-25/ADMIN-UX-*.md`, this ledger
**Updated:** 2026-12-25T23:55:00-05:00

## Done

- Read the operating contract, `CONTEXT.md`, the admin registry seed data (all tenant and platform
  menu items), the admin shell, the admin manifest/nav projection, and the main admin panel components.
- Read the prior admin-overview, content, workflow, access, AI-settings, locale, session-replay and
  my-account UX decisions so this research extends them rather than reopening settled choices.
- Fetched primary-source product documentation for the top bar/inbox/profile pattern (GitHub, Linear,
  Notion, Vercel, Sentry, Novu), command palettes (GitHub, Linear), and the per-surface precedents
  (Strapi, Formbricks, Medusa, Keycloak, PostHog, Unleash, Grafana Tempo, Coolify, n8n, GitLab,
  WordPress, Coolify, PostHog session replay and the existing AI/LLM research).
- Established the evidence baseline: source-read on `91a362dd`; no live browser capture (the local
  surface returned 401 and no credential was requested).
- Wrote the complete set: index, top-bar/inbox/profile proposal, 137-ID issue register (17 P1
  detailed; P2/P3 indexed by surface), three area documents and the AI-native patterns document.
- Added the seven entries to `docs/README-2026-12.md`; no application, seed, contract, permission or
  test file was touched.
- Committed the set as `cbc9b455` (`docs(ux): research admin surfaces, top-bar inbox and AI-native
  patterns`); only docs and the progress ledger are in the commit.
- Independent source-read review (`admin-ux-review`) ran after the first commit. Fixed: Workflows
  now lists the actual three tabs; the AI console is five tabs (Providers, API keys, Models,
  Policy, Usage) in both the index and settings doc; content author/editor attribution was removed
  from the P3 proposal and entry history is marked as reopening content D6 (R3); the inbox/prefs
  moves are marked as reopenings R1/R2; the shell-spec `account` evidence now cites
  `layout-defaults/src/specs.ts` rather than the manifest; the dashboard attention list no longer
  claims form submissions; the replay search/date URL gap is recorded; platform My account is
  grouped under Account; non-boolean flags are described as lacking a write control, not hidden.
  The reviewer's "138 IDs" count was checked against the documents: 137 unique IDs (17 P1 + 120
  P2/P3); no ID was added or removed.

## In flight

- Nothing. The docs set and review fixes are committed and pushed; no implementation is started.
  This ledger's final status update is the only pending docs commit.

## Decisions

| Date | Decision | Options considered (incl. OSS precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-25 | Deliverable shape | one mega-doc vs per-area docs + a register | **index + issue register + top-bar deep dive + 3 area docs + AI-native patterns** | Each menu item gets a durable section; the register is the single triage view; the top-bar proposal needs room for states and API gaps | delete the docs set; no code impact |
| 2026-12-25 | Evidence standard | live screenshots vs source-read | **explicit source-read baseline; no screenshot claims** | The user asked for research, not a code walk; pretending a live capture would violate the evidence rule | none |
| 2026-12-25 | Top-bar IA | sidebar-only vs global utility bar | **one global top bar inside the admin shell** with command/search, notifications, profile; no per-panel copy | GitHub/Linear/Notion/Vercel converge on a single utility bar; it ends the current split between the dashboard feed, the integrations inbox tab and the storefront account inbox | keep the sidebar; the bar is additive |
| 2026-12-25 | Issue severity | engineering P0-P2 vs UX priority | **UX priority P1-P3 (not an incident severity)** | These are recommendations, not live incidents; P1 means it blocks the primary job or loses trust | none |
| 2026-12-25 | Register shape | 137 detailed rows vs P1 detail + P2/P3 index | **P1 detail; P2/P3 index by surface, all 137 IDs present** | Keeps the triage page readable; every ID has its full finding and evidence in an area document | delete/replace the register; no code impact |

## Gates

| Gate | Command | Exit | Counts |
|---|---|---|---|
| Internal markdown links | `node .dsh/scratch/check-admin-ux-links.mjs` (scratch helper, not committed) | 0 | 7 files checked, 0 broken (after review fixes) |
| External source URLs | `node .dsh/scratch/check-admin-ux-urls.mjs` | 0 | 57 unique URLs, 0 failures (after review fixes) |
| Markdown table columns | `node .dsh/scratch/check-admin-ux-tables.mjs` | 0 | 7 files, 0 errors |
| README additions resolve | `node .dsh/scratch/check-admin-ux-readme.mjs` | 0 | 7 new links, 0 errors |
| Whitespace/conflict check | `git diff --check -- docs/2026-12-25/ADMIN-UX-*.md docs/progress/lead-admin-ux-research.md docs/README-2026-12.md` | 0 | no output |
| ID coverage | scratch regex comparison over the 7 docs + register | 0 | all 137, register 137, 0 missing/extra |
| Push | `git push origin main` | 0 | `402fe9be..b61611b1`; HEAD == origin/main at push time |
| Repo docs site | not run — this set is outside `apps/docs/docs` | n/a | n/a |
| Code tests / `pnpm verify` / build / live walk | not run — docs only, no code/contracts/seed changed | n/a | n/a |

## Evidence

- Admin route inventory: `packages/seeding/src/profiles/platform/admin-registry-seed-data.ts` (tenant
  and platform routes, sections, order, nav flags).
- Shell gap: `packages/client/src/admin/components/shell/AdminShell.tsx` has a mobile bar only; the
  desktop shell has no top utility row.
- Inbox fragmentation: `AdminHome` notification section links to `/account/notifications`;
  `adminIntegrationsSpec` exposes an "In-app inbox" tab; the same inbox API is served by
  `packages/server/src/domains/notifications/http/api.ts`.
- Notification transport already exists: unread-count, list, mark-one, mark-all and SSE
  (`packages/server/src/domains/notifications/delivery/in-app.ts` broadcasts on
  `userTopic(orgId, userId)`).
- Command palette and AI entry points are absent from the shell (source read).
- Per-surface current state and gaps: cited inline in the issue register and area docs.
- Deliverables: `docs/2026-12-25/ADMIN-UX-RESEARCH.md`,
  `ADMIN-UX-TOP-BAR-INBOX-PROFILE.md`, `ADMIN-UX-ISSUE-REGISTER.md`,
  `ADMIN-UX-AI-NATIVE-PATTERNS.md`, and the three `ADMIN-UX-AREA-*.md` files.
- 137 unique IDs are shared across the documents; the issue register covers every ID (verified
  by a scratch comparison: 137 in, 137 in the register, 0 missing, 0 extra).
- Independent review corrected factual overclaims and marked the three accepted-decision
  reopenings; the full corrections list is in the Done section above.
- Review evidence: `admin-ux-review` returned 11 items; 10 factual/scope corrections were applied,
  and the one count disagreement ("138") was resolved by re-enumerating the documents: 137 unique
  IDs (17 P1 + 120 P2/P3).

## Blockers

- none.

## Resume here

> The research set is complete. For implementation, take one P1 from
> [ADMIN-UX-RESEARCH.md §5](../2026-12-25/ADMIN-UX-RESEARCH.md) and the matching P1 row in
> `ADMIN-UX-ISSUE-REGISTER.md`; the source-read baseline is `91a362dd`. Start with the shell bar
> (P1 #1) or Layouts (P1 #2) only after an owner chooses the lane. Read the area document for the
> accepted decisions and evidence before changing code. Re-run the three scratch link checks if the
> docs move; they are not committed.
