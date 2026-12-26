# Admin UX — settings, access, audiences, AI and agents

**Status:** research and recommendations only. No code, route, seed, contract or label changed.
**Date:** 2026-12-25. **Baseline:** `main @ 91a362dd`.
**Covers:** Auth settings and login appearance, Languages, Site domain, Integrations (Email &
delivery, delivery log, contacts, Webhooks, External OAuth), Access (People, Teams, Folder
access), Audiences, AI & LLM, Agents (registry, create, review, policy, run). Schedules and
platform-owned settings are in
[ADMIN-UX-AREA-OBSERVABILITY-AND-PLATFORM.md](ADMIN-UX-AREA-OBSERVABILITY-AND-PLATFORM.md).

**Method:** source-read of the settings components and labels, the admin registry seed, and the
prior access/AI/my-account decisions; primary-source product documentation. The product makes
security and permission promises here — copy and consequence design matter as much as layout.

## 1. Auth settings (`/admin/settings/auth`)

This page combines Auth settings and Login appearance cards (`adminAuthSpec`). It covers social
providers, password sign-in/reset, customer sign-up, admin MFA, avatar visibility and login
branding.

### Keep

Passwords/secrets are never returned after save; providers are configured as one group; MFA and
avatar policy are explicit; login branding has its own save and a preview link. These are good
security-UX choices.

### Findings

| ID | Finding | Recommendation | Priority |
|---|---|---|---|
| UX-AUTH-01 | **Implementation vocabulary is in the operator copy.** The provider badge says "Configured in ZITADEL"; the save helper says it "registers providers in ZITADEL… and stores IdP references in platform settings"; a link instructs the operator to manage things in "Content → auth_provider"; the MFA helper names "Account security". | Primary copy in user terms: "Google sign-in — Configured" / "Save sign-in settings" / "Manage login methods on the Login appearance page". Keep the vendor/contract names in Advanced or a developer note. An operator should not need to know the identity vendor to turn on Google sign-in. | P2 |
| UX-AUTH-02 | **Provider state is a configuration badge, not a health state.** "Configured in ZITADEL" says where it is stored, not whether a user can actually sign in with it. There is no "Test sign-in" or last-checked state, and the primary page does not offer an "Open login page" next to the provider list. | Show `Configured` plus `Last tested`/`Test` and a link to the live login page for each enabled provider. Keep the test honest: a real sign-in round-trip may need a test account or a documented preflight; a simulated test must not say "working". | P2 |
| UX-AUTH-03 | **"MFA required for admin" does not show the enrollment path / blast radius.** The helper mentions enrolling at Account security, but the page does not say who is affected or what happens to admins who have not enrolled. | Before enabling, show "N admins have MFA; N do not. Enabling requires them to enroll; [review]". Do not auto-enroll or lock people out silently; the server's last-admin rules remain. | P2 |
| UX-AUTH-04 | **Public avatars are a privacy switch near ordinary settings.** There is a warning (good), but the change is visually the same weight as other rows and its cache delay is in helper text. | Visually group security/privacy-impacting switches and use a confirmation that says "anyone can fetch a profile photo; cache may keep serving one for up to 5 minutes". Keep the existing server prohibition on making admin avatars public where applicable. | P2 |
| UX-AUTH-05 | **Login appearance and sign-in methods are separate mental models on the same page**, with separate save actions but no summary of the current live login. | Keep the cards, but add a "How your login currently looks" summary/link and make the save scope obvious per card. The preview link is the right idea; make it visible from both cards. | P3 |

### Borrow

Keycloak separates authentication flows/policies from identity providers and makes "login with
Google" a brokered flow; it also treats password policies and required actions as distinct
concepts. The transferable rule is **don't mix where a setting is stored with whether it works**.
([Keycloak Server Administration](https://www.keycloak.org/docs/latest/server_admin/index.html))

### AI-native

Do not send provider secrets or raw policy data to a model. An optional "Explain this policy"
can describe the consequence of the toggles in plain language, and "What would change for admins?"
can list affected accounts without exposing credentials. Applying a change stays manual.

## 2. Languages (`/admin/settings/languages`)

The site locale registry already has the hard parts: one default, guided default change with a URL
impact review, conflict detection, missing-locale policy, remove impact counts, and a recall of
existing content. This is one of the strongest operator flows in the admin.

### Findings

| ID | Finding | Recommendation | Priority |
|---|---|---|---|
| UX-LANG-01 | **"Languages" is overloaded** across three concepts: site languages here, the personal admin "Display language" in My account, and the platform "Admin fallback language". | Rename this menu item **Site languages**. Keep "Display language" personal and "Admin fallback language" platform; the labels are fine once the entry points are distinct. | P2 |
| UX-LANG-02 | **There is no translation/coverage view.** The registry says which languages exist and how many routes are affected by a default change, but not whether a language's content is actually complete. | Add a per-locale coverage summary (routes/content with a published localized version vs missing) and an action to "show missing translations". Strapi shows a locale selector in the edit view and an explicit "fill in from another locale"; Noname can link the missing list to Content. | P2 |
| UX-LANG-03 | **Adding a language starts at the registry, not at the work it creates.** Operators may add a language and then discover every route/content is missing. | After adding a language, show a short next-step panel: "Add routes" / "Translate content" / "Set missing-page policy". This is guidance, not an automatic migration. | P2 |
| UX-LANG-04 | **No first-class AI translation review.** Strapi has an AI translation mode, including a warning that it can overwrite manual edits and that the default locale is the source of truth. | Offer "Draft translations for this locale" that creates drafts in Content, never publishes. Show source locale, overwrite warning and per-entry status. Keep the deterministic "fill from another locale" path. | P3 |

### Borrow

Strapi's internationalization settings list locales and default; in the content editor a locale
switcher lets an editor fill from another locale, and shared fields are locked with an explicit
"edit shared fields" confirmation. Strapi's AI translation warns that turning it on can overwrite
manual edits in other locales. Those are the right safety seams for Noname. ([Strapi i18n](https://docs.strapi.io/cms/features/internationalization))

## 3. Site domain (`/admin/settings/domain`)

### Current

One field ("Site address") plus a save button; changing it moves the old address to the new one
and invalidates the edge cache. A partial failure message says the rename may have landed.

### Findings

| ID | Finding | Recommendation | Priority |
|---|---|---|---|
| UX-DOMAIN-01 | **Renaming the public address has no consequence confirmation.** There is no before/after view, no list of what stops working, and no explicit note that the old address will no longer serve the site. The save is immediate. | Show current URL → new URL, say "the old address stops serving this site", and require an explicit confirm. If a server-side redirect/alias is later available, make it an opt-in alongside. | P1 |
| UX-DOMAIN-02 | **No open/copy/verify affordance.** The page shows an input, not the resulting public URL; operators cannot copy it or open it. | After a successful save, show the URL with Copy and Open; on load show the current live address. | P2 |
| UX-DOMAIN-03 | **Verification is implicit in the save.** There is no "last checked" or DNS/TLS state. Noname's slug is managed, so this is lighter than Coolify's custom domain flow, but the operator still needs to know the address is live. | Show "Live · checked 2 min ago" with a manual Refresh; if a check fails, show the address and the retry action without pretending the rename failed. | P2 |

### Borrow

Coolify separates the domain option (own domain / wildcard / test domain), DNS setup, protocol,
port/path, TLS, redirects and noindex; it tells the operator to verify resolution and the
certificate after redeploy. Noname's managed slug is a simpler product, but the **"what URL will
this produce, and is it live?"** feedback is universal. ([Coolify domains](https://coolify.io/docs/core/networking/domains),
[Coolify DNS](https://coolify.io/docs/core/networking/dns))

## 4. Integrations (`/admin/settings/integrations`)

### The tab model is good; the personal inbox tab is not an integration

The four tabs are Email & delivery, In-app inbox, Webhooks and External OAuth. The first is org
delivery configuration, the second is the signed-in user's feed, the third is outbound transport,
the fourth is connections. **Remove the In-app inbox tab**; it belongs to the top-bar inbox and the
storefront account. This set's [top-bar proposal](ADMIN-UX-TOP-BAR-INBOX-PROFILE.md) owns that
change. This is an explicit reopening of the accepted 2026-12-25 AI-settings IA, which kept the
tab; the owner must approve it. Until then, keep the tab pointing at the same personal inbox rather
than maintaining a copy.

### Keep

- Email & delivery: provider, from-address, delivery log with retry, contacts with consent and
  "Why send?" decision.
- Webhooks: subscriptions, signing secret note, outbound delivery log and retry.
- External OAuth: connection management as a separate group.
- The vault/secret statement (credentials are not returned).

### Findings

| ID | Finding | Recommendation | Priority |
|---|---|---|---|
| UX-INT-01 | **The In-app inbox tab duplicates a personal feed in an org integration page.** Its own description says it is "the same as Account → Notifications". | Remove it once the shell inbox ships (reopens the accepted AI-settings IA; owner decision). Keep only org delivery/transport; the top-bar inbox is the personal surface. | P1 |
| UX-INT-02 | **Tabs are local component state, not URLs.** A webhook failure cannot be linked directly from a notification or a teammate; refresh returns to Email. | Make the tab a URL (`?tab=webhooks`), preserve the tab when a delivery/retry succeeds, and deep-link each sub-section. | P2 |
| UX-INT-03 | **Provider setup has no test path or verified state.** An operator saves credentials; the page does not prove a message can be sent. | Add "Send test email" with a deliberate recipient and a clear result (sent/queued/failed), plus "Last verified" and provider status. Keep the secret out of the UI. This is standard for credential integrations: n8n tests a credential when saved. ([n8n credentials](https://docs.n8n.io/build/understand-workflows/create-and-edit-credentials)) | P1 |
| UX-INT-04 | **"Via Nango (when enabled on server)" exposes the connector vendor and server state.** | Describe the connection in product terms ("Connected with Google — last synced 10:20"); keep Nango as an implementation detail. If the capability is off, show a named unavailable state, not a parenthetical. | P2 |
| UX-INT-05 | **Webhook event choice is a comma-separated text field** (`order.paid, *`) with no catalog or validation until submit. | Replace with a searchable event picker plus "All events" as an explicit mode; show the list of selected events as chips. Offer "Send test event" before enabling a subscription. | P2 |
| UX-INT-06 | **Webhook delivery rows show status/event/attempts/HTTP, but not the response body/URL or a clear next action.** Retry exists; debugging failures is still guesswork. | Add a delivery detail drawer: endpoint, request/response headers and bounded body, attempt timeline, retry, and the subscription it belongs to. GitHub/GitLab expose the request and response and let an operator redeliver. ([GitHub deliveries](https://docs.github.com/en/webhooks/testing-and-troubleshooting-webhooks/viewing-webhook-deliveries), [GitLab webhooks](https://docs.gitlab.com/user/project/integrations/webhooks)) | P2 |
| UX-INT-07 | **Delivery lists only support a small set of filters; there is no recipient/trigger/search field or count.** | Add trigger, status and date-range filters plus a search on recipient/subject; keep retry on failed rows. Do not add a dashboard for its own sake. | P3 |
| UX-INT-08 | **Email & delivery copy mentions "Vault" and provider internals in primary UI.** | Say "credentials are stored securely"; keep the specific backend in an Advanced/help note. | P3 |

### Borrow

GitHub shows the delivery's request headers/payload, send time, received response and supports
redelivery; GitLab logs failed/successful deliveries and shows a two-day Recent events view.
n8n tests a saved credential and lets the credential be created from the node where it is needed.
The pattern is **connect → verify → observe deliveries → retry**. ([GitHub webhooks](https://docs.github.com/en/webhooks/testing-and-troubleshooting-webhooks/viewing-webhook-deliveries),
[GitLab webhooks](https://docs.gitlab.com/user/project/integrations/webhooks),
[n8n credentials](https://docs.n8n.io/build/understand-workflows/create-and-edit-credentials))

### AI-native

"Explain why this delivery failed" can summarize the response and retry history with links.
"Summarize bounces/consent blocks" can help a large list, but must not auto-suppress or change
consent. For webhooks, "why is this not firing?" should cite the subscription, event filter and
last delivery—not guess.

## 5. Access (`/admin/settings/access`)

The 2026-12-24/25 Access workspace is the right shape: one entry point, People / Teams / Folder
access tabs, URL-addressable tabs, list-first tables, a person drawer and a real role/scope
separation. It is already a big improvement. This section is about finishing trust.

### Findings

| ID | Finding | Recommendation | Priority |
|---|---|---|---|
| UX-ACCESS-01 | **The two authority models are still easy to confuse** ("role" from the identity provider vs organization grants vs content-team/folder bindings). The UI has an Access label but a normal admin cannot explain why a person can edit one folder and not another. | Add a short, always-visible model explanation and a **Why can this person edit this?** summary in the person drawer. Show team → folder → edit/publish bindings in plain sentences; link each binding to its rule. | P2 |
| UX-ACCESS-02 | **The existing access summary is incomplete and can mislead.** The recorded discovery `D-022` says the summary excludes direct document grants, the "managed in Content access" hint always renders, and the summary scans teams/bindings per page. | Make the summary complete before adding more access UI: include direct grants, remove the unconditional hint when not true, and keep the existing server-side authority. A UI that implies completeness but omits a grant is worse than no summary. Evidence is in `docs/progress/discoveries.md` (D-022). | P1 |
| UX-ACCESS-03 | **Inviting a person and assigning a role are on the same critical path as account lifecycle.** | Keep invite as an action, show pending/active state and the invited email in the list; make "resend" and "cancel invite" explicit (if the server supports them). Do not make an invite look like a created active user. | P2 |
| UX-ACCESS-04 | **Danger actions are mixed with ordinary edits.** Last-admin/protected-admin refusal messages exist; the visual treatment should make those refusals stop and explain. | Use the shared consequence dialog and place the refusal inline at the row/drawer where the action is, with "why" (last admin / protected role) and the allowed next person to ask. Do not hide the action when it is impossible; disable with the reason. | P2 |

### Borrow

GitHub separates organization roles, team-level roles/membership and repository access; a team is
the unit for cascading permissions. Keycloak separates realm/client roles from groups. Both make
the **principal** a first-class page and the **permission model** a separate configuration surface,
which is what Noname's People/Teams/Folder tabs now do. ([GitHub teams](https://docs.github.com/en/organizations/organizing-members-into-teams/about-teams),
[GitHub organization roles](https://docs.github.com/en/organizations/managing-peoples-access-to-your-organization-with-roles/roles-in-an-organization),
[Keycloak roles/groups](https://www.keycloak.org/docs/latest/server_admin/index.html))

### AI-native

Use deterministic access reasoning first: "This person can edit Marketing because they are in
Content team (Marketing folder → edit)". The AI can phrase it; it must not infer unseen grants.
"Suggest a team for this new person" is a draft in the invite flow, never an automatic grant. The
access-summary completeness issue above must be fixed before an assistant is allowed to summarize
access.

## 6. Audiences (`/admin/settings/audiences`)

### Keep

The model is strong: reusable tenant-owned definitions; versioned rules; separate draft/validate/
activate; one active version per audience key; explicit bindings to page/locale/layout; separate
performance, with the honest "observational results only" note and sample suppression. The
storefront preview as an audience is a valuable safety net. Do not replace this with a raw SQL box.

### Findings

| ID | Finding | Recommendation | Priority |
|---|---|---|---|
| UX-AUD-01 | **The rule builder speaks implementation.** "Registered activity", "Registered field", "Supported operator", "Membership action", "Normalized page or route", "Approved registered goal event" require a data-model tutorial before a first rule. | Add a **Rule in words** sentence generated from the current draft: "Customers who did checkout_completed in the last 30 days AND plan = pro". Use the same plain language in the summary; keep technical identifiers in helper/Advanced. | P2 |
| UX-AUD-02 | **Validation checks the draft, but there is no "who matches right now?" preview and no version history view.** Activation deliberately does not backfill; the operator cannot see the likely audience or why a known test account would match before activating. | Provide a read-only matching preview (count and a bounded sample; no PII beyond the operator's permissions) and a "Would this visitor match?" tester for a signed-in test profile. Link the version to the storefront preview. PostHog cohorts have a History tab with who/what/when; use that for rule versions. ([PostHog cohorts](https://posthog.com/docs/data/cohorts)) | P2 |
| UX-AUD-03 | **No "where this audience is used" impact summary before archive.** Bindings are visible after selection, but activation/archive consequences are not one view. | On archive/version switch, show every page/locale/layout binding and how many would change; require a confirmation when live experiences are affected. Do not auto-unbind. | P2 |
| UX-AUD-04 | **The performance block disclaims causality well, but a first-time reader may not know what "served" vs "rendered" means.** | Add a one-line glossary and tooltip; use "shown to" / "rendered" consistently. Keep the observational note; don't remove it for polish. | P3 |
| UX-AUD-05 | **No natural-language draft path.** | "Describe who this audience is" should produce a **draft** rule using the registered activity/field vocabulary, with the same Validate/Activate gates. A natural-language explanation of a failed validation is also useful. Never let the model decide membership in a request. | P3 |

### Borrow

PostHog models cohorts as dynamic (condition-updated) or static (snapshot), shows a History tab
for criteria/name/type/manual edits, and supports creating a cohort from an insight or an MCP/AI
agent while the cohort remains a typed rule. Its docs warn that behavioral/lifecycle cohorts are
updated every 24 hours and cannot be used directly for some targeting; honesty about freshness is
part of the UX. Noname's "no backfill" is the same class of disclosure. ([PostHog cohorts](https://posthog.com/docs/data/cohorts))
Unleash separates targeting segments, gradual rollout and stickiness, making the "who" and "how
much" explicit. ([Unleash activation strategies](https://docs.getunleash.io/concepts/activation-strategies))

## 7. AI & LLM (`/admin/settings/ai`)

The accepted 2026-12-25 decision is the current direction: an AI destination with five tabs
(Providers, API keys, Models, Policy, Usage), provider cards with credential source and one default
route, connection-first setup (provider → credential → test → fetch/choose models), a
searchable/paginated multi-select model picker, and Agents outside Integrations. **Do not redo that
IA.** The recommendation here is to check that the operator-facing details of that decision are
visible in the UI:

| ID | Check | Recommendation | Priority |
|---|---|---|---|
| UX-AI-01 | Credential source and default route are unambiguous. | On every provider card show `Platform key` / `Organization key` / `No key`, tested/last-synced time, model count, and exactly one `Default route`; never label every provider "Active". | P2 |
| UX-AI-02 | Connection setup has a visible verification step and a manual fallback. | Keep Test connection → Fetch models → choose/allowlist → Save; show `Last synced`. Show a clear state if the provider has no `/models` endpoint. | P2 |
| UX-AI-03 | Model selection is manageable at catalog scale. | Searchable paginated picker, provider filter, multi-select across pages, selected count/chips, select page, clear, bulk enable/disable; no unbounded checkbox wall. | P2 |
| UX-AI-04 | Usage is independently discoverable. | Keep Usage as a sibling view (tokens/spend by provider, key/model/agent); label it with the time range and data freshness. | P2 |
| UX-AI-05 | Agents sit outside provider settings. | Keep Agents as a work surface; the AI settings page should link to "What agents can use" rather than duplicating agent creation. | P3 |

All provider/model specifics and sources are in the accepted
[AI settings decision](../2026-12-25/DECISION-AI-SETTINGS-IA-AND-MODEL-PICKER.md) and
[OSS research](../2026-12-25/RESEARCH-OSS-AI-SETTINGS-PRECEDENT.md). This set adds only the
AI-native framing: the assistant may explain a model choice, but it cannot change the default route
without a human action.

## 8. Agents (`/admin/settings/agents`, `/review`, `/policy`, `/create`, `/runs/:runId`)

### Current state

- Registry list, create-with-AI composer, review queue, policy and run workspace exist.
- The review queue is a list of open review requests with "Open run", requested-by/at, note, and
  explicit review-vs-apply permission copy. It does **not** show the draft, a diff or an action in
  the list; the run is the next stop.
- `agents.review`, `agents.policy`, `agents.create`, `agents.run` are all `nav: false`.
- Policy language includes "action ceiling per agent", "catalogue type", "may propose", "tenant
  switch", "agent switch", "kill switch". The controls and inherited/overridden semantics are
  otherwise good.

### Findings

| ID | Finding | Recommendation | Priority |
|---|---|---|---|
| UX-AGENT-01 | **The review queue is a table of links, not a review workspace.** An operator must open each run to understand what changed, then come back. The queue also has no count or "needs me" grouping. | Build a two-pane review queue: list grouped by **Needs my review / Waiting on someone else / Ready to apply**, selected item preview with draft diff, provenance (agent, model, sources, run), note, and actions (Open run, Request changes, Approve, Apply) gated by the existing permissions. Model it on Sentry's Inbox sections + preview pane. | P1 |
| UX-AGENT-02 | **The highest-value agent work is hidden from navigation.** Review, create and runs are not sidebar items; entering them requires knowing the dashboard/registry route. | Put a **Needs review** entry in the top-bar inbox and an Agents landing action; keep the routes stable. Add a reviewer count to the Agents nav item when the manifest supports counts. | P1 |
| UX-AGENT-03 | **Policy copy is engineer-facing.** "Action ceiling", "catalogue type", "draft kinds", "kill switch", "tenant switch", "agent switch" are not an operator's vocabulary. | Rename in primary UI: "What this agent may do", "Run limit", "Can propose", "Stop all runs", "Stop this agent". Keep inherited/overridden and the effective value; move the raw keys to Advanced. | P2 |
| UX-AGENT-04 | **Stop controls are buried under a policy page and do not state the effect in the moment.** | Give the Agents landing a prominent **Stop all agents** control; each row has Stop/Resume with confirmation stating "new runs and the next step of running runs are refused." Keep the reason and audit. A stop control should be easy to find in an emergency. | P2 |
| UX-AGENT-05 | **Run workspace needs a clear "where is this run?" summary and next action.** The approval/review state is the key; the workspace should lead with it before the event log. | Top of run: state, why it is waiting/needs review, next action, owner, cost/token summary; then the timeline and tool evidence. Link to the review request/draft. | P2 |
| UX-AGENT-06 | **Provenance is available in the run but not in the review queue.** | In review preview show agent id/name, model, sources, run id, generated time. Never show an "Unknown user" when a human actor can be resolved; if truly unknown, say so. | P2 |
| UX-AGENT-07 | **No AI-native explanation of the policy's practical effect.** | A read-only "What would this change?" summariser can explain the current effective tools/caps before save. The server/copy stay authoritative. | P3 |

### Borrow

Sentry Inbox orders work by closeness to a fix, shows a preview with actions, and keeps only
issues assigned to the user/team; the count means "work I can act on". Linear's Priority inbox
separates needs-attention from other updates and lets users configure the priority filter.
Linear's agents are assignable and @-mentionable in the normal issue object, but scopes are granted
explicitly. ([Sentry Inbox](https://docs.sentry.io/product/issues/inbox),
[Linear Inbox](https://linear.app/docs/inbox),
[Linear agent platform](https://linear.app/docs/agents-in-linear))

The Noname permission split (review vs apply) is a good trust boundary; keep it. The queue should
make it obvious **before** clicking: "You can review, not apply" on the row/preview, not only in a
footer.

### AI-native

The review queue is where AI-native is most defensible: the agent produced a draft, and the human
review is the product. Add "Explain this draft" (read-only, cites diff/source), "Request changes"
(records feedback for the agent), and "What changed since the last review?" (shows the delta) before
adding more generation. No auto-apply, no auto-approval, no silent re-generation.

## 9. Recommended order of work in this area

1. **Agents:** actionable review queue + inbox/nav exposure; plain-language policy and stop
   controls.
2. **Site domain:** rename confirmation + live URL status.
3. **Integrations:** remove the inbox tab; test email; webhook event picker/delivery detail.
4. **Access:** complete effective-access summary before adding more explanation surfaces.
5. **Auth settings:** remove implementation copy, add provider health and blast-radius copy.
6. **Audiences:** rule-in-words + matching preview + history/impact.
7. **AI & LLM:** verify the accepted decision's visible states; add AI-native explanation later.

## 10. Sources

- [Keycloak Server Administration](https://www.keycloak.org/docs/latest/server_admin/index.html)
- [Strapi i18n](https://docs.strapi.io/cms/features/internationalization)
- [Coolify domains](https://coolify.io/docs/core/networking/domains),
  [Coolify DNS](https://coolify.io/docs/core/networking/dns)
- [GitHub webhook deliveries](https://docs.github.com/en/webhooks/testing-and-troubleshooting-webhooks/viewing-webhook-deliveries),
  [GitHub handling failed deliveries](https://docs.github.com/en/webhooks/using-webhooks/handling-failed-webhook-deliveries)
- [GitLab webhooks](https://docs.gitlab.com/user/project/integrations/webhooks)
- [n8n credentials](https://docs.n8n.io/build/understand-workflows/create-and-edit-credentials)
- [PostHog cohorts](https://posthog.com/docs/data/cohorts)
- [Unleash activation strategies](https://docs.getunleash.io/concepts/activation-strategies)
- [GitHub organization teams](https://docs.github.com/en/organizations/organizing-members-into-teams/about-teams),
  [GitHub organization roles](https://docs.github.com/en/organizations/managing-peoples-access-to-your-organization-with-roles/roles-in-an-organization)
- [Sentry Inbox](https://docs.sentry.io/product/issues/inbox)
- [Linear Inbox](https://linear.app/docs/inbox),
  [Linear agent platform](https://linear.app/docs/agents-in-linear)
- Existing [AI settings research](../2026-12-25/RESEARCH-OSS-AI-SETTINGS-PRECEDENT.md)

Repo evidence: `packages/layout-defaults/src/labels.ts` (`authSettingsLabels`,
`siteDomainLabels`, `siteLocalesLabels`, `integrationsTabsLabels`, `integrationsWebhooksLabels`,
`agentReviewQueueLabels`, `agentPolicyAdminLabels`),
`packages/client/src/admin/components/auth-settings/*`,
`settings/SiteDomainForm.tsx`, `settings/SiteLocalesForm.tsx`,
`integrations/*`, `team/*`, `audiences/*`, `agents/*`,
`packages/seeding/src/profiles/platform/admin-registry-seed-data.ts`,
`docs/progress/discoveries.md` (D-022).
