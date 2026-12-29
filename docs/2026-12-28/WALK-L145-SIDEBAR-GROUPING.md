# Walk — UX-GEN-03 owner-approved sidebar grouping

**Row:** `UX-GEN-03` (L145 partial; only UX-GEN-03 implemented here).
**Walk:** `W-20261228-004` / `WS-20261228-004` — **PASSED**.
**Commit:** `a0fdd487` (coordinator direct change; no worker agent).
**Stack:** `a0fdd487` · generation 13 · fresh reset actually run
(`bun run env reset --yes`) at `a0fdd487` — 31 panels / 42 platform routes; both navigation menus
and both admin language packs seeded.
**Browser:** Playwright headless Chrome fallback (DSH sidebar browser tools not exposed in this
session).
**Owner confirmation:** the owner confirmed the 2026-12-26 IA grouping on 2026-12-28.

## Results

- UI sidebar (English, 1440 px): primary work **Dashboard, Routes, Content, Forms, Workflows,
  Layouts, Orders** flies flat; group heading **AI** with AI & LLM + Agents; **TARGETING** with
  Audiences + Feature flags; **OBSERVABILITY** with Analytics + Session replay + Traces;
  **SETTINGS** with Auth settings, Languages, Site domain, Integrations, Access. No Account group
  and no Platform group. Account appears once in the profile menu as `My account`.
- Manifest `navigation.menus[admin.sidebar]` (tenant admin, 35 routes): group order
  `primary (unlabelled) → AI → Targeting → Observability → Settings`; children:
  - primary: `home, routes, content, forms, workflows, layout, orders`
  - AI: `ai-llm, agents`
  - Targeting: `audiences, flags`
  - Observability: `analytics, replay, traces`
  - Settings: `auth, languages, domain, integrations, access`
  - Platform group pruned; no account node anywhere in the sidebar.
- `admin.profile`: `account` → `My account` only.
- **fr-CA:** switching the admin display language to fr-CA gave group labels **IA**, **Ciblage**,
  **Observabilité**, **Paramètres** and profile **Mon compte**; visual sidebar shows CIBLAGE with
  Audiences + Indicateurs de fonctionnalité, OBSERVABILITÉ with Analytique / Relecture de session /
  Traces, PARAMÈTRES with the settings links. Display language restored to platform default.
- No page errors or console errors during the check.
- No routes, permissions or schema were changed by this update; all existing node ids and route
  targets are preserved. Focused seed evidence: 33 pass / 0 fail, platform 84 pass / 0 fail,
  parent-red 3 fail / 30 pass (old seed vs new assertions), seeding typecheck/lint/format green.
- Full `bun run verify` / `bun run build` were **not** run for this small solo commit by owner
  direction to batch full gates at wave boundaries; this merged head remains to be covered by the
  next wave gate/closure.

## Evidence

`l145-sidebar-grouping-en.png`, `l145-sidebar-grouping-profile.png`,
`l145-sidebar-grouping-fr-ca.png`; session output
`.dsh/scratch/2026-12-26-admin-ux-rollout/l145-grouping-walk.out`.

## Remaining in L145

`UX-GEN-04` (Routes/Layouts/Content one-sentence mental-model headers/cross-links) and
`UX-GEN-06` (shared page frame/width) are still open and were not started by this small change.
