# Admin UX issue register

**Status:** research/triage only. No implementation implied by being listed here.
**Date:** 2026-12-25. **Baseline:** `main @ 91a362dd`.
**Scope:** every UX finding raised in the [admin UX set](ADMIN-UX-RESEARCH.md): 137 IDs across
17 P1 findings and 120 P2/P3 items, indexed below. The area documents hold the full finding,
evidence and OSS precedent for each ID; this register is the triage view.

**Priority meaning** (UX, not incident severity):

- **P1** — blocks the primary job, loses trust/data, or hides a high-value capability.
- **P2** — predictable operator work becomes slow or confusing.
- **P3** — polish, optional capability, or an opportunity that should follow the P1/P2 work.

`Type` in the P1 table: **Fix** changes the current surface; **Add** introduces the missing
surface; **Verify** is an acceptance check against an already accepted decision.

Reopenings **R1–R3** from the research index are marked in the affected rows: the personal inbox
placement (R1), in-admin notification preferences (R2), and content entry history/attribution
(R3).

## P1 — act first

| ID | Surface | Type | Finding | Recommended fix | Precedent / evidence |
|---|---|---|---|---|---|
| UX-GEN-01 | Admin shell | Add | No desktop top bar: no global notifications, profile, search/command or AI entry. | Shell-owned top bar: breadcrumb, command trigger, Ask AI, bell, avatar. | GitHub/Linear/Notion/Vercel; `AdminShell.tsx:129-162` |
| UX-GEN-18 | Admin shell / Agents | Add | The most important agent job, reviewing drafts, is behind a `nav: false` route and a dashboard count. | Surface a "Needs review" count/destination in the top-bar inbox and on the Agents landing. | Sentry Inbox count means actionable work; seed route `agents.review` is `nav:false` |
| UX-HOME-03 | Dashboard | Fix | Personal notifications are duplicated on the dashboard, in Integrations and on the storefront account page. (R1) | Remove the dashboard block and Integrations tab once the top bar ships; one feed, two chrome contexts. | GitHub/Notion inbox are a single personal feed; `AdminHome.tsx:288-335`, `integrationsTabsLabels.inboxTabDescription` |
| UX-FORM-01 | Forms | Add | No draft preview/test submission; the only way to see the form is to publish. | Preview the draft using the public form component; a clearly labelled test submission must not create a real response. | Routes already have preview-before-publish; Formbricks uses distinct test/collection surfaces |
| UX-LAYOUT-01 | Layouts | Fix | Tenant-facing layout detail is a raw 24-row JSON `<textarea>`; the visual editor is not the default entry. | Visual editor primary; JSON in collapsed Advanced for platform/developer use. | WordPress Site Editor, Puck, GrapesJS; `LayoutEntryAdmin.tsx:493-594` |
| UX-LAYOUT-02 | Layouts | Fix | `contentRef` is a free-text `product:uuid` contract; operators cannot discover or validate it. | Searchable content-entry picker by type + human label; None option; readable type. | Strapi relation pickers; `labels.ts:1552-1554` |
| UX-ORDER-01 | Orders | Fix | Cancel/fulfill/refund use `window.confirm()` with a generic label; amount, currency, items and irreversibility are not shown. | One consequence dialog: exact action, amount/items, irreversibility, resulting state; reason where required. | Medusa warns that cancellation is irreversible; `orders-admin.tsx:159,191,227` |
| UX-DOMAIN-01 | Site domain | Fix | Renaming the public site address is immediate with no consequence confirmation. | Show current → new URL, state that the old address stops serving, require confirm; optionally offer redirect later. | Coolify asks the operator to verify DNS/TLS after routing changes; `SiteDomainForm.tsx` no confirm |
| UX-INT-01 | Integrations | Fix | "In-app inbox" is a personal feed inside an org integration page, duplicating the future bell. (R1) | Remove the tab; keep Email & delivery, Webhooks, External OAuth; move the inbox to the shell. | Its own label says it is the same as Account → Notifications |
| UX-INT-03 | Integrations | Add | Email provider credentials can be saved but there is no test send or verified state. | "Send test email" to a chosen recipient with a truthful result; show last verified. | n8n tests a credential on save; `integrationsCommsLabels` |
| UX-ACCESS-02 | Access | Verify/Fix | The effective-access summary omits direct document grants and always shows the "managed in Content access" hint. | Complete the summary before adding more access explanations; include direct grants and make the hint conditional. | Recorded discovery D-022; GitHub team/role model |
| UX-AGENT-01 | Agents | Add/Fix | The review queue is a list of links; no preview/diff/actions in the queue. | Two-pane queue with needs-me/waiting sections, draft preview, provenance and Approve/Apply gated by permission. | Sentry Inbox two-pane + actions; `agentReviewQueueLabels` |
| UX-AGENT-02 | Agents | Add | Review/create/runs are hidden from navigation and have no count. | Top-bar Needs review entry; Agents landing entry; count when manifest supports it. | Sentry Inbox count; Linear Inbox |
| UX-FLAG-01 | Feature flags | Fix | The only visible toggle writes `targeting` as one `always` rule; non-boolean flags have no control. | Edit default and rule list explicitly; never show a quick toggle for non-trivial targeting or non-boolean flags. | Unleash typed strategies; `FeatureFlagsAdmin.tsx:20-23,81-88`; `data/flags.ts` |
| UX-FLAG-03 | Feature flags | Add | No detail, evaluation preview, history, audit, archive or rollback despite the API supporting evaluations/archive. | Detail page with default/targeting/variants, evaluation tester, history/audit and archive confirmation. | Unleash lifecycle/audit; PostHog ties flags to outcomes; `flags.ts:200-220` |
| UX-REPLAY-02 | Session replay | Add | Privacy posture is not visible in the admin: no explanation of masking, consent or retention link. | "Recording & privacy" status/card with defaults and a link to config; keep retention where it is. | PostHog masks inputs by default; OpenReplay source masking; no privacy copy in `SessionReplayAdmin` |
| UX-ACCOUNT-01 | My account | Fix | Notification preferences link out to storefront chrome; the inbox is a third location. (R2) | Personal notification preferences inside admin; top-bar profile/inbox footer link there; storefront may reuse data. | GitHub/Linear personal settings; `/account/communication-preferences` link in `AccountAdminForm.tsx:302` |

## P2/P3 index by surface

Every P2/P3 ID from the area documents appears in the tables below. The area document is the source
for the full finding and precedent.

| Surface | P2 IDs | P3 IDs | Next move |
|---|---|---|---|
| Cross-cutting shell / page system | UX-GEN-02, UX-GEN-03, UX-GEN-04, UX-GEN-05, UX-GEN-06, UX-GEN-07, UX-GEN-08, UX-GEN-09, UX-GEN-10, UX-GEN-11, UX-GEN-12, UX-GEN-13, UX-GEN-14, UX-GEN-15, UX-GEN-16 | UX-GEN-17 | Sidebar icons/rail/persisted sections; sidebar grouping per the [2026-12-26 IA research](../2026-12-26/ADMIN-SIDEBAR-IA-OSS-PRECEDENT.md); one page frame; one list state machine; URL state; strip implementation jargon; one consequence dialog; shared preview/live vocabulary; permission states; dirty-state guards; freshness; make AI a system, not corners. |
| Dashboard | UX-HOME-01 | UX-HOME-02, UX-HOME-04 | Humanize the activity feed with named objects/actors and links; add freshness and per-section failure. |
| Routes | UX-ROUTE-01, UX-ROUTE-02, UX-ROUTE-03 | UX-ROUTE-04, UX-ROUTE-05 | Split Preview draft vs Open live; duplicate for locale; show inline route problems; link content/layout; "Check a URL". |
| Content | UX-CONTENT-01, UX-CONTENT-02, UX-CONTENT-03 | UX-CONTENT-04, UX-CONTENT-05 | Human folder labels; entry history (R3, reopens D6); site-context preview; AI draft/translate; locale coverage. |
| Forms | UX-FORM-02, UX-FORM-03 | UX-FORM-04, UX-FORM-05 | URL-addressable views; Summary tab; form list search/filter; copy/row metrics. |
| Workflows | UX-FLOW-01, UX-FLOW-02, UX-FLOW-03, UX-FLOW-04 | UX-FLOW-05 | URL tabs; failure-first run list; deterministic failure summary; safe retry; AI failure-loop actions. |
| Layouts | UX-LAYOUT-03, UX-LAYOUT-04, UX-LAYOUT-05 | — | Preview/usage/impact; rename segment to variant; editor entry in the list. |
| Orders | UX-ORDER-02, UX-ORDER-03, UX-ORDER-04, UX-ORDER-05 | UX-ORDER-06 | Order detail URL; readable refs; activity timeline; next-step banner; URL filters. |
| Visual editor | UX-EDITOR-01 | UX-EDITOR-02 | Consistent "Edit layout"/"Preview route" entries; command-palette/AI context. |
| Auth settings | UX-AUTH-01, UX-AUTH-02, UX-AUTH-03, UX-AUTH-04 | UX-AUTH-05 | Remove ZITADEL/`auth_provider`/platform-settings copy; provider health; MFA blast radius; explicit public-avatar confirmation; login summary. |
| Languages | UX-LANG-01, UX-LANG-02, UX-LANG-03 | UX-LANG-04 | Rename "Site languages"; coverage/missing-translation view; next-step panel; AI translation drafts with overwrite warning. |
| Site domain | UX-DOMAIN-02, UX-DOMAIN-03 | — | Show/copy/open live URL; live/verified state. |
| Integrations | UX-INT-02, UX-INT-04, UX-INT-05, UX-INT-06 | UX-INT-07, UX-INT-08 | URL tabs; hide Nango/server state; event picker/test event; delivery detail; more filters; hide Vault/provider internals. |
| Access | UX-ACCESS-01, UX-ACCESS-03, UX-ACCESS-04 | — | Plain role/folder explanation; pending-invite lifecycle; danger-action refusals inline. |
| Audiences | UX-AUD-01, UX-AUD-02, UX-AUD-03 | UX-AUD-04, UX-AUD-05 | Rule-in-words; matching preview/history; "where used" impact; glossary; natural-language draft. |
| AI & LLM | UX-AI-01, UX-AI-02, UX-AI-03, UX-AI-04 | UX-AI-05 | Verify credential source/default route, test/fetch, paged picker and Usage against the accepted decision; link Agents as a work surface. |
| Agents | UX-AGENT-03, UX-AGENT-04, UX-AGENT-05, UX-AGENT-06 | UX-AGENT-07 | Plain-language policy; prominent stop controls; run summary/next action; provenance in review. |
| Analytics | UX-ANALYTICS-01, UX-ANALYTICS-02, UX-ANALYTICS-03 | UX-ANALYTICS-04 | Question-first overview; date/filter/saved views; freshness; grounded ask-a-question. |
| Feature flags | UX-FLAG-02, UX-FLAG-04, UX-FLAG-05 | UX-FLAG-06 | Searchable list; impact on high-risk changes; stale lifecycle; copyable key/snippet. |
| Session replay | UX-REPLAY-01, UX-REPLAY-03, UX-REPLAY-04 | UX-REPLAY-05 | Put search/date/tab in the URL; outcome/page/device filters; cross-links to trace/error/submission; "needs attention"; privacy-safe AI summary. |
| Traces | UX-TRACE-01, UX-TRACE-02, UX-TRACE-03, UX-TRACE-04 | UX-TRACE-05 | Query builder with URL state; real timeline/critical path; correlation links; errors-first; cited explanation. |
| My account | UX-ACCOUNT-02, UX-ACCOUNT-03 | UX-ACCOUNT-04, UX-ACCOUNT-05 | Ability links; role explanation; session/device control only if available; explicit password-email state. |
| Platform console | UX-PLATFORM-01, UX-PLATFORM-02, UX-PLATFORM-03, UX-PLATFORM-04, UX-PLATFORM-05, UX-PLATFORM-06 | — | Overview → tenant detail; tenant search/status; release operations separate; plain schedule builder; danger zone/purge; Platform context badge. |
| Platform onboarding | UX-ONBOARD-01, UX-ONBOARD-02 | UX-ONBOARD-03, UX-ONBOARD-04 | Human tenant identity; failed-step resume/retry; show site URL; optional draft/resume. |
| Admin panels & routes | UX-ROUTESMGR-01, UX-ROUTESMGR-02, UX-ROUTESMGR-03, UX-ROUTESMGR-04 | — | Simple metadata vs Advanced JSON; who-sees-this preview; visible reorder; restore-as-draft versions. |
| Platform LLM | UX-PLATFORM-LLM-01 | — | Persistent platform/inheritance labelling; no second AI mental model. |
| Admin fallback language | — | UX-LANGFALLBACK-01, UX-LANGFALLBACK-02 | Concrete resolved-label example; link to packs/coverage; group under platform settings. |

## P1 sequence

1. **Shell:** top bar + inbox + profile; notification action contract; remove the duplicate feed/tab.
2. **Safety:** order consequence dialogs; site rename confirmation.
3. **Authoring:** Layouts visual editor + content picker; Forms preview; flags detail/targeting.
4. **AI review:** actionable agent queue with a top-bar entry.
5. **Trust:** complete the access summary; make replay privacy visible; test email provider; in-admin
   notification preferences.

## Checks against accepted decisions (not new findings)

| ID | Check | Status to verify before adding more UI |
|---|---|---|
| UX-AI-01 | Credential source + one default route visible on provider cards | accepted AI settings decision; verify in a visual walk |
| UX-AI-02 | Connect → test → fetch models → allowlist; manual fallback | accepted; verify Last synced and `/models` fallback state |
| UX-AI-03 | Searchable, paginated, multi-select model picker | accepted; verify on a long provider catalogue |
| UX-AI-04 | Usage as a sibling view with time range | accepted; verify data freshness wording |
| UX-AI-05 | Agents are a work surface, not provider settings | accepted; verify link/label clarity |

## Evidence and limits

- Source-read baseline: `91a362dd`; no live browser observation is claimed.
- Source paths and primary-product links are in each area document.
- These are UX findings/recommendations, not incident tickets; P1 means "the operator's primary job
  or trust is compromised", not "production is down".
- No code change is implied by this register. Implementation needs its own lane, spec, tests,
  reviews and live walk.

## Implementation discoveries

These rows were found during implementation or live verification; they are not part of the
original 138-ID research count and need their own lane or an explicit attachment before code
changes.

| ID | Surface | Priority | Finding | Next move / owner |
|---|---|---|---|---|
| UX-DISC-01 | Agents review queue | P3 | A run starter without the review gate sees `Apply is disabled: requires content:draft_write` and `needs content:draft_write` on a waiting row even when they hold content write; the missing gate is review authority. The waiting message and disabled actions are correct. | Owner: lead. Fix in a standalone copy follow-up or attach to `UX-AGENT-07`; adjust the disabled-reason copy in `AgentDraftReview` to name the review gate first, with flat labels/fr-CA/tests. |
