# Remaining admin UX lanes — G4 and G6–G10

**Status:** working plan for the remaining rows after RFC Phase 1 completion. Drafted while L142 was still building; L142 has since merged as `d44dea80` and its final walk passed. Lane IDs L145–L168 are proposed candidates; only **L134** is dispatched at the time of this copy. Owner decisions D-1/D-2/D-3 remain open.

**Date:** 2026-12-28 (analysis only; no product code or main-worktree files changed).
**Run:** `2026-12-26-admin-ux-rollout`.
**Inputs read:** `docs/2026-12-25/ADMIN-UX-ISSUE-REGISTER.md`, the three area documents it indexes,
`docs/2026-12-26/ADMIN-UX-ROLLOUT-PLAN.md`, `docs/2026-12-28/ADMIN-NAVIGATION-RFC-LANES.md`,
`docs/progress/coordinator.md`, `.dsh/runs/2026-12-26-admin-ux-rollout/state.json`, and the code at
`origin/main`.

> **Baseline correction.** The handoff says "main (L118–L144 merged)". At planning time
> `origin/main` is `c0674c98` (docs only); the latest merge is L141 `21b63d79`. There is **no
> `l142-merged` tag** and `lane/L142-navigation-legacy-removal` is still at `21b63d79`
> (`git worktree list` shows L64 on that branch; the run state says L142 `building`). L142's legacy
> removal and its required fresh reset + final walk are still owed. This plan assumes L142 merges
> first, and every lane below starts from the L142 head. Do not start L134 or a P2 lane on the
> current main as though L142 were in it.

## 1. Row inventory

The register's header says 137 IDs (17 P1 + 120 P2/P3). The actual distinct IDs in the file are
**138**, because `UX-PLATFORM-LLM-01` contains two hyphenated segments and is skipped by the
`UX-[A-Z]+-\d+` regex used by the earlier 137-ID coverage check. The P2/P3 index contains **121**
IDs (including `UX-GEN-02`, `UX-GEN-05` and `UX-PLATFORM-LLM-01`); 17 P1 + 121 P2/P3 = 138.
`UX-GEN-05` is in the P2/P3 index although the research table called it P1 and L130 treated it as P1.

| Set | Listed | Closed by merged work | Remains |
|---|---:|---:|---:|
| P1 | 17 | 14 | 3 |
| P2/P3 | 121 | 2 | 119 |
| **Total** | **138** | **16** | **122** |

### Closed P1 rows (14)

- `UX-GEN-01` — L118 top bar (previous run, merged).
- `UX-HOME-03`, `UX-INT-01`, `UX-ACCOUNT-01`, `UX-GEN-05` — L130 `3d0d34cf`.
- `UX-FORM-01`, `UX-LAYOUT-01`, `UX-LAYOUT-02` — L132 `9038f216`.
- `UX-ORDER-01` — L131 `9cf77d16` plus L138 `b17289c1` (refund reachability).
- `UX-DOMAIN-01` — L131.
- `UX-FLAG-01`, `UX-FLAG-03` — L133 `8b7e59a5`.
- `UX-INT-03`, `UX-REPLAY-02`, `UX-ACCESS-02` — L135 `d32a041e` (ACCESS-02 verify-only).

### Open P1 rows (3)

`UX-GEN-18`, `UX-AGENT-01`, `UX-AGENT-02` — all in L134.

### Closed P2/P3 rows (2)

- `UX-GEN-02` — L118 (icons, persisted collapse rail/sections, actionable badges).
- `UX-GEN-05` — L130 (sidebar made navigation-only; storefront/sign-out in the profile menu).

### Partially advanced rows that are **not** closed

These remain in the 119 and are in the lane plan below.

| Row | Merged advance | What is still missing |
|---|---|---|
| `UX-GEN-06` | `73ffe4af` removed duplicate page headings; `AdminPage` exists | Only `AccountPage` and `AccessAdmin` use `AdminPage`; 26 `max-w-*` page widths remain across admin components. One shared page measure/frame is still owed. |
| `UX-GEN-10` | L118 command palette does route navigation and notification/sign-out actions | Search the current surface, safe commands and "Ask AI" with page context are absent. |
| `UX-GEN-11` | L131/L138 order + domain confirmations; L133 flag archive dialog | `window.confirm` remains in agents registry delete, audiences archive, credential revoke (two surfaces), content unsaved/leave, site-locale remove and scope team/folder delete. |
| `UX-GEN-12` | Forms now says **Preview draft**; Layouts detail opens the visual editor | One preview/live vocabulary is not applied across Routes, Layouts, Content, Forms and Workflows; Routes has no **Open live** label. |
| `UX-AGENT-01` | AR-AA UI already renders drafts, diff and approve/apply actions in the queue cards | No two-pane queue, no Needs-my-review / Waiting-on-someone-else / Ready-to-apply sections, no selected preview pane; provenance is not in the queue DTO. |
| `UX-LAYOUT-03` | L132 added Used-by-routes and a visual-editor preview action | Thumbnail/last-published preview and publish-impact confirmation (affected routes/users) are still absent. |
| `UX-LAYOUT-05` | L132 added an explicit editor action on the detail and removed the `?edit=true` requirement | The list has no persistent editor entry; `layoutsHelp` currently explains template/segment, not the visual editor. |
| `UX-EDITOR-01` | L132 gave Layouts an explicit editor entry and Routes already previews drafts | Exact shared vocabulary and a route-less layout entry need a verification walk; treat as verify-first, not a new feature. |
| `UX-ROUTESMGR-01`, `-02` | L142 removes route `section/order/nav/icon` | The form is still mixed: title/path/surface/permissions beside render mode/capability/spec JSON. A "who sees this" preview must now project `manifest.navigation`, not route `section/order`. |
| `UX-ROUTESMGR-03` | L142 removes route section/order; menu order is now content | Reordering belongs to the RFC Phase-2 navigation editor, not the route manager. Needs an owner decision to defer (D-2). |

### Effect of the merged navigation RFC on remaining rows

- L139/L140/L141 are merged. `manifest.navigation` is emitted and the client reads it; L142 still
  removes legacy route fields and makes `navigation` required.
- The L140 seed still uses the old grouping (primary, Platform, Settings, AI, Observability; Flags in
  Observability, Audiences in Settings). `UX-GEN-03` is therefore **open**, and its implementation is
  a navigation-menu seed change, not route-sort metadata.
- L134 must not add a sidebar node or legacy route nav fields. It resolves the review route from the
  manifest's projected route set, and work-queue counts through the L141 sidebar-link hook. The
  review route stays URL-addressable (`/admin/settings/agents/review`) but not a sidebar link.

## 2. Remaining groups and the plan's assignment gap

The rollout plan's G6–G10 row lists omit 18 rows: `UX-HOME-01/02/04`, `UX-FORM-02..05`,
`UX-LAYOUT-03..05`, `UX-FLAG-02/04/05/06` and `UX-ACCOUNT-02..05`. This plan closes that gap:
dashboard goes to L155; Forms/Layouts to L150/L151; Flags/Account to L165.

- **G6** = shell/page system: `UX-GEN-03,04,06,07,08,09,10,11,12,13,14,15,16,17`.
- **G7** = authoring: Forms, Layouts, Routes, Content, Workflows, Editor, plus Dashboard (no other group owns it).
- **G8** = Orders.
- **G9** = settings/observability: Agents P2, Auth, Languages, Domain, Integrations, Access, Audiences, Analytics, Traces, Replay, Flags, Account.
- **G10** = platform: console, onboarding, panels/routes, Platform LLM, fallback language.

## 3. Scheduling constraints

### Files that force serialization

Any lane editing one of these is a **core lane**; core lanes run one at a time, with sequential merges:

- `packages/layout-defaults/src/{labels.ts,specs.ts,index.ts}`
- `packages/catalog/src/{admin-components.ts,admin-actions.ts,actions.ts}`
- `packages/seeding/src/profiles/platform/{admin-registry-seed-data.ts,admin-registry-seed.ts,
  admin-language-pack-seed.ts,navigation-menu-seed-data.ts}`
- `packages/seeding/src/profiles/platform/admin-language-packs/fr-CA.json`
- `packages/client/src/core/{admin-state.ts,actions/index.ts}`
- `packages/client/src/admin/registry.ts` (only if a new component type is added)
- `packages/client/src/admin/components/shell/*` (L134, L145, L149, L166 `UX-PLATFORM-06`)
- `packages/contracts/*` and route/bootstrap registration when a lane adds an endpoint
- Any shared label/schema/spec/seed/fr-CA change is in the lane that owns the row; do not split the
  labels into a different lane from the component (main would be red between the two merges).

**The only file-disjoint code lane is L156 (Orders).** It lives in
`packages/extensions/src/commerce/*`, `packages/catalog/src/commerce.ts` and any Orders-specific
contracts. It must avoid `labels.ts`, `specs.ts`, `admin-components.ts`, `admin-registry-seed-data.ts`
and `fr-CA.json`. If an existing Orders label default must change (a `LABEL_MIGRATIONS` entry), that
part is a core follow-up and L156 serializes with the core lane. Otherwise L156 is the only safe
second heavy lane; pair it with L134 or L145, never with another core lane. If L156 is still
unmerged when L145/L146 start, those lanes keep `orders-admin.tsx` out of scope until it lands.

### Capacity

- Max 2 heavy lanes globally; full gates/builds/walks belong to the environment lease holder.
- Verification-only tracks (V-AI, V-URL) do not take a code worktree or heavy slot.
- Owner-decision rows (D-1..D-3) do not get a lane until decided.
- Worktrees: `git worktree list` currently shows L61–L65 (five lane directories), while the
  reservation pool is capped at 3. Reuse only merged L61/L62 and, after L142 merges, L64; do not
  touch L63/L65 (other sessions). The coordinator must reconcile the host reservations before
  creating anything, and must not create a new directory while L142 still holds L64.

### Merge / walk discipline for every lane below

- Parent-failing tests for every behavior change, then green scoped suites/typecheck/lint.
- Standards + Spec/DDD + spec-driven-ui review; findings fixed and re-reviewed on the new revision.
- Coordinator runs accumulated-head `bun run verify` + `bun run build`, restarts the stack from that
  head, and the environment lease holder walks the changed route in the DSH sidebar. Writers stop
  before the walk.
- Do not add a route, permission, manifest navigation node or component type unless the lane's row
  requires it. Most P2 work consumes existing data/actions.
- Seed/reset: L142 requires the full reset; after that, `seed:admin-registry` +
  `seed:admin-language` for label/menu changes, and the RFC sequence on the accumulated head when
  schema/seed changes (every lane's walk records the stack SHA and freshReset state).

## 4. Summary lane table

`P1` rows are marked; all other IDs are the 119 remaining P2/P3 rows. Counts per lane are in
parentheses. L134's count includes the `UX-AGENT-06` rider.

| Lane | Wave | Rows | Goal (one line) | Depends on |
|---|---|---|---|---|
| **L134** | P1/G4 | `UX-GEN-18`, `UX-AGENT-01`, `UX-AGENT-02` (+ rider `UX-AGENT-06`) (4) | Top-bar Needs review entry, Agents landing entry, two-pane review queue. | L142 merged; L140/L141 manifest; L118 shell. |
| **L145** | G6 | `UX-GEN-03,04,06` (3) | Seed the accepted sidebar grouping; finish one page frame/width measure; cross-link Routes/Layouts/Content. | L142; L134 merged; owner/design confirm for grouping. |
| **L146** | G6 | `UX-GEN-07` (1) | One list state machine (skeleton/empty/no-matches/error/pagination) across core admin lists. | L145. |
| **L147** | G6 | `UX-GEN-13,14` (2) | Truthful read-only/denied states and one dirty-state guard across editors. | L146. |
| **L148** | G6 | `UX-GEN-11,12` (2) | Shared consequence dialog beyond L131/L133; preview/live vocabulary. | L146/L147. |
| **L149** | G6 | `UX-GEN-10,16,17`, `UX-EDITOR-02` (4) | Complete the command palette; one AI assist entry + reviewable drafts; provenance strip. | L148; existing AI-generation services. |
| **L150** | G7 | `UX-FORM-02..05` (4) | URL-addressable form views, Summary tab, list search/status, direct revision/response copy. | L145; L134 not required. |
| **L151** | G7 | `UX-LAYOUT-03..05`, `UX-EDITOR-01` (4) | Layout preview/impact, variant copy, list entry; verify editor vocabulary. | L150 (shared vocabulary); L149 for AI not required. |
| **L152** | G7 | `UX-ROUTE-01..05` (5) | Preview draft/Open live, duplicate, inline route problems, links, Check a URL. | L151. |
| **L153** | G7 | `UX-CONTENT-01,03,04,05` (4) | Folder labels, site-context preview, AI drafting, locale coverage. | L149; L152 for site preview; D-1 excludes CONTENT-02. |
| **L154** | G7 | `UX-FLOW-01..05` (5) | URL tabs, failure-first runs, deterministic failure summary, safe retry, AI explanation. | L149; verify retry backend. |
| **L155** | G7 | `UX-HOME-01,02,04` (3) | Human activity feed, per-section freshness/failure, attention age/consequence. | L145; defines the freshness wording reused by L162. |
| **L156** | G8 | `UX-ORDER-02..06` (5) | Order detail URL, human refs, activity timeline, next-step, URL filters. | Independent; only safe concurrent code lane (beside L134 or L145). |
| **L157** | G9 | `UX-AGENT-03,04,05,07` (4) | Plain-language policy, prominent stop controls, run summary, AI policy explanation. | L134; L149 for AGENT-07. |
| **L158** | G9 | `UX-AUTH-01..05`, `UX-LANG-01..04`, `UX-DOMAIN-02,03` (11) | Provider health/copy/MFA/avatar/login summary; site-language rename/coverage/next step/AI; domain URL/live state. | L149 for LANG-04; verify IdP/provider capability. |
| **L159** | G9 | `UX-INT-02,04,05,06,07,08` (6) | Tab URL state, Nango copy, event picker/test event, delivery detail, delivery filters, copy. | L148; verify captured delivery detail. |
| **L160** | G9 | `UX-ACCESS-01,03,04` (3) | Access model explanation, invite lifecycle, inline danger refusals. | L148; verify invite server support. |
| **L161** | G9 | `UX-AUD-01..05` (5) | Rule-in-words, matching preview/history, where-used impact, glossary, AI draft. | L149; verify server preview/history. |
| **L162** | G9 | `UX-ANALYTICS-01..04`, `UX-GEN-15` (5) | Question-first analytics, filters/views, freshness, Ask AI. | L149; new server query surface if missing; GEN-15 closure also needs L155/L163/L164 evidence. |
| **L163** | G9 | `UX-TRACE-01..05` (5) | Query builder/URL state, waterfall/critical path, correlation links, errors-first, AI explanation. | L149; verify trace query endpoint. |
| **L164** | G9 | `UX-REPLAY-01,03,04,05` (4) | URL state + filters, cross-links, needs-attention, AI summary. | L149; L162 freshness vocabulary. |
| **L165** | G9 | `UX-FLAG-02,04,05,06`, `UX-ACCOUNT-02,03,05` (7) | Flag list controls/impact/lifecycle/dev bridge; account ability links, role explanation, password-email state. | L149; D-3 excludes ACCOUNT-04. |
| **L166** | G10 | `UX-PLATFORM-01..06`, `UX-ONBOARD-01..04` (10) | Platform overview/tenant detail split; release/schedule/danger surfaces; platform context badge; onboarding identity/failure/site URL. | L148; L145 for badge/context; verify release/provisioning operations. |
| **L167** | G10 | `UX-ROUTESMGR-01,02,04`, `UX-PLATFORM-LLM-01`, `UX-LANGFALLBACK-01,02` (6) | Route manager form split/preview/restore; Platform LLM level label; fallback sample/links. | L142; L145 menu projection; D-2 excludes ROUTESMGR-03. |
| **L168** | G6 | `UX-GEN-09` (1) | Final operator-jargon sweep after the copy-specific surface lanes. | L150–L167. |
| **V-AI** | verify | `UX-AI-01..05` (5) | Verify accepted AI-settings decision in a visual walk; no code unless a gap is found. | Stack at current merged head. |
| **V-URL** | verify | `UX-GEN-08` (1) | Walk durable views across Forms/Workflows/Integrations/Orders/Replay; no code unless failing. | L150, L152, L154, L156, L159, L164. |
| **D-1** | decision | `UX-CONTENT-02` (1) | Reopen D6 for content attribution/history (R3): owner decision. | None. |
| **D-2** | decision | `UX-ROUTESMGR-03` (1) | Route section/order reorder is gone; owner chooses defer to Phase-2 menu editor or close. | L142. |
| **D-3** | decision | `UX-ACCOUNT-04` (1) | IdP active-session capability: verify availability and whether to add "where signed in". | IdP API check. |

Row-count check: P2/P3 lanes L145–L168 total 109, V-AI 5, V-URL 1, D-1..D-3 3, plus L134's
`UX-AGENT-06` rider 1 = **119**. L134 also carries the three P1 rows.

## 5. Lane briefs

### L134 — G4: Needs review entry + Agents landing + two-pane queue (P1)

**Rows:** `UX-GEN-18`, `UX-AGENT-01`, `UX-AGENT-02`; **rider** `UX-AGENT-06` (provenance already in
the run but not the queue). `UX-AGENT-06` is P2 and should be claimed only if the queue DTO/UI really
exposes provenance; otherwise leave it to L157.

**Goal:** make reviewing drafts the primary operator job: a top-bar "Needs review" count and
destination (only for callers with actionable reviews), a matching entry/count on the Agents landing,
and a two-pane queue grouped into **Needs my review / Waiting on someone else / Ready to apply** with
a selected preview, draft diff, provenance and permission-gated Approve/Apply/Request changes. No new
sidebar node; the review route remains reachable but not in `manifest.navigation`.

**Owned/expected paths (indicative):**
- `packages/contracts/src/agent.ts` (+ tests): queue DTO sections/count/provenance if the existing
  `/api/agents/reviews` projection cannot supply them.
- `packages/server/src/domains/agent/http/routes/review.ts`, the review read/projection service and
  tests: preserve viewer/tenant visibility; never widen review authority; expose only safe queue
  fields.
- `packages/client/src/admin/components/agents/{AgentReviewQueue.tsx,AgentDraftReview.tsx,
  AgentsAdminForm.tsx,agent-review-queue-labels.ts,agents-admin-labels.ts}`.
- `packages/client/src/admin/components/shell/{AdminTopBar.tsx,AdminShell.tsx}` and
  `packages/client/src/core/hooks/useAdminWorkQueueCounts.ts`; `packages/client/src/auth/agents.ts`;
  `packages/client/src/core/actions/agent-review.ts`; the manifest route lookup for the review route.
- Shared vocabulary: `packages/layout-defaults/src/{labels.ts,specs.ts}`,
  `packages/catalog/src/admin-components.ts`, `packages/seeding/.../admin-registry-seed-data.ts`,
  `fr-CA.json`/`admin-language-pack-seed.ts`; update the Agents panel specs if labels/props change.

**Dependencies:** L142 merged (no legacy route nav reads; `navigation` required), L140/L141 manifest
navigation and L118 top-bar/counts. If the queue needs "waiting on someone else" or provenance,
coordinate the contract/server change in this lane.

**Acceptance/walk recipe:**
- Parent-failing client tests: queue sections, selected preview, provenance fields, approve/apply
  gating for review-vs-apply permissions, top-bar entry hidden for zero count/no permission, Agents
  landing count/entry, no hardcoded nav path (resolve from the manifest's routes).
- Server tests: queue visibility stays inside the caller's tenant/permission, no cross-tenant
  requests, "needs my review" count excludes waiting-on-others and resolved requests.
- Live on the L142 merged head after fresh reset+seed: reviewer with an open request sees the top-bar
  **Needs review N** and Agents landing entry; click opens `/admin/settings/agents/review`; the queue
  shows the three sections and a selected preview/diff/provenance; Approve/Apply respects the
  permission state. A caller with no request sees no entry; the **Agents** sidebar badge still counts
  only actionable reviews; notification bell behavior is unchanged. Confirm no new sidebar link and
  that `manifest.navigation`/the RFC walk still pass.

**Risks:** Broadening the queue for "waiting on someone else" can leak work the viewer may not
review; keep it a per-viewer projection and prove it. `reviews.length` currently drives the Agents
badge; if the DTO includes non-actionable requests, add an explicit count and fix the hook. Review
vs apply permissions differ; the seed has no partial reviewer, so tests must cover the restricted
state. Top-bar work overlaps L118 shell tests; keep one inbox surface (do not duplicate the personal
notification list). Layout at 375 px and focus/keyboard on the two-pane queue are live risks.

### L145 — G6: sidebar IA, shared page frame, mental-model cross-links

**Rows:** `UX-GEN-03`, `UX-GEN-04`, `UX-GEN-06`.

**Goal:** implement the revised sidebar grouping in the canonical navigation menu seed (flat primary
work; AI; Targeting = Audiences + Flags; Observability = Analytics/Replay/Traces; Settings last;
Platform separate; Account only in the profile menu), adopt one page measure/frame across core admin
pages, and add one-sentence mental-model headers/cross-links for Routes/Layouts/Content. Titles are
already shell-owned from `73ffe4af`; this lane finishes widths/frame and copy.

**Owned/expected paths (indicative):**
- `packages/seeding/src/profiles/platform/navigation-menu-seed-data.ts` + tests; navigation group
  labels in `admin-language-pack-seed.ts` / `fr-CA.json`. Route seed targets stay deterministic.
- `packages/client/src/admin/components/shared/AdminPage.tsx`; core page components
  (`pages/PageEntryAdmin.tsx`, `content/*`, `layout/LayoutEntryAdmin.tsx`, `forms/FormsAdmin.tsx`,
  `workflows/*`, `settings/*`, `agents/*`, etc.); extension commerce `orders-admin.tsx` only if
  L156 has already merged, otherwise L156 owns its frame adoption.
- `packages/client/src/admin/page-chrome-ownership.test.ts` plus a new frame/measure guard if useful.
- Shared labels/specs/schema/seed/fr-CA for the cross-link copy; `packages/layout-defaults` exports.

**Dependencies:** L142 merged; L134 merged (shell/labels); L140 navigation seed authority. The
owner/design should confirm the revised grouping at dispatch (the research is the OSS-backed
proposal, but the L140 seed currently keeps the old order).

**Acceptance/walk recipe:**
- Tests: seed groups/order and stable node ids; extension Orders still lands in the unlabelled
  primary group; rerun is idempotent; fr-CA navigation keys still resolve; no route contract change.
- Page-frame tests/source guard: core data pages use the wide measure, reading forms use the reading
  measure; no component reintroduces page chrome.
- Live: `/admin` tenant and platform sidebars show the new groups/order, Orders link, profile
  account once; `/admin/settings/agents` and `/admin/settings/agents/review` still resolve; page
  headings/widths on Routes, Content, Layouts, Forms, Workflows, Agents and Settings; no route or
  permission change. Run `seed:admin-registry` + `seed:admin-language` before the walk.

**Risks:** Group/node-id changes alter label-pack keys and are pre-production breaking; update
fr-CA and tests together. Seeding overwrites canonical menu titles/nodes by design. Grouping is a
global IA change—confirm owner direction. Page width sweeps can regress dense tables/forms; use the
existing wide/reading policy and check 375 px.

### L146 — G6: one list state machine

**Rows:** `UX-GEN-07`.

**Goal:** one shared list state machine — loading skeleton, empty state with next action, no-matches
with Clear, inline error with Retry, pagination footer — and adopt it across core admin lists instead
of ad-hoc text/cards/raw tables. Reuse `DataTable`, `PagerButtons`, `CursorPager`.

**Owned/expected paths (indicative):**
- `packages/client/src/admin/components/shared/{DataTable.tsx,PagerButtons.tsx}` + new shared state
  component/hook; tests.
- List-bearing core components (Forms, Content, Layouts, Routes, Workflows, Agents, Settings,
  Observability, etc.); `packages/extensions/src/commerce/orders-admin.tsx` only after L156 merges.
  If L156 is still in flight when L146 starts, leave the Orders list out and record it as an open
  follow-up (do not claim GEN-07 closed for Orders until it is done).
- Shared labels/specs/schema/seed/fr-CA for new state copy; no server change unless a list lacks a
  total/next cursor.

**Dependencies:** L145; L156 should merge before the Orders list is included. Hidden data-action
patterns must keep the existing reads.

**Acceptance/walk recipe:**
- Parent-failing tests for representable loading/empty/no-matches/error/pagination transitions;
  source census that ad-hoc list states are gone in the touched surfaces; no fetch in catalog
  components.
- Live on representative lists (Forms, Workflows runs, Content, Devices/Integrations, Agents):
  loading skeleton; empty next action; search yields no-matches with Clear; forced failure (tests or
  an honest unavailable path) shows inline Retry while other content stays; previous/next footer.
  Verify pagination retains URL/search state where the surface already uses it.

**Risks:** Very broad adoption; avoid changing data semantics or inventing zero results. Some lists
have server-side search and no total; use the existing cursor contract. Error states must not mask
permission refusals. Split the work into reviewable commits if the sweep grows.

### L147 — G6: truthful read-only states + dirty-state guard

**Rows:** `UX-GEN-13`, `UX-GEN-14`.

**Goal:** on a denied write, say what is read-only and who can change it; on a denied page name the
area and link to the access summary. Use one dirty-state guard for persistent editors with
Saved/Unsaved and leave protection; remove browser `window.confirm` for unsaved changes.

**Owned/expected paths (indicative):**
- `packages/client/src/admin/components/shared/AdminWriteScope.tsx`; a new shared unsaved-changes
  hook/component; `packages/client/src/components/ui/alert` etc. if needed.
- Editors: `content/*`, `forms/FormsAdmin.tsx`, `layout/LayoutEntryAdmin.tsx`, `flags/FlagDetail.tsx`,
  `auth-settings/AuthSettingsForm.tsx`, `account/AccountAdminForm.tsx`, `settings/SiteLocalesForm.tsx`,
  `workflows/*`, `platform/*` where a persistent Save exists.
- Shared labels/specs/schema/seed/fr-CA; tests and navigation guard.

**Dependencies:** L146; existing `AdminWriteScope`/route access states.

**Acceptance/walk recipe:**
- Parent-failing tests: read-only page/control copy names the authority and avoids "empty";
  dirty→Saved/Unsaved header; navigation/back/close protection; successful Save clears dirty without
  a false prompt.
- Live: open a read-only surface/control (low-permission user or test state), edit a form/content
  with unsaved changes and attempt back/refresh; confirm the guard, then save and confirm it clears.
  Check the access-summary link where a denied page exists.

**Risks:** Browser beforeunload vs in-app router guards; avoid blocking intentional sign-out or
successful saves. Copy must reflect the real permission source. Hidden tests may use a mock router;
walk must cover real SPA navigation.

### L148 — G6: consequence dialog pattern + preview/live vocabulary

**Rows:** `UX-GEN-11`, `UX-GEN-12`.

**Goal:** one accessible consequence dialog pattern for destructive/high-impact actions (what
changes, scope, irreversibility, required reason, cancel default) and replace remaining
`window.confirm` uses that are not dirty-change guards. Add the shared preview vocabulary: **Preview
draft** (never public) vs **Open live** (public); do not invent preview capabilities in this lane.

**Owned/expected paths (indicative):**
- New shared `packages/client/src/admin/components/shared/ConsequenceDialog.tsx` (or extract the
  existing L131/L133 pattern) + tests.
- Core consumers still using `window.confirm`: `agents/registry-card.tsx`,
  `audiences/AudiencesAdmin.tsx`, `integrations/LlmSettingsAdmin.tsx`,
  `platform/PlatformLlmAdmin.tsx`, `settings/SiteLocalesForm.tsx`, `team/ScopeAdminForm.tsx`;
  L131/L133 patterns remain the reference. Orders/domain migration may be finished in L156/L158.
- Shared preview/live labels in `labels.ts` and use where an action already exists; surface-specific
  preview features remain in L151–L154.
- Shared labels/specs/schema/seed/fr-CA; tests.

**Dependencies:** L146/L147; use L131/L133 dialog decisions.

**Acceptance/walk recipe:**
- Parent-failing tests: dialog focus/inert/Escape/cancel-default/reason; no `window.confirm` left for
  high-impact operations in the touched files (keep the dirty guard in L147); preview/live labels
  consistent and no new public-preview claim without the feature.
- Live: exercise one replaced confirmation (e.g. team/folder delete or credential revoke) including
  cancel and confirm; check keyboard focus restore; check routes/layouts/content/forms labels where a
  preview action exists. Do not claim GEN-11 fully closed until consumer lanes L156/L158/L165 also
  use the pattern for orders/domain/platform danger actions.

**Risks:** `window.confirm` is used for both destructive actions and unsaved edits; do not convert
both in one sweep. Platform LLM and integrations are large files; use exact path scope. GEN-12 is an
umbrella row: closure needs Route/Content/Layout preview evidence from L151–L154.

### L149 — G6: command palette completion, AI assist system, provenance

**Rows:** `UX-GEN-10`, `UX-GEN-16`, `UX-GEN-17`, `UX-EDITOR-02`.

**Goal:** complete the existing command palette with current-surface search, safe commands and Ask
AI with page context; add one quiet, contextual AI entry with reviewable drafts and explicit
Apply/Publish, never auto-run; add a shared provenance strip (agent/model, run, sources, generated
time, human applier) to AI-assisted edits. Includes editor-scoped palette/AI context.

**Owned/expected paths (indicative):**
- `packages/client/src/admin/components/shell/AdminTopBar.tsx` (palette), command-palette helpers
  and tests; `packages/client/src/admin/components/shared/` new AI/provenance components.
- Existing AI actions/services: `packages/client/src/core/actions/*ai*`,
  `packages/server/src/domains/ai-generation`/agent actions as needed; no new model provider.
- Forms/Workflows/Agents/Content/editor consumers for the shared entry and provenance strip (avoid
  auto-apply; drafts only). The editor chrome remains local; palette passes context.
- Shared labels/specs/schema/seed/fr-CA; tests.

**Dependencies:** L148; existing draft/action patterns (AR-AA), accepted AI-settings decision; a
design note naming surfaces/actions and content of the provenance strip at lane start.

**Acceptance/walk recipe:**
- Parent-failing tests: palette searches current surface and runs safe commands; Ask AI sends the
  current page context but creates a draft only; AI entry action is reviewable; no auto-publish;
  provenance renders and disappears when no AI provenance exists.
- Live: Ctrl/Cmd+K on a list/detail page; search current surface; run a safe navigation/command; Ask
  AI produces a draft needing Apply; provenance after a real draft apply (or a seeded artifact) shows
  agent/model/run/sources/time. Check editor context and platform/tenant difference.

**Risks:** AI features may need a configured provider for the live walk; use an honest unavailable
state rather than a simulated success. Never expose secrets. Scope the first pass to existing AI
surfaces; a wholesale AI rewrite is not this row. Provenance may need server run metadata; if so
include it in this lane rather than inventing client fields.

### L150 — G7: Forms P2/P3

**Rows:** `UX-FORM-02`, `UX-FORM-03`, `UX-FORM-04`, `UX-FORM-05`.

**Goal:** durable form views in URLs; Submissions **Summary** tab from capture data; form-list
search/status filter; "Published revision" and response-count/last-response copy.

**Owned/expected paths (indicative):** `packages/client/src/admin/components/forms/*`,
`packages/client/src/core/actions/forms*`, form URL helpers; server `packages/server/src/domains/forms`
+ contracts/routes only if the summary aggregation or list search is missing; shared
labels/specs/schema/seed/fr-CA; tests.

**Dependencies:** L145 (page frame). No L149 dependency for these rows.

**Acceptance/walk recipe:**
- Parent-failing tests: URL routes for list/edit/preview/logic/submissions/share/AI; refresh/back;
  Summary metrics match capture semantics (including partial/awaiting payment/spam exclusions);
  list search/filter; revision/response copy.
- Live: deep-link `/admin/forms/:id/submissions`, `/logic`, `/share`; refresh and Back; Summary tab
  shows the supported numbers and explains partial capture; form list filters and copies.

**Risks:** Summary metrics need explicit definitions and no invented rates; server aggregation may
be heavy. Do not imply dropped-off users when capture is partial. URL state must preserve the
selected form and Back behavior.

### L151 — G7: Layouts P2/P3 + editor entry verification

**Rows:** `UX-LAYOUT-03`, `UX-LAYOUT-04`, `UX-LAYOUT-05`, `UX-EDITOR-01`.

**Goal:** add a lazy last-published/thumbnail-style preview and publish-impact confirmation without
inventing a new renderer; use "variant" in primary UI with default/advanced raw segment; add a
persistent editor entry/explanation on the list; verify the editor vocabulary is consistent
(`Preview route`/`Open visual editor` equivalents).

**Owned/expected paths (indicative):**
- `packages/client/src/admin/components/layout/LayoutEntryAdmin.tsx` + tests;
  `packages/client/src/admin/components/pages/PageEntryAdmin.tsx` for the verified route entry only
  if copy/labels need alignment.
- L132's loaders (`layout.ts` used-by/default-locale); existing preview session action; labels/specs/
  schema/seed/fr-CA.

**Dependencies:** L150 (shared form/label conventions); L132 used-by action. Route-less layouts still
have no visual editor (recorded residual).

**Acceptance/walk recipe:**
- Parent-failing tests: list action enters the visual editor when a route exists and explains the
  no-route state; affected-routes confirmation lists the same routes as Used by; "variant" copy with
  raw segment only in Advanced; route preview still works.
- Live: `/admin/layout` list → editor entry; `/admin/layout/home` used-by/publish confirmation;
  no-route/variant state is honest. Confirm the editor chrome is not given the admin top bar.

**Risks:** Thumbnail generation could become a new rendering subsystem; prefer existing preview
session or a clear "not available" state. Publish impact must not claim users it cannot enumerate.
Variant calls may affect audience bindings; do not rename stored `segment` keys.

### L152 — G7: Routes P2/P3

**Rows:** `UX-ROUTE-01`, `UX-ROUTE-02`, `UX-ROUTE-03`, `UX-ROUTE-04`, `UX-ROUTE-05`.

**Goal:** explicit **Preview draft** vs **Open live**; duplicate route to a locale; inline route
problems; link content/layout; Check a URL result.

**Owned/expected paths (indicative):** `packages/client/src/admin/components/pages/PageEntryAdmin.tsx`
and route actions/loaders; route/content/layout pickers and preview session; server route resolution
only if Check a URL needs a new endpoint; shared labels/specs/schema/seed/fr-CA; tests.

**Dependencies:** L151; L142's route contract (no section/order/nav); Check a URL may need an edge/
server read—verify first.

**Acceptance/walk recipe:**
- Parent-failing tests: actions for published/unpublished; duplicate prefill validates uniqueness;
  row problems for missing/unpublished locale/content/layout; links; Check a URL resolves the same
  route/locale/content/layout or explains 404.
- Live: `/admin/routes` list + editor actions; duplicate for fr-CA; inject a missing-content problem
  (or use a fixture); Check a URL for a seeded path and a 404 path.

**Risks:** Check a URL can duplicate edge resolution; use one server authority and bounded read. Do
not silently copy a route. Keep save validation authoritative and preserve the route manager's
removal of legacy nav fields.

### L153 — G7: Content P2/P3

**Rows:** `UX-CONTENT-01`, `UX-CONTENT-03`, `UX-CONTENT-04`, `UX-CONTENT-05`.
**Blocked row:** `UX-CONTENT-02` is D-1 (owner decision R3); do not add author/editor attribution
without it.

**Goal:** human folder labels without ids; preview in site when a route exists; AI draft/translate
actions in the editor (draft only); locale coverage in detail/list.

**Owned/expected paths (indicative):** `packages/client/src/admin/components/content/*`;
`packages/client/src/core/actions/content*`; server content/document read model for labels, locale
coverage and preview if missing; `packages/contracts` for any read projection; shared
labels/specs/schema/seed/fr-CA; tests.

**Dependencies:** L149 (AI assist system); L152 (site preview route); D-1 for CONTENT-02.

**Acceptance/walk recipe:**
- Parent-failing tests: no raw folder id; preview link only when routed; AI actions update drafts and
  never publish; locale coverage reflects published locales.
- Live: Content list folder labels; select an entry and Preview in site; create an AI draft (if a
  provider is available) and confirm reviewable; detail header locale coverage.

**Risks:** Locale coverage queries must stay server-side and bounded. Preview must reuse the preview
session, not the visual editor. Do not slip in attribution for CONTENT-05.

### L154 — G7: Workflows P2/P3

**Rows:** `UX-FLOW-01..05`.

**Goal:** URL tabs; failure-first run history with filters and Needs attention preset; deterministic
failure summary; safe retry only where idempotent; AI failure explanation as an optional action.

**Owned/expected paths (indicative):** `packages/client/src/admin/components/workflows/*`
(`WorkflowsAdmin.tsx`, `RunHistory.tsx`, run detail), `packages/client/src/core/actions/workflows*`;
server workflow run/query data if filters/summary need it; shared labels/specs/schema/seed/fr-CA.

**Dependencies:** L149 for FLOW-05; verify retry endpoint/idempotency before implementing FLOW-04.

**Acceptance/walk recipe:**
- Parent-failing tests: `?tab=runs` survives refresh/back/shared link; filters and Needs-attention
  preset; failure summary names step/error/retry safety; retry only when the server supports it.
- Live: `/admin/workflows?tab=runs`; filter a failed/waiting run; open detail; retry a failed step
  only if the backend confirms safe behavior; AI explanation cites events and creates no action.

**Risks:** Retry can double-send unless the server proves idempotency; otherwise implement only the
explanation/visual action and leave retry disabled with a reason. Do not guess failure causes from
raw events in the client.

### L155 — G7/dashboard: Dashboard P2/P3

**Rows:** `UX-HOME-01`, `UX-HOME-02`, `UX-HOME-04`.

**Goal:** human-readable activity ("<actor> <action> to <named object>" with links), per-section
"Updated <time>" / named failure, and attention counts with age/consequence (no invented priority
scoring).

**Owned/expected paths (indicative):** `packages/client/src/admin/components/shell/AdminHome.tsx`;
`packages/server/src/composition/admin-overview.ts`; `packages/contracts` admin overview DTO; shared
labels/specs/schema/seed/fr-CA; tests.

**Dependencies:** L145; this lane defines the freshness wording reused by L162. Server projection
changes for activity names/links.

**Acceptance/walk recipe:**
- Parent-failing tests: raw action/actor/subject ids are not primary labels; named objects link;
  freshness and per-section failure are independent; attention includes age/consequence.
- Live `/admin`: activity entries read as sentences and link; Updated time; partial section failure
  keeps other sections usable; attention rows show age/consequence.

**Risks:** Resolving names may add N+1 queries; bound and permission-filter. Do not let an AI
summarize or rank counts above the deterministic list.

### L156 — G8: Orders P2/P3 (the one disjoint lane)

**Rows:** `UX-ORDER-02`, `UX-ORDER-03`, `UX-ORDER-04`, `UX-ORDER-05`, `UX-ORDER-06`.

**Goal:** order detail at `/admin/orders/:orderId` (URL/share/refresh), human order reference with
technical refs secondary, Activity timeline, next-step banner, filters in URL.

**Owned/expected paths (indicative):**
- `packages/extensions/src/commerce/{orders-admin.tsx,admin-panel.ts,orders-admin-api.ts,actions.ts}`
  and tests; `packages/catalog/src/commerce.ts` schema; Orders-specific contracts/actions; server
  commerce/order read only if the activity/reference data is missing.
- `ordersAdminLabels` in `packages/extensions/src/commerce/admin-panel.ts`; **do not** touch core
  `labels.ts`, `specs.ts`, `admin-components.ts`, `admin-registry-seed-data.ts` or `fr-CA.json`.
- If a copy default changes and needs `LABEL_MIGRATIONS.admin_orders`, that part belongs to a core
  follow-up and this lane then serializes.

**Dependencies:** none on core; can run beside L145/L146 as the second heavy lane. Orders routes
already exist (`admin_orders`); no new menu node.

**Acceptance/walk recipe:**
- Parent-failing tests: row selection calls the detail route; refresh/deep link selects the order;
  missing `orderRef` never shows the internal id as title; activity newest-first with links; next
  step matches state; filters parse/serialize in URL.
- Live: `/admin/orders` select an order → URL; refresh/share; detail human ref/Activity/next step;
  filter + reload/back. Fresh demo has no orders: use a temporary paid-order fixture and delete it
  after the walk (as L131/L138 did).

**Risks:** Activity data may not exist in the orders API; add a server read rather than deriving a
false timeline. Preserve existing cancel/fulfill/refund dialogs and permission gates. Extension
schema changes must keep the edge permission filtering. Fixture cleanup is mandatory.

### L157 — G9: Agents P2

**Rows:** `UX-AGENT-03`, `UX-AGENT-04`, `UX-AGENT-05`, `UX-AGENT-07`. `UX-AGENT-06` was claimed
by L134.

**Goal:** plain-language policy ("What this agent may do", "Run limit", "Stop all runs"); prominent
Stop-all and per-row Stop/Resume with effect-in-the-moment confirmation/audit; run workspace summary
(state, why waiting, next action, owner, cost); AI explanation of policy (read-only).

**Owned/expected paths (indicative):** `packages/client/src/admin/components/agents/*` (policy,
landing, run workspace, labels/models); existing agent policy/kill-switch actions and server
endpoints (verify no new route/permission); shared labels/specs/schema/seed/fr-CA for copy; tests.

**Dependencies:** L134 merged; L149 for AGENT-07.

**Acceptance/walk recipe:**
- Parent-failing tests: policy labels/Advanced raw keys; stop-all/per-row controls state and
  confirmation copy; audit/reason preserved; run summary leads with state/next action.
- Live: Agents landing Stop all; row Stop/Resume with confirmation; run workspace top summary; policy
  Advanced view; verify kill-switch permissions unchanged and audit rows written.

**Risks:** Safety controls must not be weakened or auto-resumed; reuse the existing kill-switch
endpoints rather than inventing state. Confirmation wording must match actual refusal semantics.

### L158 — G9: settings (Auth, Languages, Site domain)

**Rows:** `UX-AUTH-01..05`, `UX-LANG-01..04`, `UX-DOMAIN-02,03`.

**Goal:** remove identity-vendor/contract vocabulary from primary auth copy; show honest provider
health / last tested / login link; MFA blast radius; explicit public-avatar confirmation; login
summary; rename "Site languages"; coverage + missing list; post-add next steps; AI translation draft
(draft only); live URL copy/open and verified/checked state.

**Owned/expected paths (indicative):**
- `packages/client/src/admin/components/auth-settings/*`, `settings/SiteLocalesForm.tsx`,
  `settings/SiteDomainForm.tsx`, `settings/site-address-url.ts`; `packages/client/src/core/actions/*`
  for provider checks/domain state; server auth/integrations/domain reads if missing.
- Shared labels/specs/schema/seed/fr-CA; tests.

**Dependencies:** L149 for LANG-04. Verify ZITADEL provider test/health and MFA count data; if the
server cannot honestly test a provider, show an explicit preflight/unavailable state—do not simulate
"working".

**Acceptance/walk recipe:**
- Parent-failing tests: no "ZITADEL"/`auth_provider`/platform-settings in primary copy; provider
  health/last-tested honest; MFA affected counts; avatar confirm; language coverage/next step;
  domain copy/open/live state.
- Live: `/admin/settings/auth` (provider card, MFA, avatar), `/admin/settings/languages` (add a
  locale in a scratch/fixture state and see next steps; coverage), `/admin/settings/domain` (current
  URL, copy/open, failed-check state). Provider test that needs a real sign-in account is
  environment-owed; record it.

**Risks:** Real provider sign-in tests may be impossible; only claim what was tested. ZITADEL
behavior is environment-specific. Do not make admin avatars public or lock out admins. Domain
verification may be asynchronous; never imply the rename failed because a check is pending.

### L159 — G9: Integrations P2/P3

**Rows:** `UX-INT-02`, `UX-INT-04`, `UX-INT-05`, `UX-INT-06`, `UX-INT-07`, `UX-INT-08`.

**Goal:** tab URL state; product-language OAuth copy; webhook event picker with explicit All events
and test event; delivery detail (endpoint, bounded request/response, attempts, retry, subscription);
delivery filters/search/count; "credentials stored securely".

**Owned/expected paths (indicative):** `packages/client/src/admin/components/integrations/*`
(`IntegrationsOAuthForm`, `WebhookSubscriptionsAdmin`, delivery rows, `LlmSettingsAdmin` copy only);
server `packages/server/src/domains/webhooks` + integrations for event catalog/test-event/delivery
detail if missing; shared labels/specs/schema/seed/fr-CA; tests.

**Dependencies:** L148 (consequence dialog for revoke where changed); verify stored delivery
request/response and event catalog support; adding a column/endpoint is a schema/contract change and
needs its own reset/walk.

**Acceptance/walk recipe:**
- Parent-failing tests: tab deep link; Nango absent from primary copy; event picker validates and
  keeps chips; test event visible; delivery detail is redacted/bounded; filters/search/count; no
  Vault wording.
- Live: `/admin/settings/integrations?tab=webhooks`; fail a delivery (or use fixture) → open detail →
  retry; event picker; filters; `/admin/settings/integrations?tab=oauth` product copy. Verify no
  secret/body leak beyond bounded/redacted fields.

**Risks:** Storing request/response bodies raises privacy/size/redaction requirements; verify data
exists before promising a detail. Test-event delivery must not masquerade as a real order event. Do
not break the L135 test-email path.

### L160 — G9: Access P2

**Rows:** `UX-ACCESS-01`, `UX-ACCESS-03`, `UX-ACCESS-04`.

**Goal:** always-visible access model explanation; plain-language "why can this person edit this?"
with team→folder→permission bindings; pending/active invite lifecycle with resend/cancel if the
server supports it; danger actions inline with reasons and shared confirmation.

**Owned/expected paths (indicative):**
- `packages/client/src/admin/components/team/*` (`AccessAdmin`, `TeamMemberDrawer`,
  `InviteMemberDrawer`, `ScopeAdminForm`, `UsersAdminForm`); existing access summary actions/ports;
  server invite lifecycle only if resend/cancel is missing; shared labels/specs/schema/seed/fr-CA.

**Dependencies:** L148 (consequence dialog); verify server invite resend/cancel and access-summary
permission fields.

**Acceptance/walk recipe:**
- Parent-failing tests: model explanation visible; why-summary uses real bindings; pending invite
  cannot look active; danger refusal names last-admin/protected reason; resend/cancel only when the
  server supports it.
- Live: Access → People/Teams/Folder access; Team drawer summary; invite a test user (fixture) and
  inspect pending state; attempt a last-admin refusal; delete team/folder uses the dialog.

**Risks:** Do not claim completeness beyond the server's page/union (L108 keyset); keep the truthful
hint. Invite lifecycle changes may need server endpoints and rate limits. Tests that use temporary
invites must clean up.

### L161 — G9: Audiences P2/P3

**Rows:** `UX-AUD-01..05`.

**Goal:** rule-in-words; matching preview and version history (bounded sample, no PII beyond
permission); where-used impact before archive/activation; glossary; natural-language draft (draft
only).

**Owned/expected paths (indicative):** `packages/client/src/admin/components/audiences/*`;
`packages/server/src/domains/audiences` for preview/history/version read if missing; shared
labels/specs/schema/seed/fr-CA; tests.

**Dependencies:** L149 for AUD-05; verify preview endpoint/data and version history support.

**Acceptance/walk recipe:**
- Parent-failing tests: rule sentence matches draft; preview count/sample is bounded and
  permission-checked; bindings impact lists every live binding; archive confirmation uses the
  shared dialog; AI creates a draft and never activates.
- Live: `/admin/settings/audiences` create/edit a rule, read Rule in words; open preview/history;
  archive/version switch shows bindings. Use a test audience and clean up.

**Risks:** Matching preview may be expensive or unsupported; do not compute client-side from a full
member list. PII rules matter. No auto-activation/backfill.

### L162 — G9: Analytics P2/P3 + freshness umbrella

**Rows:** `UX-ANALYTICS-01..04`; **`UX-GEN-15`** (freshness umbrella; closure also needs L155
HOME-02, L163/L164 freshness evidence).

**Goal:** question-first overview (visitors/sessions/page views, top events/pages, trend) with a
date range and raw-events drill-down; filters/search/saved views; "Updated <time> · range · source"
and named unavailable state; Ask a question with a visible editable query.

**Owned/expected paths (indicative):** `packages/client/src/admin/components/analytics/*`; server
`packages/server/src/domains/analytics` and ClickHouse query surface/contracts if missing; shared
labels/specs/schema/seed/fr-CA; tests.

**Dependencies:** L149 for ANALYTICS-04; existing analytics storage. Definitions for
visitors/sessions/page views are product decisions to record in the ledger.

**Acceptance/walk recipe:**
- Parent-failing tests: no raw event-log-only screen; range/filter/saved-view state; freshness and
  unavailable state; Ask AI/query shows the generated query and allows correction.
- Live with analytics data or a known seeded event set: Overview numbers, date range, top
  pages/events, drill-down; force/observe unavailable state (tests or honest unavailable path).
  Verify the time range and "as of" wording.

**Risks:** ClickHouse query cost and definitions; do not emit an unverifiable narrative. Ask-a-
question must not bypass the tenant scope. If data is unavailable, show the named state rather than
zeros.

### L163 — G9: Traces P2/P3

**Rows:** `UX-TRACE-01..05`.

**Goal:** query builder (service/operation/status/duration/time/trace id) with URL state; time-bar
waterfall with critical path; related links; errors-first; cited AI explanation.

**Owned/expected paths (indicative):** `packages/client/src/admin/components/traces/*`;
`packages/server/src/domains/traces`/analytics span read if the query surface is missing; shared
labels/specs/schema/seed/fr-CA; tests.

**Dependencies:** L149 for TRACE-05; verify available span fields/trace query support.

**Acceptance/walk recipe:**
- Parent-failing tests: query serializes in URL and survives refresh/back; waterfall bars compare
  against trace duration; errors-first toggles; related links only with identifiers; AI explanation
  cites spans.
- Live: `/admin/settings/traces` query by operation/status/time; open a trace; waterfall/error lens;
  related links where present. Use real seeded spans or a fixture and clean up.

**Risks:** Query endpoint may not exist; implement one read surface rather than client-side full
scan. Correlation links can point nowhere—only render links with real identifiers. AI must not
guess causes outside spans.

### L164 — G9: Session replay P2

**Rows:** `UX-REPLAY-01`, `UX-REPLAY-03`, `UX-REPLAY-04`, `UX-REPLAY-05`.

**Goal:** search/date/tab and outcome/page/device filters in the URL; Related links to
traces/errors/submissions/orders where identifiers exist; needs-attention view; privacy-safe AI
summary.

**Owned/expected paths (indicative):** `packages/client/src/admin/components/replay/*`;
replay list/player actions; server session-replay read only if filters/related identifiers are
missing; shared labels/specs/schema/seed/fr-CA.

**Dependencies:** L149 for REPLAY-05; L162 freshness vocabulary; verify captured outcome/device data
and related identifiers.

**Acceptance/walk recipe:**
- Parent-failing tests: URL state round-trips; filter combinations; related links only when ids
  exist; needs-attention view uses defined captured signals; AI summary respects masking.
- Live: `/admin/settings/replay` search/date and outcome/page/device filters; reload/back; open a
  session; Related section; check playback and privacy card still behave.

**Risks:** Do not invent a friction score; use available signals. Related links cross permission
boundaries—only show when the operator can open them. AI summary must never expose masked text.

### L165 — G9: Flags + Account P2/P3

**Rows:** `UX-FLAG-02`, `UX-FLAG-04`, `UX-FLAG-05`, `UX-FLAG-06`, `UX-ACCOUNT-02`, `UX-ACCOUNT-03`,
`UX-ACCOUNT-05`; **D-3** excludes `UX-ACCOUNT-04`.

**Goal:** flag list controls/status/owner/staleness and detail discoverability; impact preview for
high-risk changes; lifecycle hygiene; copyable key/snippet; account ability links; role explanation;
explicit password-reset dispatch state.

**Owned/expected paths (indicative):** `packages/client/src/admin/components/flags/*`,
`packages/client/src/admin/components/account/{AccountAdminForm.tsx,...}`; `packages/client/src/core/actions/flags*`
and account/identity reads; shared labels/specs/schema/seed/fr-CA; tests.

**Dependencies:** L149 for any AI explanation; L133's flag detail; verify activity/owner/stale
fields exist and role capability source.

**Acceptance/walk recipe:**
- Parent-failing tests: list search/filter/status/stale; risk preview appears only for high-risk
  flags; key/snippet copy is labeled as a flag key; ability chips navigate; role explanation matches
  Access model; password reset result is "email sent to ..." not a success lie.
- Live: `/admin/settings/flags` search/open detail/copy key; change a broad flag only after impact
  preview; `/admin/settings/account` abilities/role/reset; verify no auto-priority.

**Risks:** Stale/owner fields may not exist server-side; do not fabricate. Account ability links
must remain permission-filtered. Password reset may be environment-limited; show the actual dispatch
state.

### L166 — G10: Platform console + onboarding

**Rows:** `UX-PLATFORM-01..06`, `UX-ONBOARD-01..04`.

**Goal:** platform home becomes an overview (tenants needing attention, provisioning/schedule/release
health) with tenant search/filter/detail; releases/schedules in explicit operations surfaces (release
id picker/labels, plain schedule builder, next-run/last-result, dry-run-first); purge/delete in a
tenant Danger zone with typed confirmation; platform context badge; onboarding leads with slug/
language/state, failed-step next action, site URL, no raw org id.

**Owned/expected paths (indicative):** `packages/client/src/admin/components/platform/*`,
`schedules/SchedulesAdmin.tsx`, shell badge (`AdminTopBar`/manifest orgType), server
platform-admin/release/schedules/provisioning reads if missing; shared labels/specs/schema/seed/fr-CA
and `packages/contracts` for any new read; tests.

**Dependencies:** L148 consequence dialog; L145 page frame/context badge; verify release/schedule/
provisioning support. Platform pages need a platform_operator session (not a tenant admin).

**Acceptance/walk recipe:**
- Parent-failing tests: overview vs tenant detail; search/filter; release picker/backfill explanation;
  cron advanced with plain builder and next-run; purge danger zone typed confirm; platform badge;
  onboarding raw org id secondary and failed step action honest.
- Live as platform_operator: `/admin` platform home, tenant list/detail, releases, schedules,
  onboarding create/result; check the badge distinguishes platform from tenant. Use test tenants and
  purge only fixtures.

**Risks:** Destructive operations require extreme care and audit; platform access needs the service
account. Do not fake provisioning retry; only offer server-supported actions. Schedules live changes
(e.g. enabling a sweep) must be recorded and reverted/cleaned up.

### L167 — G10: Route manager, Platform LLM, fallback language

**Rows:** `UX-ROUTESMGR-01`, `UX-ROUTESMGR-02`, `UX-ROUTESMGR-04`, `UX-PLATFORM-LLM-01`,
`UX-LANGFALLBACK-01`, `UX-LANGFALLBACK-02`. **D-2** excludes `UX-ROUTESMGR-03`.

**Goal:** route-manager form split (Route settings vs Advanced render mode/capability/spec JSON),
manifest-navigation "who sees this" preview for a representative role, restore-as-draft with diff;
persistent Platform LLM level/inheritance label; fallback-language resolved-label sample and pack
links.

**Owned/expected paths (indicative):** `packages/client/src/admin/components/platform/*`
(`AdminRoutesManager`, `PlatformLlmAdmin`, `PlatformAdminFallbackForm`), route-manager
labels/schema (`packages/layout-defaults`/`catalog` manager labels), navigation manifest projection
for preview, shared labels/specs/schema/seed/fr-CA; tests.

**Dependencies:** L142 (strict route contract; no section/order/nav); L145 (menu projection); verify
`manifest.navigation` preview by role and route version history.

**Acceptance/walk recipe:**
- Parent-failing tests: route form sends no removed fields; Basic/Advanced split; preview uses the
  projected manifest navigation for the selected role, not route `section/order`; restore version
  is a draft with diff; Platform LLM label/inheritance; fallback sample uses real label precedence.
- Live as platform_operator: `/admin/platform/admin-routes` view/edit/publish/restore; route
  manager no legacy nav fields; preview for tenant/platform roles; `/admin/platform/llm` level label;
  `/admin/platform/language-fallback` sample/links. Platform operator session required.

**Risks:** "Representative role" simulation must not leak another tenant's manifest; use the
projection with explicit role test inputs. Do not reintroduce route ordering. Version restore must
not publish directly. Platform LLM copy must not imply a second provider model.

### L168 — G6: final operator copy/jargon sweep

**Rows:** `UX-GEN-09`.

**Goal:** sweep remaining raw implementation vocabulary (`contentRef` where still user-visible,
`json-render spec`, `ZITADEL`, `auth_provider`, `normalized page or route`, `registered activity`,
`product:uuid`, release uuid, ids as labels) out of primary UI; fix only the residual after the
surface lanes. Does not replace surface-specific copy rows.

**Owned/expected paths (indicative):** copy in `packages/layout-defaults/src/labels.ts` and
`packages/layout-defaults/src/specs.ts`, `packages/catalog/src/admin-components.ts`, extension
commerce copy, seeds/fr-CA; a guard/test based on the known term list; ledger record of every
remaining allowed exception (Advanced/helper text). No code behavior change.

**Dependencies:** L150–L167 copy work; run last so it does not conflict with their labels.

**Acceptance/walk recipe:**
- Parent-failing test: known implementation-jargon terms do not appear in primary label bundles or
  primary component JSX (allow list only for Advanced/helper/developer copy, with rationale); no
  hardcoded copy guard regressions.
- Live spot-check of the primary admin surfaces (Auth, Audiences, Layouts, Integrations, platform
  route manager, platform onboarding, LLM/fallback). Record any intentionally retained technical
  terms in Advanced/help.

**Risks:** Over-broad search hits legitimate developer copy; keep the allow list explicit and
tested. This lane should not churn product behavior.

## 6. Verification-only and decision-first rows

### V-AI — `UX-AI-01..05` (5 rows; no code unless a gap is found)

These are checks against the accepted AI-settings decision, not new findings. Run a visual/API walk
on a stack at the merged head (tenant admin for tenant settings; platform operator for platform LLM):

1. `/admin/settings/ai`: provider cards show credential source (`Platform key` / `Organization key` /
   `No key`), default route exactly one, last tested/synced state and model count.
2. Connection setup: Test connection → Fetch models → select/allowlist → Save; show Last synced and
   the manual `/models` fallback state.
3. Model picker: searchable/paginated/multi-select with chips/selection count; long catalogue if
   available.
4. Usage: sibling view with time range and freshness wording.
5. Agents are outside provider settings; the AI settings page links to the Agents work surface
   (`UX-AI-05`).

Record the URL, account, stack SHA, observed values and any gap. A gap is a follow-up lane; do not
fold it into a P2 lane. The AI provider/sign-in portions may be environment-owed; mark honestly.

### V-URL — `UX-GEN-08` (1 row; verify-only after the URL lanes)

After L150, L152, L154, L156, L159 and L164: walk durable views in Forms (`/submissions`, `/logic`,
`/share`), Workflows run tabs, Integrations tabs, Orders filters/detail, Replay search/filters/tab and
Content/Access (already URL state). For each check refresh, browser Back/Forward, copied link and
the selected item. If all pass, close `UX-GEN-08`; if any fail, open a focused follow-up for that
surface—do not reopen a broad shell lane.

### D-1 — `UX-CONTENT-02` (owner decision, R3)

Content history/restore would reintroduce author/editor attribution, which the accepted D6 decision
excluded. Ask the owner: (a) approve attribution/history and the server revision store, or (b) close
as deferred/won't-fix. No lane until approved. Evidence: area doc §3 and the research reopenings
R1–R3.

### D-2 — `UX-ROUTESMGR-03` (owner decision; superseded)

After L142, routes no longer carry section/order; the sidebar order is `navigation_menu` content.
The route-manager drag/reorder row should move to the RFC Phase-2 navigation editor or be closed.
Ask the owner to defer to Phase 2 / close; do not build route ordering back.

### D-3 — `UX-ACCOUNT-04` (owner decision after capability check)

Check whether the identity provider exposes active sessions/device control and a "sign out other
sessions" action. If it does not, close `UX-ACCOUNT-04` as not available (do not fake it). If it does,
the owner decides whether to add the high-trust account action.

### Verification-first within code lanes

The lane brief must start by confirming the backend/capability for: `UX-AUTH-02/03` (provider test,
MFA counts), `UX-ACCESS-03` (invite resend/cancel), `UX-AUD-02` (matching preview/history),
`UX-FLOW-04` (idempotent retry), `UX-INT-06` (stored delivery detail), `UX-REPLAY-03/04`
(identifiers/outcome signals), `UX-ONBOARD-02` (provisioning retry/resume), `UX-PLATFORM-03`
(release operations), `UX-ROUTESMGR-02` (role manifest projection), `UX-ANALYTICS-01/02` (query
surface/metrics), `UX-TRACE-01/02` (span query fields), `UX-ACCOUNT-05` (password reset dispatch
state). If the capability is absent, return the exact gap to the lead and do not fake the UI; open a
server/contract follow-up or an owner decision.

## 7. Recommended dispatch after L142

1. **L134 first** — the only remaining P1; it owns agents review entry/queue and shares the core
   label/spec/seed/shell files, so no other core lane runs with it. Run **V-AI** in the environment
   lease holder's verification slot during this lane (no worktree/heavy slot).
2. **L145 next** — the first P2/G6 foundation lane; it settles sidebar IA and the page frame that
   later surfaces use. If a second heavy lane is wanted, **L156 (Orders)** is the only file-disjoint
   code lane and may run beside L145, provided it avoids the core labels/specs/seeds/fr-CA and does
   not sweep Orders into L145. Do not pair two core lanes.
3. **L146 third** — list state, then L147/L148/L149 in order; L150–L155 follow. Prefer landing L156
   beside L134 or L145 so L146 can include the Orders list; if L156 is still in flight, L146 leaves
   Orders as a named follow-up.

Why not dispatch G7/G9 before L145/L146: those lanes reuse the page frame, list/permission/dirty
guard, consequence dialog and AI entry, and all of them edit the same labels/specs/schema/seed
pipeline; starting them before the foundation would create rebases and duplicate shared components.
The one safe exception is L156, whose extension-commerce scope is what makes the 2-lane limit usable.

## 8. Resume

- **Next action for the lead:** wait for L142's merge + fresh reset + RFC final walk; then dispatch
  L134 from the L142 head with the brief above and run V-AI in parallel (verification only).
- **Then:** L145 (with L156 as the optional second heavy lane if it is still unmerged), then L146.
- **Baseline command:** `git fetch origin; git rev-parse --short origin/main` — expect the L142 merge
  revision (currently `origin/main` is `c0674c98`, L142 not merged). Reuse worktree L64 after its
  L142 branch is merged/tagged; otherwise use a free merged worktree and respect the 3-slot cap.
- **Pending decisions:** D-1 (content history/attribution), D-2 (route reorder → Phase 2), D-3 (IdP
  active sessions), plus confirm the revised sidebar grouping for L145.
