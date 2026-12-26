# Admin UX research — menu-by-menu recommendations, OSS precedent and an AI-native top bar

**Status:** research and recommendations only — **no product code, seed, contract, permission or test
was changed for this set.**
**Date:** 2026-12-25.
**Baseline:** `main` at `91a362dde598cb97f6096f428301fba6714b4655`.
**Method:** source-read of the admin registry seeds, the admin shell, the manifest projection and the
admin panel components; plus primary-source product documentation fetched on the same day. No live
browser capture was taken — the local surface returned 401 and no credential was requested. Claims
about current behaviour are therefore **code-read evidence**, not screenshots.

This set extends the accepted decisions in:

- [admin overview research](../2026-12-14/RESEARCH-ADMIN-OVERVIEW-OSS-PRECEDENT.md) and
  [its implementation decision](../2026-12-14/DECISION-ADMIN-OVERVIEW-EXTENSION-PANELS.md)
- [content entries UX review](../2026-12-16/UX-REVIEW-CONTENT-ENTRIES.md)
- [workflow identity / admin UX review](../2026-12-15/UX-REVIEW-WORKFLOW-IDENTITY.md)
- [AI settings IA and model picker](../2026-12-25/DECISION-AI-SETTINGS-IA-AND-MODEL-PICKER.md) and
  [its OSS precedent research](../2026-12-25/RESEARCH-OSS-AI-SETTINGS-PRECEDENT.md)
- [access workspace analysis](../2026-12-24/ADMIN-PEOPLE-ACCESS-UX-ANALYSIS.md) and
  [my-account lane plan](../2026-12-24/MY-ACCOUNT-LANE-PLAN.md)
- [session replay experience](../2026-12-15/DECISION-SESSION-REPLAY-EXPERIENCE.md)

### Reopenings (owner decision required)

Three recommendations deliberately change a previously accepted IA/scope decision. They are called
out here so a reader does not mistake them for settled direction; this set changes no decision.

- **R1 — personal inbox placement.** The accepted 2026-12-14 overview added the Dashboard "Your
  notifications" section, and the accepted 2026-12-25 AI-settings decision keeps the Integrations
  "In-app inbox" tab. This set proposes removing both after a shell inbox exists, because they are
  the same personal feed in two wrong contexts. If that is rejected, the interim state must keep
  them pointing to one inbox and must not create divergent copies.
- **R2 — personal notification preferences.** The My-account RFC explicitly keeps notification
  preferences out of My account and with their current notifications owner. This set proposes an
  in-admin personal preferences destination once the top bar ships, because the profile and inbox
  should not send staff to storefront chrome for a personal setting. If rejected, the profile/inbox
  settings links should open the existing `/account/communication-preferences` page instead of
  adding a second form.
- **R3 — content entry history/attribution.** The accepted content review's D6 excludes new
  author/editor attribution. UX-CONTENT-02 proposes a History/restore side panel; that needs a new
  owner decision and is not part of the accepted content scope. UX-CONTENT-05 stays within the
  accepted scope (locale coverage only).

## 1. Read this first — ten findings

1. **The biggest shell gap is the missing global utility bar.** The desktop `AdminShell` has no top
   row at all; only the mobile breakpoint gets a bar, and it contains just a hamburger and the product
   name. There is no notifications bell, no profile menu, no global search / command palette and no
   single "Ask AI" entry. Personal settings and sign-out live at the bottom of the sidebar. The
   seeded shell spec also carries `account`/`accountItems` props that `AdminShell` ignores; the
   manifest itself carries labels, not an `account` object.
   Evidence: `packages/client/src/admin/components/shell/AdminShell.tsx:129-162` (mobile only),
   `packages/layout-defaults/src/specs.ts:169-170` (unused shell-spec account props), and
   `packages/contracts/src/platform-admin.ts:457-478` (manifest shape). **Recommendation: build the
   top bar as shell chrome, not per-panel spec** — see
   [ADMIN-UX-TOP-BAR-INBOX-PROFILE.md](ADMIN-UX-TOP-BAR-INBOX-PROFILE.md).
2. **Notifications are in three places and none is the primary one.** The dashboard has a "Your
   notifications" section that links to the storefront account page; Integrations has an "In-app
   inbox" tab describing the same feed; the storefront `/account/notifications` is the only full
   inbox. The server already has the supporting surface — unread count, cursor list, mark-one,
   mark-all and a user-scoped SSE stream — so this is an IA problem before it is a backend problem.
   Evidence: `AdminHome.tsx:288-335`, `adminIntegrationsSpec` labels
   (`integrationsTabsLabels.inboxTabDescription`), `packages/server/src/domains/notifications/http/api.ts:490-560`,
   `delivery/in-app.ts:61-64`. **Recommendation: one personal inbox, surfaced from the top bar; remove
   the duplicate Integrations tab and the dashboard copy.**
3. **The current "Layouts" authoring experience is raw JSON.** The tenant-facing detail screen is a
   24-row `<textarea>` for `specJson`, a `contentRef` text input with a `product:uuid` placeholder,
   and "json-render spec (JSON)". The accepted visual editor exists, but this admin panel does not
   link to it — the "New layout" flow navigates to the same JSON route. Evidence:
   `packages/client/src/admin/components/layout/LayoutEntryAdmin.tsx:493-594`, route
   `/admin/layout/:templateName` in `admin-registry-seed-data.ts:395-405`. **Recommendation:
   visual editor is the normal path; JSON becomes a collapsed "Advanced" view.** This is a P1
   user-facing gap and likely the single largest UX mismatch in the console.
4. **Notifications are not actionable yet.** The inbox item has `title`, `body`, `trigger`,
   `metadata`, `readAt`, `createdAt`; it has no explicit destination, category or priority. At the
   same time, the main operational alerts (failed deliveries, failed runs, review requests, forms
   awaiting payment, team MFA gaps) live on the dashboard's "Needs attention" list. The inbox and
   the task queue should share a vocabulary and a link target, or the bell will be a read-only feed.
   Evidence: `packages/contracts/src/notifications.ts:47-63`;
   `packages/server/src/composition/admin-overview.ts:327-371`; the client agent extras in
   `packages/client/src/core/actions/overview.ts`. See the top-bar proposal for the minimal contract
   addition and the v1 no-contract fallback.
5. **Several surfaces keep state in component state, so browser Back, refresh and sharing lose the
   user's place.** Forms has a `view` union across list/edit/logic/submissions/share/AI with no URL
   state; Workflows has `My workflows | Generated | Run history` tabs with no URL state; Orders opens
   a detail inline with no order route; Integrations has four tabs that are not addressable.
   Evidence: `FormsAdmin.tsx:154` and `:525-768`, `WorkflowsAdmin.tsx:47` and `:130-141`,
   `orders-admin.tsx:39` and `:112-125`, `IntegrationsTabs.tsx:22`. **Recommendation: any tab that
   represents a durable job ("Submissions", "Run history", "Webhooks") gets URL state.** This is the
   cheapest cross-cutting UX fix after the top bar.
6. **The app has strong task primitives, but two high-value AI flows are hard to find.** The agent
   review queue, agent policy, agent create, agent run and the AI & LLM console are all `nav: false`
   or nested under settings, while the dashboard exposes only aggregate "Drafts to review". The
   review request is a link to a run, not an actionable preview. Evidence: seed routes
   `agents.review` / `agents.create` / `agents.run` (`nav: false`), `agentReviewQueueLabels`.
   **Recommendation: an "Needs review" entry in the top-bar inbox and a two-pane review queue.**
7. **Feature flags expose a toggle but not the flag.** The API/DTO supports type, default value,
   targeting rules, evaluation history and archiving; the component renders every flag but gives
   only boolean rows a write control, uses the first targeting rule as "the value", has no
   search/filter, no detail, no audit and no rollback. Evidence:
   `packages/contracts/src/flags.ts:18-39, 200-220`; `FeatureFlagsAdmin.tsx:20-23, 124-160`.
   **Recommendation: list + detail + targeting + evaluation + audit.** This is P1 for any tenant
   actually using targeting.
8. **AI-native is currently "AI in isolated corners", not a system.** Forms has Describe it / AI
   authoring, Workflows has an AI panel, Agents has Create with AI, and AI & LLM has providers and
   models. There is no quiet global entry, no common preview/approve/undo pattern, no "explain this"
   for flags/traces/orders/audiences, and no shared vocabulary for generated content. The accepted
   workflow decision already established the right shape: a single AI affordance in context, a
   reviewable draft, and human publication. See
   [ADMIN-UX-AI-NATIVE-PATTERNS.md](ADMIN-UX-AI-NATIVE-PATTERNS.md).
9. **Safety is inconsistent where the consequences are real.** Refund, cancel, purge and default
   language changes use browser `window.confirm()` or rely on one-line labels; publish/archive
   dialogs vary by surface. Forms cannot be previewed before publish; "New layout" leads to JSON;
   "Purge" is a destructive platform action near release controls. The safety pattern should be
   explicit about scope, amount, affected routes/users and irreversibility. This is an experience
   risk even though server guards exist.
10. **The visual language is good but the page-level system is not shared.** Admin page widths range
    from `max-w-2xl` to `max-w-5xl` and `max-w-4xl`; some panels duplicate the shell's page title in a
    card; some have top-right refresh/pagination and some have card-owned actions. Prior analysis
    already measured the fixed-width problem for Access. **Recommendation: one page frame (title,
    description, primary action, toolbar, content) and one standard table/list state machine.** Do not
    spend the next round on more individual card styling.

## 2. What is already good — keep it

- **Dashboard** is a real permission-filtered overview, not a link grid: attention, setup, metrics,
  activity, notifications, backlog and system status. It already follows the attention-first
  precedent. Do not restart this.
- **Content entries** delivered its master-list model: server-side search/filter/sort, full-canvas
  list, dedicated editor, URL state, unsaved-changes guard, mobile layout. Keep those invariants.
- **Workflows** has the approved identity model (workflow id + display name), dedicated editor,
  canvas default, working draft, version history, generated tab and AI proposal flow.
- **Forms** has a real field contract, logic editor, published revision pinning, bulk submission
  actions, exports, share/QR and AI draft-with-diff. Its information architecture has good bones.
- **AI & LLM** is already split from Integrations and offers a searchable, paginated model picker
  with provider grouping and default-route clarity. Use that as the pattern for other settings.
- **Access** is one area with People / Teams / Folder access tabs, URL-addressable tabs and a
  person drawer. The prior analysis's "list-first, principals vs permissions" shape is right.
- **Session replay** has a playable-only list, `?session=` deep links, timeline, retention and a
  diagnostics drawer. Keep "human evidence first, storage internals last". One accepted detail is
  still missing: search/date filters are not part of the URL (see UX-REPLAY-01).
- **Agent policy** already has effective tools, per-agent caps, inherited/overridden state and kill
  switches. The gap is language and placement, not missing controls.

## 3. Inventory — every seeded admin menu item

Routes and sections below are the current seed, not a proposed nav. The "priority" is the first UX
priority for that item; it is a recommendation, not an incident severity.

| Section / item | Route | Current surface in one line | First UX move | Priority |
|---|---|---|---|---:|
| **Navigation** | | | | |
| Dashboard | `/admin` | Attention → setup → metrics → activity → notifications → backlog/status | Move personal notifications to the top bar; humanize activity; add a "what changed" orientation | P2 |
| Routes | `/admin/routes` | Search/filter table of paths, locales, layouts, content, status; preview opens the visual editor | Add "Open live" and "Duplicate for locale"; replace raw preview confusion with preview vs live labels | P2 |
| Content | `/admin/content` | Master list, filters, dedicated editor, URL state, unsaved guard | Folder-label fallback, optional history/preview, AI draft/translate | P2 |
| Forms | `/admin/forms` | One panel with list/edit/logic/submissions/share/AI views | **Add preview/test before publish**; URL-addressable views; a Summary tab | P1 |
| Workflows | `/admin/workflows` (+ `/:workflowId`) | List, generated tab, run history; dedicated editor | URL-addressable tabs; failed/waiting-first runs; AI explain failed run | P2 |
| Layouts | `/admin/layout` (+ `/:templateName`) | List and **raw JSON spec editor** | **Visual editor as default**, JSON behind Advanced; previews and route usage | P1 |
| Orders | `/admin/orders` (+ `/:orderId`) | Filters, table, inline detail, inline cancel/fulfill/refund forms | Dedicated detail URL; consequence-preview dialogs; activity timeline | P1 |
| **Settings** | | | | |
| Auth settings | `/admin/settings/auth` | Providers, password/sign-up/MFA/avatar policy, login branding | Remove internal IdP/Content jargon; provider status; test sign-in/preview | P2 |
| Languages | `/admin/settings/languages` | Site locale registry and guided default-language migration | Rename to "Site languages"; coverage and translation status; AI drafts with review | P2 |
| Site domain | `/admin/settings/domain` | One site-address field with cache warning | Confirm move with before/after, open/copy URL, optional redirects; verify status | P1 |
| Integrations | `/admin/settings/integrations` | Four tabs: Email & delivery, In-app inbox, Webhooks, External OAuth | Remove the personal inbox tab; deep-link tabs; connection status/test; delivery detail | P1 |
| Access | `/admin/settings/access` | People / Teams / Folder access tabs | Keep; add effective-access explanation and reviewed danger actions | P2 |
| Audiences | `/admin/settings/audiences` | Rule builder, audience versions, bindings, performance | Rule-in-words, matching preview, history, "where used"; plain language | P2 |
| **AI** | | | | |
| AI & LLM | `/admin/settings/ai` | Five tabs: Providers, API keys, Models, Policy, Usage (accepted direction) | Finish the accepted IA; make default route and credential source unambiguous | P2 |
| Agents | `/admin/settings/agents` (+ review/policy/create/run) | Registry, review queue, create-with-AI, policy, run workspace | **Actionable review queue** + top-bar entry; plain-language policy; kill switch prominence | P1 |
| **Observability** | | | | |
| Analytics | `/admin/settings/analytics` | Raw event pages and counts, refresh/paging | Move from event log to questions: date range, top pages/events, insight views | P2 |
| Feature flags | `/admin/settings/flags` | Boolean list; first rule used as value | **List + detail: targeting, variants, evaluation, history, stale state** | P1 |
| Session replay | `/admin/settings/replay` | Playable-only list, date/search (local state), player, timeline, retention, diagnostics | Put search/date in the URL; add outcome filters, privacy masking visibility, cross-link to traces | P2 |
| Traces | `/admin/settings/traces` | Trace list + inline waterfall + "Open in Jaeger" | Query builder, URL state, span timeline (not just indent), error-first sort | P2 |
| **Account** | | | | |
| My account | `/admin/settings/account` | Identity, role, abilities, display language, MFA/password, avatar, notification link | Profile menu; direct notification prefs; session/security clarity | P2 |
| My account (platform) | `/admin/platform/account` | Platform identity, display language | Keep one personal account pattern across surfaces | P3 |
| **Platform** | | | | |
| Admin platform console | `/admin` (platform) | Tenant list + schedules + release/purge/backfill controls | Overview first; tenant rows; schedules in plain language; move rare release tooling behind Details | P2 |
| Admin panels & routes | `/admin/platform/admin-routes` | Tables, CRUD, JSON spec, publish/version history | Simple metadata form vs Advanced spec; "who sees this" impact; preview/rollback | P2 |
| Platform LLM | `/admin/platform/llm` | Platform-wide provider/model console | Reuse the accepted AI console; no second mental model | P2 |
| Admin fallback language | `/admin/platform/language-fallback` | Platform fallback language card | Group as a platform setting; explain resolution with a concrete example | P3 |

**Other features without their own seeded menu row:** the agent create/review/policy/run sub-routes,
platform onboarding, the schedules section inside the platform console, the visual editor, the public
form page, storefront account pages, login/signup, and the top-bar inbox itself. They are covered in
the area docs, the timeline in [ADMIN-UX-TOP-BAR-INBOX-PROFILE.md](ADMIN-UX-TOP-BAR-INBOX-PROFILE.md)
and the AI patterns doc.

## 4. Cross-cutting findings

### 4.1 Shell and navigation

| ID | Finding | Recommendation |
|---|---|---|
| UX-GEN-01 | No desktop top bar. Mobile bar exists but only holds menu/product name. | Add one shell-owned top bar: search/commands, notifications, profile; keep page title in the page header. |
| UX-GEN-02 | Sidebar has labels only; no icons, badges, collapse rail or search; section collapse state is local and not persisted. | Add icons + a collapsible rail + persisted collapse; show counts for real work queues (reviews, failed deliveries) only when they are actionable. |
| UX-GEN-03 | The top section is an intentionally unlabeled primary work list, but its internal name is `Navigation` and the later groups mix jobs: Feature flags sit with analytics under `Observability`, Audiences sits in `Settings`, Account is a work-style group, and Settings is ordered before AI/Observability rather than last. | Keep primary work flat (no Authoring wrapper); use domain groups AI, Targeting (Audiences + Feature flags), Observability (Analytics/Session replay/Traces); put Settings last as cross-cutting config; move Account to the profile menu; Platform is a separate console. No new levels; validate route order. See [sidebar IA research](../2026-12-26/ADMIN-SIDEBAR-IA-OSS-PRECEDENT.md). |
| UX-GEN-04 | "Routes", "Layouts" and "Content" are three overlapping mental models; "Routes" is not where editors think pages are. | Explain each in one sentence in its header and cross-link; the long-term move is a "Pages & routes" entry point over the same three objects. Do not merge data models. |
| UX-GEN-05 | Account settings, storefront link and Sign out are duplicated/competing at the bottom of the nav. | Move Sign out and storefront link into the profile / workspace menu; keep the sidebar for navigation only. |

### 4.2 Page anatomy and list behavior

| ID | Finding | Recommendation |
|---|---|---|
| UX-GEN-06 | Page widths and titles are not shared: some panels actually use `max-w-2xl`, others `max-w-4xl`/`max-w-5xl`, some duplicate the shell title inside a card. | One page frame: header (title, description, primary action, secondary overflow), toolbar (search/filters), content. Data surfaces use the full canvas; forms may use a reading column. |
| UX-GEN-07 | Tables are sometimes `DataTable`, sometimes raw `table`/card lists; loading is often plain text, not a stable skeleton; empty states vary. | One state machine per list: loading skeleton, empty with next action, no-matches with Clear filters, inline error with Retry, pagination footer; use the shared table for dense records. |
| UX-GEN-08 | Tabs and detail views are often component state rather than URL state. | Any durable view (submissions, run history, webhooks, integrations, orders) gets a URL; refresh/Share/Back must preserve it. |
| UX-GEN-09 | Raw implementation vocabulary leaks into operator copy: `contentRef`, `json-render spec`, `ZITADEL`, `auth_provider`, `normalized page or route`, `registered activity`, `product:uuid`, `release uuid`, raw IDs. | Keep model/user terms in primary UI; move implementation names to helper text, Advanced, or a linked developer doc. Never show an internal id when a readable name exists. |
| UX-GEN-10 | No global search or command palette. Finding a known object (a route, form, order, workflow, agent, setting) requires knowing its menu. | Ship a scoped command palette (`Ctrl/Cmd+K`): navigate, search the current surface, run safe commands, and "Ask AI" with the current page as context. See the top-bar doc. |

### 4.3 Safety, trust and permissions

| ID | Finding | Recommendation |
|---|---|---|
| UX-GEN-11 | Destructive or high-impact actions are inconsistent: browser `confirm()`, generic labels, hidden consequences. | A consequence dialog pattern: what changes, how many routes/users/orders, whether it is reversible, required reason for money/security actions, cancel as default focus. Publish/archive keep their own dialogs. |
| UX-GEN-12 | Preview vs live is not a shared concept; several features use "preview" for an editor, a browser session, or a read-only view. | One icon/label pair: **Preview draft** (never public) vs **Open live** (public). Put both where a user would look for a result: Routes, Layouts, Content, Forms, Workflows. |
| UX-GEN-13 | Permission states sometimes look like an empty page or generic failure rather than "you can view, you cannot change". | On a denied write control, say what is read-only and who can change it. On a denied page, name the area and link to the account access summary. Do not hide an entire route if a personal settings path is available. |
| UX-GEN-14 | Unsaved changes are guarded in Content but not consistently elsewhere. | Keep one dirty-state guard for any editor with a persistent Save, and show "Saved / Unsaved" in the editor header. |
| UX-GEN-15 | Freshness/trust is missing for analytics, traces, replay and usage: no "as of" time, and no statement of what data range is being shown. | Add "Updated <time> · <range>" near refresh and an explicit data-lag note when analytics storage is unavailable. |

### 4.4 AI-native baseline

| ID | Finding | Recommendation |
|---|---|---|
| UX-GEN-16 | AI is a feature in Forms, Workflows and Agents, but not a consistent assistive layer. The user cannot ask "why?" on most operator screens. | One quiet entry + contextual actions, all with a reviewable draft and explicit Apply/Publish. Never auto-run or auto-publish. Full patterns in [ADMIN-UX-AI-NATIVE-PATTERNS.md](ADMIN-UX-AI-NATIVE-PATTERNS.md). |
| UX-GEN-17 | AI-generated content has no shared "where did this come from?" surface in most panels. | A provenance strip on AI-assisted edits: agent/model, run id, sources used, generated time, and the human who applied it. The human remains the publisher. |
| UX-GEN-18 | Agents' most important operator job — reviewing drafts — is buried behind a `nav: false` route and a link in the registry. | Surface "Needs review" in the top-bar inbox and on the Agents landing page; make review action possible from the inbox. This is the strongest AI-native UX opportunity in the product. |

## 5. Priority sequence

**P1 — fix the primary job before adding polish**

1. Admin top bar + personal inbox + profile menu (shell-owned), with the existing notification APIs;
   add action destinations to the inbox contract.
2. Layouts: visual editor as the primary authoring path; raw JSON behind Advanced; previews.
3. Validate and give consequences to high-impact actions: site rename, order cancel/refund,
   platform purge, default-language change.
4. Forms: draft preview/test submission; URL-addressable views.
5. Feature flags: detail, targeting, variants, evaluation, history, stale/owner.
6. Agent review: actionable two-pane queue, accessible from the top bar.

**P2 — make operator work predictable**

7. URL state for Workflows/forms/integrations/orders; deep links to details.
8. Audit trail and activity on orders, flags, auth, domains and admin routes.
9. Analytics/traces/replay query surfaces and freshness.
10. Auth settings copy and provider status; Languages naming and coverage; Audiences
    rule-in-words + "who matches" + history.
11. Platform console: overview, tenant-detail split, schedule builder, consequence dialogs.

**P3 — reduce friction and let the assistant help**

12. Cross-panel AI drafts, "explain this" actions, inline summary, provenance strip; a measured,
    permission-gated command palette rollout.
13. Empty/error/skeleton consistency and remaining copy polish.

## 6. What not to do

- Do not add a chat bubble to every page. The products this research looks at use AI at the point of
  intent, not as a permanent panel. Keep one global entry and contextual actions.
- Do not turn the home into a BI canvas or add news/vanity widgets. The attention-first home is
  already the strongest precedent-backed part of the console.
- Do not make `Layouts` "developer-only" as the resolution. The menu is tenant-facing; either hide
  the raw JSON from tenants or present the visual editor by default. A note saying "for developers"
  does not fix a menu that operators are told is theirs.
- Do not remove server-side validation, audits, CAS, permission checks or the publish gates to make a
  flow feel faster. The UX recommendations assume those guards stay.
- Do not over-promise snooze, archive or AI triage in the inbox before the endpoints exist. Ship
  unread/read/open first; add richer actions with server support, as in the staged plan.

## 7. Documents in this set

| Document | What it answers |
|---|---|
| [ADMIN-UX-ISSUE-REGISTER.md](ADMIN-UX-ISSUE-REGISTER.md) | Every finding with ID, priority, current evidence, recommended change and precedent. Use this for triage. |
| [ADMIN-UX-TOP-BAR-INBOX-PROFILE.md](ADMIN-UX-TOP-BAR-INBOX-PROFILE.md) | Top bar, notification inbox, profile menu, command palette, AI entry, mobile and accessibility, with v1/v2 scope and API gaps. |
| [ADMIN-UX-AREA-CONTENT-AND-COMMERCE.md](ADMIN-UX-AREA-CONTENT-AND-COMMERCE.md) | Dashboard, Routes, Content, Forms, Workflows, Layouts, Orders, visual editor. |
| [ADMIN-UX-AREA-SETTINGS-AND-AI.md](ADMIN-UX-AREA-SETTINGS-AND-AI.md) | Auth settings, Languages, Site domain, Integrations, Access, Audiences, AI & LLM, Agents, schedules. |
| [ADMIN-UX-AREA-OBSERVABILITY-AND-PLATFORM.md](ADMIN-UX-AREA-OBSERVABILITY-AND-PLATFORM.md) | Analytics, Feature flags, Session replay, Traces, My account, platform console, onboarding, admin panels & routes, platform LLM, fallback language. |
| [ADMIN-UX-AI-NATIVE-PATTERNS.md](ADMIN-UX-AI-NATIVE-PATTERNS.md) | The evidence-backed AI patterns, where to apply them, guardrails and anti-patterns. |

## 8. Sources (primary pages used; fetched on 2026-12-25 or in the prior research this set builds on)

Top bar / inbox / profile / command palette: [GitHub notifications inbox](https://docs.github.com/en/subscriptions-and-notifications/how-tos/viewing-and-triaging-notifications/managing-notifications-from-your-inbox),
[GitHub command palette](https://docs.github.com/en/get-started/using-github/github-command-palette),
[Linear Inbox](https://linear.app/docs/inbox),
[Linear notifications](https://linear.app/docs/notifications),
[Notion updates and notifications](https://www.notion.com/help/updates-and-notifications),
[Notion notification settings](https://www.notion.com/help/notification-settings),
[Vercel notifications](https://vercel.com/docs/notifications),
[Sentry Issues Inbox](https://docs.sentry.io/product/issues/inbox),
[Novu Inbox preferences](https://docs.novu.co/platform/inbox/configuration/preferences).

Authoring: [Strapi Content Manager](https://docs.strapi.io/cms/features/content-manager),
[Strapi Draft & Publish](https://docs.strapi.io/cms/features/draft-and-publish),
[Strapi Internationalization](https://docs.strapi.io/cms/features/internationalization),
[Formbricks Reading Survey Results](https://formbricks.com/docs/surveys/analysis/reading-results),
[Medusa Orders](https://docs.medusajs.com/user-guide/orders),
[Medusa order details](https://docs.medusajs.com/user-guide/orders/manage),
[n8n executions](https://docs.n8n.io/build/understand-workflows/understand-executions/view-all-executions),
[WordPress Site Editor](https://wordpress.org/documentation/article/site-editor),
[Puck documentation](https://puckeditor.com/docs).

Settings / access / AI: [Keycloak Server Administration](https://www.keycloak.org/docs/latest/server_admin/index.html),
[GitHub organization teams](https://docs.github.com/en/organizations/organizing-members-into-teams/about-teams),
[GitHub roles in an organization](https://docs.github.com/en/organizations/managing-peoples-access-to-your-organization-with-roles/roles-in-an-organization),
[PostHog cohorts](https://posthog.com/docs/data/cohorts),
[Unleash activation strategies](https://docs.getunleash.io/concepts/activation-strategies),
[Unleash feature flags](https://docs.getunleash.io/concepts/feature-flags),
[Novu Inbox preferences](https://docs.novu.co/platform/inbox/configuration/preferences),
[Coolify domains](https://coolify.io/docs/core/networking/domains),
[GitHub webhook deliveries](https://docs.github.com/en/webhooks/testing-and-troubleshooting-webhooks/viewing-webhook-deliveries),
[GitLab webhooks](https://docs.gitlab.com/user/project/integrations/webhooks),
[n8n credentials](https://docs.n8n.io/build/understand-workflows/create-and-edit-credentials).

Observability: [PostHog trends](https://posthog.com/docs/product-analytics/trends/overview),
[PostHog funnels](https://posthog.com/docs/product-analytics/funnels),
[PostHog session replay privacy](https://posthog.com/docs/session-replay/privacy),
[Sentry session replay](https://docs.sentry.io/product/session-replay),
[OpenReplay private mode](https://docs.openreplay.com/en/sdk/private-mode),
[Grafana Tempo trace search](https://grafana.com/docs/grafana/latest/datasources/tempo/query-editor/traceql-search),
[Jaeger time-range search](https://github.com/jaegertracing/jaeger/blob/main/docs/rfc/0027-time-range-semantics.md).

AI-native: [Notion slash commands](https://www.notion.com/help/guides/using-slash-commands),
[Linear Agent](https://linear.app/docs/linear-agent),
[Sentry Seer](https://docs.sentry.io/product/ai-in-sentry/seer),
[Supabase prompt-your-agent / connect card](https://github.com/supabase/supabase/pull/54165),
[PostHog cohorts via MCP](https://posthog.com/docs/data/cohorts),
and the existing [AI settings OSS research](../2026-12-25/RESEARCH-OSS-AI-SETTINGS-PRECEDENT.md).

## 9. Verification and limits

- All current-state claims were read from the cited source paths at baseline `91a362dd`.
- No screenshot or live-browser observation is claimed. A follow-up visual walk should confirm the
  shell gap, the layout JSON editor, the Forms view state and the notification destinations before
  implementation is scheduled.
- This set changes documentation only. It does not modify routes, seeds, contracts, labels or tests.
- Per the operating contract §4, the recommendations name the OSS precedent, the recommended shape
  and the rejected alternatives in each area document; the issue register is the triage entry point.
