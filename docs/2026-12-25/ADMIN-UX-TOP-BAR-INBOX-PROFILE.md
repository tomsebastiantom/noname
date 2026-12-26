# Admin top bar, personal inbox, profile menu and command/AI entry

**Status:** UX proposal only — no code, route, seed, contract or label changed.
**Date:** 2026-12-25. **Baseline:** `main @ 91a362dd`.
**Evidence:** source-read of the admin shell, manifest, notification API/SSE and account components;
primary-source product documentation for GitHub, Linear, Notion, Vercel, Sentry and Novu.

This is the foreground recommendation of the set: build a **single, shell-owned utility bar** that
ends the current split between the dashboard feed, the Integrations inbox tab and the storefront
account inbox, and gives every admin a reliable way to find a place, ask for help and act on what
needs them.

## 1. The shape

```text
┌──────────────────────────────────────────────────────────────────────────────────────────────┐
│ Admin / Settings / AI & LLM          [ Search or jump to…     ⌘K ]  ✦ Ask AI   ●3  [avatar]  │ 56 px
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ Page title                                                    [primary action] [secondary]   │
│ Page description                                                                             │
├──────────────────────────────────────────────────────────────────────────────────────────────┤
│ page content                                                                                 │
└──────────────────────────────────────────────────────────────────────────────────────────────┘
```

- **Left:** breadcrumb for orientation, not another title. On `/admin` it collapses to "Admin"; on
  the platform host the first crumb is "Platform". It is derived from the manifest's section +
  route title (both already exist), so no new nav source.
- **Middle:** one command trigger. It opens the navigation/search palette (`Ctrl/Cmd+K`).
- **Right:** `Ask AI` (sparkle, `Ctrl/Cmd+J`), notifications bell with unread count, profile avatar.
  Do not add a global "Create" button in v1 — create actions already belong to their surface, and a
  global create menu needs a global object-creation policy (permissions, types, defaults). Revisit
  after the palette's navigation/search has data.
- **No global bar in the storefront or visual editor.** The storefront has its own account nav and
  the editor has its own save/publish chrome. The shell is the seam.
- **Where it lives:** inside `AdminShell` (shell chrome), not inside `admin_panel` specs. A panel must
  not be able to fork the notification or profile experience.

The current shell does not render this: desktop has no bar, and the mobile bar has only a menu
button and product name (`AdminShell.tsx:129-162`). The seeded shell spec carries `account` and
`accountItems` props that `AdminShell` does not consume (`packages/layout-defaults/src/specs.ts:169-170`).
The manifest carries labels, not an `account` object (`packages/contracts/src/platform-admin.ts:457-478`).

## 2. Why this is the right move (OSS precedent)

| Product | What it does | What to borrow |
|---|---|---|
| GitHub | Inbox icon in the upper-right corner of every page; inbox has read/unread, Saved, Done, filters, bulk triage, preview first | **A global bell on every page, with triage states**, not a feed only on the home page. [GitHub inbox](https://docs.github.com/en/subscriptions-and-notifications/how-tos/viewing-and-triaging-notifications/managing-notifications-from-your-inbox) |
| Linear | Inbox lives in the sidebar; `G I` goes there; Priority vs Other; read/unread, snooze, delete; `⌘K` command menu | **Priority/Other separation** and keyboard recall; **a separate inbox surface** when the list grows. [Linear Inbox](https://linear.app/docs/inbox), [Linear notifications](https://linear.app/docs/notifications) |
| Notion | Inbox at the top right of the sidebar; grouped by page/thread; filter by type; archive read/all; preferences stick | **Group by source**, **"Needs your attention" vs "updates"**, and persisted filters. [Notion inbox](https://www.notion.com/help/updates-and-notifications) |
| Vercel | A dashboard **notifications popover** on the web, plus email/push; per-rule destination configuration | **Popover for glanceable updates**, with the notification-settings page one click away. [Vercel notifications](https://vercel.com/docs/notifications) |
| Sentry | Inbox count beside the nav item; sections ordered by progress toward a fix; two-pane list + preview | **Counts must mean "my actionable work"**, and a preview beats a link. [Sentry Inbox](https://docs.sentry.io/product/issues/inbox) |
| Novu | Inbox component with preferences UI; global channel preference then per-workflow override | The preference model the existing settings should match. [Novu Inbox preferences](https://docs.novu.co/platform/inbox/configuration/preferences) |

The opinionated recommendation: **GitHub/Notion/Vercel popover + a full `/admin/notifications` page
when the list is long**, with Linear's Priority/Other split expressed as **Needs you** vs **Updates**
when the server can classify it. Do not copy a giant notification-center dashboard.

## 3. Notifications bell and inbox

### 3.1 Bell states

| State | Visual | Accessible name |
|---|---|---|
| No unread | outline bell | "Notifications" |
| Unread 1–99 | bell + numeric badge | "Notifications, 3 unread" |
| Unread > 99 | bell + `99+` | "Notifications, 99 or more unread" |
| Loading | bell remains, small spinner in the popover only | "Notifications, loading" |
| Error | bell remains, no stale count | "Notifications, count unavailable" |
| Offline/SSE lost | last count with no false live claim; popover says "Updates may be delayed" | normal bell name plus a delayed note in the panel |

The unread count is already available at `GET /api/notifications/inbox/unread-count` and is
user-scoped (`packages/server/src/domains/notifications/http/api.ts:490-506`). The inbox is served at
`GET /api/notifications/inbox`; mark-one and mark-all are `POST /inbox/:itemId/read` and
`POST /inbox/read-all`. The SSE stream already broadcasts `{ type: "comms.inbox", userId, item }` to
`userTopic(orgId, userId)` (`delivery/in-app.ts:61-64`, `http/routes/stream.ts`). **The transport is
ready; this is primarily a shell and information-architecture change.**

### 3.2 Popover anatomy (desktop)

```text
┌─────────────────────────────────────────────────────┐
│ Notifications                     [Mark all read]    │
│ [ Needs you ] [ Updates ]                 [Unread]   │
│ ───────────────────────────────────────────────────  │
│ ●  Draft ready for review                            │
│    Winter campaign · May newsletter                  │
│    Agent review · 2 min ago             [Review]     │
│ ●  Form submission                                   │
│    Contact form · 1 new response                     │
│    Forms · 18 min ago                   [Open]       │
│ ○  Delivery failed                                   │
│    Order confirmation to buyer@… failed              │
│    Email · 1 h ago                      [Fix]        │
│ ───────────────────────────────────────────────────  │
│ Open inbox                                Settings   │
└─────────────────────────────────────────────────────┘
```

Rules:

- **Row = a consequence, not just an event.** Title says what happened, context line says which
  object, source/time line says where/when. One action at most; the whole row still opens the item.
- **Click behavior:** mark read and open the action destination in place. Do not navigate to a
  generic "inbox item" page. If there is no destination, do not make the row look clickable.
- **Mark all read** is immediate and does not hide anything by default; it clears the unread
  indicator. A separate "Unread only" filter is explicit.
- **Unread/read** is per-user and survives across devices; it is not a notification preference.
- **Do not promise archive/snooze in v1.** The API has no archive or snooze field. Label the v1
  controls truthfully; add them only when the server supports them (Linear/GitHub/Notion have these,
  but they are a v2 contract).
- **The count is personal.** Never aggregate org-wide "failed delivery" counts into the bell unless
  the user is a recipient of that notification. The dashboard's operational "Needs attention" count
  remains the org-wide work queue.
- **Keyboard:** `Esc` closes and returns focus to the bell; arrow keys move rows; Enter opens;
  `M` may mark read only after a documented shortcut map exists. Do not ship unadvertised keys.
- **Accessibility:** a non-modal popover with a labelled heading; a live region announces count
  changes politely (not on every SSE reconnect); the panel must not steal focus while typing in
  another field.

### 3.3 Full inbox

Use a dedicated admin route (suggested `/admin/notifications`, `nav: false` until the top bar is
shipped). It is the same data with room to filter; it is not a second notification store.

```text
Notifications                                  [Notification settings]
[ Unread ] [ Needs you ] [ Updates ] [ All ]   [ Search… ]
Today
  ● Agent review — Winter campaign · May newsletter         [Review]
  ● Form submission — Contact form · 1 new response         [Open]
Yesterday
  ○ Delivery failed — Order confirmation to buyer@…         [Fix]
  ○ Agent run finished — Product import                    [Open]
```

- Filters are URL state (`?filter=unread&type=agent-review`) so refresh/share preserve them.
- Group by day; newest first. Empty states distinguish "no notifications yet" from "nothing matches
  these filters" with a Clear action.
- The full inbox is where a search box and future snooze/archive belong.
- The footer/settings link goes to the personal notification preferences; for the tenant surface
  that should be in **My account** (the existing preferences live on the storefront
  `/account/communication-preferences` — see §8; `/account/notifications` is the inbox).

### 3.4 Where the existing "Your notifications" block goes

1. **Remove the Dashboard "Your notifications" block.** It duplicates the top bar, links to the
   storefront account page, and renders only a handful of recent items. Keep the top bar and inbox
   as the single personal feed.
2. **Remove the Integrations → "In-app inbox" tab.** It is described as "Preview of your signed-in
   user's inbox feed" and is not an org integration. Integrations should be Email & delivery,
   Webhooks, External OAuth (and any future real integration).
3. **Keep `/account/notifications` for the storefront account.** It serves signed-in customers and
   staff outside admin; it should use the same inbox data/components and the same labels where
   possible. It is not a reason to keep a third admin copy.

This is not a loss of functionality: the inbox APIs are personal and the same for both surfaces.
The reduction is one feed, two chrome contexts.

**Reopening note (R1 in the research index):** removing the dashboard section and the Integrations
tab changes two accepted decisions (the 2026-12-14 overview and the 2026-12-25 AI-settings IA).
This is deliberate and needs the owner's decision; until then, both existing entry points must
point at one inbox rather than drift into separate feeds.

### 3.5 What a notification needs to be actionable

The current DTO is intentionally small:
`id, orgId, userId, title, body, trigger, metadata, readAt, createdAt`
(`packages/contracts/src/notifications.ts:47-63`). That is enough for a read-only list but not for
the bell:

| Need | Current | Recommendation |
|---|---|---|
| Destination | only `metadata` / `trigger`, no stable contract | add an explicit `actionUrl` (server-validated app path) and optional `actionLabel`; never render an arbitrary unvalidated metadata URL |
| Needs-you vs update | only `trigger` | add `priority` (`needs_action` or `update`) (or a documented trigger→category map until it exists) |
| Type/filter | `trigger` namespace | add `category` (`agent-review`, `agent-run`, `forms`, `delivery`, `system`) for icons/filters; do not parse prose |
| Provenance | `metadata` is free-form | define the fields the UI may show (actor, object type, object id) and keep secrets/PII out |
| Archive/snooze | absent | v2: `archivedAt`, `snoozedUntil`; do not fake them in the client |

Mapping the five known triggers: `agent-review-requested` → **Needs you / Agents**;
`form-submitted` → **Needs you / Forms** (when the user is a recipient);
`agent-task-complete` → **Updates / Agents**; `welcome` → **Updates / System**;
`form-confirmation` → **Updates / Forms** (for the person who submitted). If the server does not want
to compute priority per user, a documented trigger map is acceptable for v1, but `actionUrl` is
required for the "row opens the object" promise.

**Minimal backend contract addition before the bell is useful:** `actionUrl` (+ label), `priority`,
`category`. Everything else (unread count, list, read, read-all, SSE) already exists.

### 3.6 Count and freshness semantics

- The bell count is **unread inbox items for the signed-in user**, not open work, not failed
  deliveries and not "assigned to your team".
- On reconnect after a missed SSE event, re-fetch the unread count and the visible page; do not
  replay read state optimistically across a disconnect.
- A notification delivered while its target page is already open should refresh that page's data
  or show a non-destructive "new item" indicator; it must not clear a form the user is editing.
- A notification the user reads in another tab should update here on the next focus/visibility
  change, or via the stream's read event if one is added. Until then, refetch on focus.

## 4. Profile menu

```text
┌──────────────────────────────────────┐
│ [photo/initials]  Maya Chen          │
│                  maya@example.com    │
│                  Store admin         │
│ ──────────────────────────────────── │
│ My account                           │
│ Notification settings                │
│ Display language                     │
│ Open site ↗                          │
│ ──────────────────────────────────── │
│ Sign out                             │
└──────────────────────────────────────┘
```

- **Header:** name, email, org role/role summary. If no display name, fall back to the email
  local-part, not a raw user id. Use the account avatar component with initials fallback.
- **Items:** the account page is the single home for identity/security. "Notification settings" is
  a shortcut to the same preferences, not a second editor. "Display language" remains in My account;
  the shortcut is a convenience. On the platform host, use the platform My account and platform
  fallback language where relevant; do not show tenant-only items.
- **Open site:** keep the storefront link visible but secondary. It should not replace admin
  navigation. On the platform host, omit it unless there is a tenant/site context.
- **Sign out:** single action, no confirmation for a normal session; if there is unsaved work, the
  page's own dirty-state guard should intercept navigation sign-out rather than a global confirm.
- **Move Sign out out of the sidebar.** The sidebar's bottom currently holds `← Site` + a full-width
  Sign out button (`AdminNav.tsx:215-243`); with a profile menu this duplicates personal account
  actions and adds noise to every navigation scan.
- **Keyboard/ARIA:** a menu button with `aria-haspopup="menu"`, `aria-expanded`, focus moves into
  the menu, arrow keys navigate, Esc closes and returns focus. Do not expose the profile as a
  plain hover-only dropdown.

**Do not add a "Switch store" or "Impersonate" action.** Noname's tenant is resolved by host and
live admin switching is not an accepted capability. Putting a worked-on switcher in the shell would
imply a capability that is not there.

## 5. Command palette and search

`Ctrl/Cmd+K` opens a single palette with three groups: **Go to**, **Actions**, **Search** (object
results when an API exists), plus **Ask AI** as the last group. The GitHub and Linear precedents are
the strongest here: GitHub scopes suggestions by the current context and navigates to any page the
user can access; Linear opens a command bar from `⌘K` and uses type-ahead with a keyboard-first
flow. ([GitHub command palette](https://docs.github.com/en/get-started/using-github/github-command-palette),
[Linear select issues / command menu](https://linear.app/docs/select-issues), [Linear Agent](https://linear.app/docs/linear-agent))

**v1 content** (achievable without a global object-search API):

- **Go to:** manifest routes the user can open, sections included; recent pages; current result.
- **Actions:** safe navigation/actions such as "New content entry", "New form", "New workflow",
  "Invite a team member", "Open review queue". Every action is permission-projected. A destructive
  action only navigates to the confirmation dialog in its context; it never executes from the
  palette.
- **Search:** optional per-surface jump (e.g. "Search content entries…") that navigates to the
  surface with the query prefilled; true cross-object search comes when server search exists.
- **Ask AI:** opens the assistant with the current route/selection as context.

**Rules:**

- show the current scope in the input ("This page" / "All admin"), and make changing it explicit;
- show `⌘K`/`Ctrl+K` in the trigger, and have an always-visible button too (keyboard shortcuts are
  not discoverable as the only entry);
- no results is an explicit state with "try a route, an action or Ask AI"; do not fall through to
  AI silently;
- type-ahead results must be keyboard navigable, with a clear selected row and Enter action;
- persist recents locally (not in the audit log), and do not surface objects the user cannot open.

**Command palette v2:** cross-object search (content/form/workflow/order/agent/flag/route), saved
commands, and AI actions that produce a draft. Do not ship a search box that pretends to search
everything if only navigation is wired.

## 6. "Ask AI" entry

This is separate from the command palette because the intent is different: the palette **finds or
does**, the assistant **explains or drafts**. Separate shortcuts are a recognised pattern:
GitHub opens the palette with `⌘K`; Linear opens its Agent with `⌘J` and the command menu with `⌘K`.
([GitHub](https://docs.github.com/en/get-started/using-github/github-command-palette),
[Linear Agent](https://linear.app/docs/linear-agent))

**Behavior:**

- clicking opens a right-side/overlay conversation with a **scope chip**: route, selected object,
  and the actor's visible permissions. The user can remove or narrow the scope.
- the first screen offers questions relevant to the surface ("Why is this run waiting?",
  "Which rule matched?", "Summarize these unread items") plus a free-form input.
- answers that cite a record show a link; answers that propose a change show a **Create draft**
  action, which opens the normal editor with the proposal. It never saves/publishes directly.
- if AI is not available for this tenant/surface, the entry is not a dead button: it opens a short
  "Set up AI" panel with a link to AI settings, or the entry is hidden when unavailable. Pick one
  policy per surface and state it in copy.
- one conversation history list; no per-page secretary. The conversation is personal and scoped
  to the org/session; no cross-tenant context.

This entry is the **only** global AI chrome. Contextual buttons (e.g. "Explain" on a run, "Describe
it" in Forms) remain in place. See [ADMIN-UX-AI-NATIVE-PATTERNS.md](ADMIN-UX-AI-NATIVE-PATTERNS.md)
for the action patterns and guardrails.

## 7. Mobile and responsive

At 375 px the bar must stay usable with one hand:

```text
┌───────────────────────────────────────────┐
│ [☰]  Content                    [🔔 3] [◯] │
└───────────────────────────────────────────┘
```

- keep the hamburger, a truncated current page title, the bell and the avatar; push the
  command trigger into the page or the nav drawer unless there is room;
- the bell opens a full-height sheet; the avatar opens a full-height profile sheet; both are
  dismissible with a back/close control and preserve the scroll position of the page beneath;
- the command palette becomes a full-screen sheet with the input focused;
- 44 px touch targets, no hover-only actions, no horizontal scroll in the top bar; page content
  still owns its own scroll region (as `AdminShell` does now);
- test at 375, 768 and 1440 px. The bar must not steal vertical space on short viewports; it is
  56 px and sticky only within the admin main column.

## 8. Personal preferences — one source, two chrome contexts

The existing notification preferences are personal, not org delivery configuration. Today the admin
account panel links to the storefront `/account/communication-preferences`, while Integrations has
an "In-app inbox" preview and `/account/notifications` is the storefront inbox. The target model is:

| Concern | Surface |
|---|---|
| Notification preferences (channels, categories, triggers) | Personal settings; reachable from the top-bar profile and the admin My account; storefront account uses the same preference data |
| Personal inbox (read/unread, filters) | Top-bar popover + `/admin/notifications`; storefront `/account/notifications` reuses the same inbox data |
| Org delivery config (email provider, from address, webhooks, OAuth) | Integrations; the "In-app inbox" tab is removed |
| Org-wide work queue | Dashboard "Needs attention"; not the bell |

The preferences UI should be channel-first and override-aware, as Novu documents: a global channel
choice with per-workflow overrides, plus quiet hours/timezone for digests. ([Novu preferences](https://docs.novu.co/platform/inbox/configuration/preferences))
The existing labels already list channels/categories/triggers; the UX issue is placement and
duplication, not the absence of preference fields.

**Reopening note (R2 in the research index):** the My-account RFC keeps notification preferences
out of My account and with the notifications owner. Moving the destination into admin is a new
owner decision, not a change already approved. If it is rejected, the top-bar profile and inbox
footer should open the existing `/account/communication-preferences` page; do not build a second
preference editor.

## 9. API and state work implied (not implemented here)

### Already present

- `GET /api/notifications/inbox/unread-count`
- `GET /api/notifications/inbox?unreadOnly=true` (cursor paged)
- `POST /api/notifications/inbox/:itemId/read`
- `POST /api/notifications/inbox/read-all`
- `POST /api/notifications/stream/ticket` + `GET /api/notifications/stream` (SSE, user topic)
- list/unread/read permissions are personal (`requireAuthenticatedUser`)

### Recommended additions (contract/API, ordered)

1. **`actionUrl` / `actionLabel`** on each inbox item — server-validated same-origin app path. This
   is the line between a feed and an inbox.
2. **`category`** and **`priority`** on each item, or a documented server-side mapping from `trigger`.
3. **Preference destination** known to the shell: the profile menu's "Notification settings" must
   land on a personal page that exists for both surfaces.
4. **Archived/snoozed** states and a `PATCH` for them (v2); until then, no fake controls.
5. **Cross-object search endpoint** for the palette (v2); v1 navigates only.
6. **Profile data** is already available from the account/session reads; no new endpoint is implied
   by the mockup.

### Client-side state (recommended invariants)

- one notification store per session; the bell, popover, full inbox and dashboard must not each
  fetch and drift;
- an optimistic mark-read rolls back on failure and the next focus/SSE event reconciles;
- the SSE ticket is short-lived; on disconnect use bounded retry + focus refetch, not an infinite
  hot loop (the flags stream already provides a model for this);
- reset all manifest/notification state on login/logout/role change.

## 10. Options considered

| Option | Verdict | Why |
|---|---|---|
| Keep sidebar-only; add a link to `/account/notifications` | Reject as the end state | Notifications are not discoverable from arbitrary pages; storefront chrome is the wrong context for staff; the duplicate Integrations tab remains. |
| Bell only, no profile | Reject | Leaves sign-out and account context at sidebar bottom; the top bar becomes a half-measure. |
| Full notifications center as a nav item | Reject for v1 | Adds a primary sidebar item for a personal feed; GitHub/Vercel/Notion use a top-bar entry. A `nav: false` full page remains a useful destination. |
| Top bar with bell + profile + palette; popover + full inbox; AI separate | **Recommended** | Matches the pattern across GitHub, Linear, Notion and Vercel; the transport exists; scope is a shell change plus a small notification contract. |
| AI chat as the global bar | Reject | Chat is an intent, not a navigation home; it would compete with search and train users to ignore the bar. |
| Add a global create menu now | Defer | Needs a cross-object creation policy and permissions; not needed to fix notification/profile. |

## 11. Acceptance criteria

An implementation review should be able to say **all** of these without a caveat:

- [ ] On every admin page at desktop widths, the shell shows the bar with breadcrumb, search/command
      trigger, Ask AI, notifications and profile.
- [ ] The bell count is the signed-in user's unread inbox count, updates live, and never shows
      org-wide operational counts as personal unread.
- [ ] A notification row opens the correct object (or is explicitly not clickable), marks read, and
      marks read only once; mark-all is immediate and does not hide anything.
- [ ] The dashboard no longer has a duplicate "Your notifications" card; Integrations no longer has
      the "In-app inbox" tab.
- [ ] `/admin/notifications` is addressable, supports unread/type filters in the URL, and handles
      loading/empty/no-matches/error states.
- [ ] Profile shows the signed-in identity and role, opens My account, notification preferences,
      display language (where applicable), and sign-out; it never offers tenant switching or
      impersonation.
- [ ] `⌘K` navigates only to routes/objects the caller can open; `⌘J` opens AI scoped to the current
      page; neither can execute a destructive action directly.
- [ ] At 375 px the bar has no horizontal scroll, all controls have 44 px targets, and both sheets
      return focus to their trigger.
- [ ] No notification, secret, API key, password-reset token or raw PII appears in the assistant's
      context by default.

## 12. Sources

- [GitHub — Managing notifications from your inbox](https://docs.github.com/en/subscriptions-and-notifications/how-tos/viewing-and-triaging-notifications/managing-notifications-from-your-inbox)
- [GitHub — Command Palette](https://docs.github.com/en/get-started/using-github/github-command-palette)
- [Linear — Inbox](https://linear.app/docs/inbox)
- [Linear — Notifications](https://linear.app/docs/notifications)
- [Linear — Agent](https://linear.app/docs/linear-agent)
- [Linear — Agents in Linear](https://linear.app/docs/agents-in-linear)
- [Notion — Inbox & notifications](https://www.notion.com/help/updates-and-notifications)
- [Notion — Notification settings](https://www.notion.com/help/notification-settings)
- [Vercel — Notifications](https://vercel.com/docs/notifications)
- [Sentry — Issues Inbox](https://docs.sentry.io/product/issues/inbox)
- [Novu — Inbox preferences](https://docs.novu.co/platform/inbox/configuration/preferences)

Repo evidence: `packages/client/src/admin/components/shell/AdminShell.tsx`,
`AdminNav.tsx`, `packages/client/src/platform/admin-manifest.ts`,
`packages/contracts/src/notifications.ts`,
`packages/server/src/domains/notifications/http/api.ts`,
`packages/server/src/domains/notifications/http/routes/stream.ts`,
`packages/server/src/domains/notifications/delivery/in-app.ts`.
