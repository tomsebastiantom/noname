# Admin UX — observability, account and platform surfaces

**Status:** research and recommendations only. No code, route, seed, contract or label changed.
**Date:** 2026-12-25. **Baseline:** `main @ 91a362dd`.
**Covers:** Analytics, Feature flags, Session replay, Traces, My account (tenant and platform),
the platform console (tenants + schedules), platform onboarding, Admin panels & routes, Platform
LLM and platform fallback language.

**Method:** source-read of the seeded routes/specs/components and the prior session-replay, AI and
my-account decisions; primary-source product documentation. The recurring theme is **trust**: these
surfaces answer "what is happening?" and "who can do what?"; their numbers, explanations and
consequences must be current, linked and honest.

## 1. Analytics (`/admin/settings/analytics`)

### Current

A count table by event type plus a paginated raw event table (timestamp, event type, source,
truncated session id, schema id). Refresh and Previous/Next. There is no date range, filter, search,
chart, comparison, saved view or fresh-data label in the component.

### Findings

| ID | Finding | Recommendation | Priority |
|---|---|---|---|
| UX-ANALYTICS-01 | **This is an event log presented as analytics.** It answers "what events exist / show me rows", not "how many visitors, which pages, what is trending, where do people drop". | Lead with a small set of questions: overview (visitors/sessions/page views), top pages/events, and a trend over a selectable range. Keep the raw event table as an "Events" drill-down. PostHog's default insight is Trends; it also has Funnels. ([PostHog trends](https://posthog.com/docs/product-analytics/trends/overview), [PostHog funnels](https://posthog.com/docs/product-analytics/funnels)) | P2 |
| UX-ANALYTICS-02 | **Controls are too thin for the data.** No date range, event filter, page filter, search, or way to save a useful view. The table is all-or-nothing and technical (`sessionId` truncated, `schemaId`). | Add a time-range control, a page/event filter, and saved/recent views; make rows navigable to a session or trace; move schema ids into a detail. Do not expose internal ids as the primary row content. | P2 |
| UX-ANALYTICS-03 | **No "as of" time, data source or lag.** If ClickHouse is unavailable, the screen can look empty rather than stale/unavailable. | Show "Updated <time> · last 30 days · source" and a named unavailable state. Freshness is part of the answer, not chrome. | P2 |
| UX-ANALYTICS-04 | **AI has no natural-language entry here.** | An "Ask a question" box that converts to a visible, editable query/insight over the same dataset, with the date range and generated filter shown, would be AI-native. It must show the query and allow correction. Do not emit an unverifiable narrative. | P3 |

### Borrow

Grafana and PostHog keep the exploratory surface ("Explore"/"Insights") separate from the curated
home. PostHog's Trends default, date range, breakdowns and Funnels are the closest model:
question-first, with raw events as a secondary tool. ([PostHog product analytics](https://posthog.com/docs/product-analytics),
[Trends](https://posthog.com/docs/product-analytics/trends/overview), [Funnels](https://posthog.com/docs/product-analytics/funnels))

## 2. Feature flags (`/admin/settings/flags`)

### Current — an API-rich feature with a UI that exposes only a fraction

The DTO has `type`, `defaultValue`, `targeting` (priority + condition + value), `status`,
`schemaId`, `variantId`, timestamps; the route table offers evaluate, evaluate-batch, evaluation
history, stream ticket; the boundary supports archiving. The component:

- resolves the displayed value from the `priority === 0` targeting rule (or the first rule);
- renders a single boolean toggle, and only for `type === "boolean"`;
- has no search, filter, detail, targeting editor, rollout/variant editor, evaluation preview,
  audit history, archive flow or stale/owner state.

That means a non-boolean flag has **no write control at all**, and a targeted boolean flag can be
flipped by overwriting its first rule (`setBooleanFlagValue` sets `targeting` to one `always` rule).
This is not just missing polish; it can destroy targeting configuration if an operator uses the
only visible toggle.

### Findings

| ID | Finding | Recommendation | Priority |
|---|---|---|---|
| UX-FLAG-01 | **The toggle can overwrite targeting, and non-boolean flags have no write control.** The component renders every flag but only gives boolean rows a toggle. | Do not offer the quick toggle when a flag has non-trivial targeting, variants or a non-boolean type. The detail editor should edit the default and each rule explicitly; a quick toggle must only change the default on an `always` flag with no other rules, and should say so. | P1 |
| UX-FLAG-02 | **No list controls or status context.** No search/filter, no "stale"/owner/age, no row detail; raw keys dominate. | Searchable table by key/description/status; columns for type, state (On/Off/Partial), targeting summary, owner/tag, last changed, stale. Click opens a detail. | P2 |
| UX-FLAG-03 | **No detail, audit or rollback.** The API has evaluation history and archive; the UI has neither. | Detail page/tab: description, default value, targeting rules (priority-ordered), variants, an evaluation tester ("what would subject X get?"), evaluation history/audit, the current value, and archive with confirmation. | P1 |
| UX-FLAG-04 | **A flag change has no impact preview or confirmation for high-risk flags.** | For layout-bound flags or flags whose targeting/variants make the change broad, show a short "this will affect…" summary before apply; do not slow down safe boolean toggles with a needless modal. The effect of a rollout should be part of the rule, not a surprise. | P2 |
| UX-FLAG-05 | **No lifecycle hygiene.** | Add stale/expired state and cleanup guidance, following Unleash's `active` / `potentially stale` / `stale` model and expected lifetime. A flag list that never ages becomes permanent code debt. ([Unleash flags](https://docs.getunleash.io/concepts/feature-flags)) | P2 |
| UX-FLAG-06 | **No developer/operator bridge.** | Show copyable key/evaluation snippet and a link to use in a layout/workflow; label "key" clearly. Do not make operators guess whether it's an internal id or an API key. | P3 |

### Borrow

Unleash makes activation strategy, rollout percentage, stickiness and targeting explicit, and it
tracks flag lifecycle with a project status dashboard and audit events. PostHog ties flags to
cohorts/person properties and to the replays/events of the people who got them, so "did the rollout
work?" is inspectable. The AI-native version is not a chat toggle; it is a clear rule model plus an
evaluation preview. ([Unleash activation strategies](https://docs.getunleash.io/concepts/activation-strategies),
[Unleash flags](https://docs.getunleash.io/concepts/feature-flags),
[PostHog feature flags](https://posthog.com/docs/feature-flags))

### AI-native

"Who would get this?" should call the evaluation path, not a model's guess. "Explain this rule"
can translate a priority-ordered targeting structure into words. "Why is this flag stale?" can
summarize age/evaluation counts if those fields exist. AI must not author a rollout to 100% or
flip a flag without a human applying the rule.

## 3. Session replay (`/admin/settings/replay`)

### Keep

Most of the accepted experience is implemented: playable-only sessions, `?session=` deep links, a
list with search/date range, player + interaction timeline, retention tab and a diagnostics drawer.
One accepted detail is still open: search/date filters are local React state, not URL state
(`SessionReplayAdmin.tsx:96-106, 238-241`), although the accepted decision requires them in the URL
(`DECISION-SESSION-REPLAY-EXPERIENCE.md:350`). The "human evidence first, storage internals last"
rule is right. Do not add chunk/storage controls back to the primary list.

### Findings

| ID | Finding | Recommendation | Priority |
|---|---|---|---|
| UX-REPLAY-01 | **Search is by user id or email; filters beyond date and a session-level search are not available, and the search/date state is not in the URL.** Operators cannot ask "sessions with errors", "this page", "mobile", or "long sessions", and returning to a filtered list loses context. | Put search/date (and the selected tab) in the URL, as the accepted experience requires. Add outcome filters (error/rage/friction if captured), page, device/browser, duration and an "identified only" option. Keep user search, but accept a display name/email, not only an internal id. | P2 |
| UX-REPLAY-02 | **Privacy is a footnote, not an operator-facing trust statement.** The admin screen does not explain what is masked, what is recorded, or where to change consent/recording. | Add a "Recording & privacy" status/card: what is masked by default, whether text/inputs are captured, retention and playback links, and a link to the privacy settings/consent config. PostHog masks inputs by default and OpenReplay can mask/obscure at the source; the admin should make the chosen policy visible. ([PostHog replay privacy](https://posthog.com/docs/session-replay/privacy), [OpenReplay private mode](https://docs.openreplay.com/en/sdk/private-mode)) | P1 |
| UX-REPLAY-03 | **A replay is an island.** There is no link from a replay to the matching trace, error or form submission; operators switch menus and copy ids. | Cross-link session ↔ trace/error/submission/order using the identifiers already captured; show them in a "Related" section. Sentry's replay explicitly ties interactions to errors, traces and logs on one timeline. ([Sentry session replay](https://docs.sentry.io/product/session-replay/web)) | P2 |
| UX-REPLAY-04 | **No "needs attention" entry.** Replay is browsed manually; a session with a failed action/error may not be surfaced. | Add a saved "Sessions with errors / struggled" view if the captured events support it, and link from dashboard/traces. Do not invent a friction score without a definition. | P2 |
| UX-REPLAY-05 | **AI has no summary.** | Offer "Summarize this session" on the player (read-only), citing the timeline events and respecting masking. Never expose masked text or infer PII. | P3 |

### Borrow

PostHog's session replay can be filtered by person/page properties and its privacy controls mask
inputs by default with granular unmasking; Sentry's replay ties interactions, network, DOM, console
and errors into one timeline. Those are the two poles: privacy-safe capture and evidence linkage.
Noname already has the latter partially; make the privacy posture visible. ([PostHog privacy](https://posthog.com/docs/session-replay/privacy),
[Sentry replay](https://docs.sentry.io/product/session-replay/web))

## 4. Traces (`/admin/settings/traces`)

### Current

A list of traces (time, trace id, root operation, duration, spans, status), a detail pane with an
indented span list with collapsible tags, copy trace id, and "Open in Jaeger" when configured.
`?traceId=` deep-links a trace.

### Findings

| ID | Finding | Recommendation | Priority |
|---|---|---|---|
| UX-TRACE-01 | **No query surface.** Only Refresh; no service/operation/status/duration/time filter or search. In a real incident, the list is not usable. | Add a query builder over the fields the backend supports: service, operation, status, duration min/max, time range, trace id; put the query in the URL; allow saved/recent searches. Grafana Tempo's Search builder is the closest precedent (dropdowns/fields generate a query that can be copied). ([Grafana Tempo search](https://grafana.com/docs/grafana/latest/datasources/tempo/query-editor/traceql-search)) | P2 |
| UX-TRACE-02 | **The waterfall is a nested list, not a timeline.** Depth indentation shows hierarchy but not where time went or the critical path. | Render time bars against the trace duration with a highlighted critical path, plus an errors-first view. Keep the tree as an expandable alternative. Jaeger's trace detail is the familiar reference. | P2 |
| UX-TRACE-03 | **No correlation to logs/replay/errors.** | Add "Related" links (session replay, error event, job/workflow run, order) wherever identifiers exist. Sentry's trace/replay/error linkage is the benchmark. | P2 |
| UX-TRACE-04 | **Errors are not the default lens.** | Sort/filter errors first or add an "Errors" toggle; show the error status and error count at the top of the detail. | P2 |
| UX-TRACE-05 | **No AI explanation.** | "Explain this trace" can cite the slow/error span and its attributes. It must not guess a cause outside the captured evidence; provide "Open in Jaeger" for the raw. | P3 |

### Borrow

Grafana Tempo's Search builder lets an operator assemble a query from fields and optionally copy it
to the query editor; Jaeger supports search by service/operation/tags/duration/time. The operator
metaphor should be **find, then explain**, not a list with a refresh button.
([Grafana Tempo](https://grafana.com/docs/grafana/latest/datasources/tempo/query-editor/traceql-search),
[Jaeger time-range search](https://github.com/jaegertracing/jaeger/blob/main/docs/rfc/0027-time-range-semantics.md))

## 5. My account (`/admin/settings/account`, `/admin/settings/security`)

### Current

Identity (name, email, role), abilities, MFA/password, avatar, display name, display language and
notification preferences link. Self-service is available to every signed-in user. The security route
is an alias of this page.

### Findings

| ID | Finding | Recommendation | Priority |
|---|---|---|---|
| UX-ACCOUNT-01 | **Personal notification preferences are a link out to the storefront** (`/account/communication-preferences`), while the inbox is a third place. | Make the notification preferences an in-admin personal section or route; the top-bar profile and inbox footer link there. The storefront may reuse the same data, but the admin should not send staff to storefront chrome for a personal setting. | P1 (with top bar) |
| UX-ACCOUNT-02 | **"What you can open" is chips, not links.** It tells the user which areas are available but makes them copy the name and find it. | Make each ability a link to its panel; keep the "server lets this session open" hint. | P2 |
| UX-ACCOUNT-03 | **Role labels are product terms, not capability statements.** A user cannot answer "what can I do?" from "editor" alone. | Add a short "what this role can do" expansion in the identity card; keep the role badge. Use the Access page's model explanation to avoid a third copy of permissions. | P2 |
| UX-ACCOUNT-04 | **No visible active-session/device control.** Keycloak's account console lets a person view device activity and end sessions; Noname offers password reset/MFA only. | Add a "Where you're signed in" section only if the identity provider exposes it; include "sign out other sessions" as a high-trust action. If not available, don't fake it. ([Keycloak Account Console](https://www.keycloak.org/docs/latest/server_admin/index.html)) | P3 |
| UX-ACCOUNT-05 | **Password reset is an email dispatch, but the result is a line of text.** | Make the result state explicit ("email sent to x", "no email on file", failure/retry) and keep the current no-email guidance. Do not log the user out or imply the password changed. | P3 |

### Borrow

GitHub's account settings separate Profile, Security, Notifications and Appearance; Linear's
Preferences hold personal notifications and account preferences. The lesson is not a new page
layout but **one predictable personal account entry point** with a profile menu that mirrors it.
([GitHub account settings](https://docs.github.com/en/account-and-profile/how-tos/account-settings),
[Linear preferences](https://linear.app/docs/account-preferences))

## 6. Platform console (`/admin` on the platform host)

### Current

The platform home-bearing panel includes the tenant list (slug/status/provisioning/purge/verdict/
release/invite), release promotion/rollback/history/backfill, delete/purge and a schedules section
(definition, cron expression, state, last run, run now, pause/resume, dry-run/go-live). This is
powerful operator tooling, but it mixes a work queue, release control and schedule administration on
one console page.

### Findings

| ID | Finding | Recommendation | Priority |
|---|---|---|---|
| UX-PLATFORM-01 | **One console page mixes tenant overview, release control and schedules.** The first screen does not answer "which tenant needs me?" before it shows control surfaces. | Make the platform home an overview: tenants needing attention, recent provisioning failures, schedule failures, release health. Keep tenant rows + links. Move releases/schedules into their own Settings/Operations surfaces or a tenant detail. | P2 |
| UX-PLATFORM-02 | **Tenant list lacks search/filter and "open tenant" context.** A platform operator manages many tenants; status/provisioning/verdict columns are raw. | Add search by slug, filter by lifecycle/provisioning/verdict, a "last active"/"recent error" signal, and a clear tenant-detail link. Keep destructive actions in the detail. | P2 |
| UX-PLATFORM-03 | **Release operations ask for a raw "release uuid" and offer "Backfill existing" in the list.** | Move release id/backfill to an explicit release operation panel with a human label/version picker and an explanation of the affected tenants; never expect a UUID as the primary input. | P2 |
| UX-PLATFORM-04 | **Schedules expose cron expressions and dry-run/live switches.** | Add a plain-language schedule builder ("Every day at 03:00", timezone), next-run preview, last result, and a dry-run-first recommendation. Keep cron as Advanced. | P2 |
| UX-PLATFORM-05 | **Destructive tenant actions are in the same table as routine row actions.** | Put "Purge tenant" behind a tenant detail Danger zone with a typed confirmation and the existing audit notice. The current `purgeConfirmMessage` says irreversible; make the scope (rows + IdP org) unmissable. | P2 |
| UX-PLATFORM-06 | **There is no clear "Platform view" badge in the top bar.** | The shell top bar should show "Platform" context, so an operator never mistakes a platform route for a tenant route. See the [top-bar proposal](ADMIN-UX-TOP-BAR-INBOX-PROFILE.md). | P2 |

### Borrow

Vercel separates team/account context from project work and exposes the team switcher at the top
left of the dashboard; Coolify separates application deployment/domains from system schedules and
notifications. For a platform operator, the strongest pattern is **overview → tenant detail →
explicit destructive action**, not all controls on one list. ([Vercel accounts](https://vercel.com/docs/accounts),
[Coolify domains](https://coolify.io/docs/core/networking/domains))

### AI-native

Platform-level AI can summarize which tenants are failing provisioning, with links. It must not
promote a release or purge a tenant. The operator's release/rollback controls are the last place
for a model to act directly.

## 7. Platform onboarding (`/admin/platform/onboarding`)

### Keep

The create flow requires an explicit default site language and an optional first-admin email; the
result shows provisioning steps, states, invite outcome and links back to the tenant/languages. It
rightly separates "tenant created" from "invite email queued" and warns when the IdP/language read
is unconfirmed.

### Findings

| ID | Finding | Recommendation | Priority |
|---|---|---|---|
| UX-ONBOARD-01 | **The result exposes the raw organization id.** It is useful to a developer, not to an operator; the tenant identity should be the slug/site. | Lead with slug + default language + state; move org id to a Details/copy line. Use the slug when linking. | P2 |
| UX-ONBOARD-02 | **A failed provisioning step has no labelled resume/retry in the result.** The page can refresh status, but it does not tell the operator what they can do next. | For a failed step, show the failed step, the safe next action (retry/resume via the server's supported path) or "wait / contact platform", and the exact object to reference. Do not re-create the tenant to retry. | P2 |
| UX-ONBOARD-03 | **The created site URL is not shown.** | Show the expected public address (slug) with Copy/Open once ready; if no site is live yet, say that. | P3 |
| UX-ONBOARD-04 | **No draft/persistence for a partially completed multi-step onboarding.** | If this is a one-page form, keep it; if it grows to steps, preserve a draft and let an operator resume. Do not add steps just to make a wizard. | P3 |

### Borrow

Provisioning flows that create a workspace (Vercel/Supabase-style) show each stage, a link to the
new resource and a restart-safe next action; the key is that **the tenant is already created**
once accepted, so an invite failure is not a creation failure. Noname's result already makes that
distinction; the missing part is an actionable failure state.

## 8. Admin panels & routes (`/admin/platform/admin-routes`)

### Current

Routes/Panels tabs, server-filtered search/status/surface, cursor paging, draft create/edit, publish,
archive, version history, a registry-backed capability select and a JSON spec editor with
validation/format. This is the most "developer" surface in the console, and correctly
platform-permission gated.

### Findings

| ID | Finding | Recommendation | Priority |
|---|---|---|---|
| UX-ROUTESMGR-01 | **The primary form is partly developer-facing.** `renderMode` (spec/capability), `spec` JSON, `panelKey`, `surface` and `requiredPermissions` are exposed in the same visual weight as title/order. | Split into **Route settings** (title, path, section, order, nav, surface, required permissions) and **Advanced** (render mode, capability, spec JSON). Keep validation; do not hide the fact that a spec is code-like. | P2 |
| UX-ROUTESMGR-02 | **No "who sees this?" impact before publish.** A route change affects role/tenant visibility, nav order and active nav; the surface and permissions are fields, not an outcome preview. | Before publishing, show the resulting sidebar for a representative role (platform/tenant, owner/editor) and the permission that gates it; show what is removed/renamed. This is a preview of data, not a screenshot. | P2 |
| UX-ROUTESMGR-03 | **Ordering is a number, not a draggable list.** Section and order determine the sidebar; editing numbers is error-prone. | Offer a section-grouped list with drag/reorder (or up/down accessible buttons) that writes the same order values, plus a "preview nav" mode. Do not add drag-only. | P2 |
| UX-ROUTESMGR-04 | **The version history is a panel, but no rollback-to-version action is obvious.** | Give each version "Restore as draft" (not direct live switch) and show a diff of changed fields. Keep publish separate. | P2 |

### Borrow

Strapi's admin customization exposes routes/panels through configuration and permits component
injection without asking every operator to edit JSON; WordPress menus provide a drag/reorder UI
with a visual arrangement. For a privileged meta-UI, a structured editor plus an explicit Advanced
JSON view is the honest pattern. ([Strapi admin panel customization](https://docs.strapi.io/cms/admin-panel-customization),
[Strapi content-type builder](https://docs.strapi.io/cms/features/content-type-builder))

## 9. Platform LLM (`/admin/platform/llm`) and admin fallback language (`/admin/platform/language-fallback`)

### Keep

Platform LLM reuses the accepted AI settings console; do not create a second provider mental model.
Keep credential source, default route and usage visible at the platform level, with platform-versus-
organization inheritance labelled. The existing fallback-language card clearly says it affects
admin labels and never site content.

### Findings

| ID | Finding | Recommendation | Priority |
|---|---|---|---|
| UX-PLATFORM-LLM-01 | **Platform and tenant LLM configuration are visually similar.** An operator can forget which level is being edited. | Label the surface "Platform LLM" persistently and show the inheritance rule ("tenants inherit platform defaults unless overridden"); no duplicate settings. | P2 |
| UX-LANGFALLBACK-01 | **The fallback language is abstract.** An operator cannot see which labels use it or what a language pack changes. | Show a concrete sample of resolved labels ("Save → Enregistrer") and the precedence (personal preference → platform fallback → base). Keep the "never site content" note. Group it under Platform settings, not the main platform nav. | P3 |
| UX-LANGFALLBACK-02 | **No link to the packs/language coverage.** | Link to the platform language-pack view/seed documentation; show the currently available packs and their last change. | P3 |

## 10. Recommended order of work in this area

1. **Feature flags** detail/targeting/evaluation/history — the current toggle can overwrite config.
2. **Replay privacy posture** visible in admin; cross-links to traces.
3. **Platform** overview/tenant detail split; purge/release controls in a danger/operations surface.
4. **Analytics** question-first overview + date range; freshness.
5. **Traces** query builder + waterfall + error-first.
6. **My account** notification preferences and ability links; role explanation.
7. **Platform onboarding** failure/resume state; raw ids; platform LLM/fallback polish.

## 11. Sources

- [PostHog product analytics](https://posthog.com/docs/product-analytics),
  [Trends](https://posthog.com/docs/product-analytics/trends/overview),
  [Funnels](https://posthog.com/docs/product-analytics/funnels)
- [Unleash feature flags](https://docs.getunleash.io/concepts/feature-flags),
  [activation strategies](https://docs.getunleash.io/concepts/activation-strategies)
- [PostHog feature flags](https://posthog.com/docs/feature-flags),
  [PostHog session replay privacy](https://posthog.com/docs/session-replay/privacy)
- [Sentry session replay](https://docs.sentry.io/product/session-replay/web)
- [OpenReplay private mode](https://docs.openreplay.com/en/sdk/private-mode)
- [Grafana Tempo trace search](https://grafana.com/docs/grafana/latest/datasources/tempo/query-editor/traceql-search),
  [Jaeger time-range search](https://github.com/jaegertracing/jaeger/blob/main/docs/rfc/0027-time-range-semantics.md)
- [GitHub account settings](https://docs.github.com/en/account-and-profile/how-tos/account-settings),
  [Linear preferences](https://linear.app/docs/account-preferences)
- [Keycloak Account Console](https://www.keycloak.org/docs/latest/server_admin/index.html)
- [Vercel accounts / team switcher](https://vercel.com/docs/accounts),
  [Coolify domains](https://coolify.io/docs/core/networking/domains)
- [Strapi admin customization](https://docs.strapi.io/cms/admin-panel-customization)

Repo evidence: `packages/client/src/admin/components/analytics/AnalyticsEventsAdmin.tsx`,
`flags/FeatureFlagsAdmin.tsx`, `packages/contracts/src/flags.ts`,
`replay/SessionReplayAdmin.tsx`, `traces/TracesAdmin.tsx`,
`account/AccountAdminForm.tsx`, `team/AccountSecurityForm.tsx`,
`platform/PlatformTenantsAdmin.tsx`, `platform/PlatformTenantOnboarding.tsx`,
`platform/AdminRoutesManager.tsx`, `platform/PlatformLlmAdmin.tsx`,
`schedules/SchedulesAdmin.tsx`, `packages/layout-defaults/src/labels.ts`,
`packages/seeding/src/profiles/platform/admin-registry-seed-data.ts`.
