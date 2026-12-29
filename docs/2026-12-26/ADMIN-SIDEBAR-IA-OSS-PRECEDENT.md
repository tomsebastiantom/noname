# Admin sidebar IA — OSS precedent and a better grouping rule

**Status:** accepted by the owner on 2026-12-28 and the grouping implemented by the coordinator in
the `UX-GEN-03` seed change (`docs/progress/L145.md`); `UX-GEN-04` and `UX-GEN-06` remain open.
**Date:** 2026-12-26. **Baseline:** `main` at `199074a4`.
**Supersedes:** the **grouping recommendation** in UX-GEN-03 of the 2026-12-25 admin UX set. The
underlying finding (the sidebar's labels do not describe the work) stands; the proposed
Authoring/Operations labels did not survive this comparison.

## Short answer

**No — "Authoring / Operations / Settings / AI / Observability / Platform" is not the best
taxonomy.** It is better than `Navigation`, but it is still organized by phases and technical
umbrellas. OSS consoles overwhelmingly organize their primary navigation by **domain/object**, keep
the primary work list **flat**, and treat **Settings as a separate context at the bottom**.

Recommended shape:

```text
[primary work — intentionally unlabelled]
  Dashboard
  Routes
  Content
  Forms
  Workflows
  Layouts
  Orders

AI
  AI & LLM
  Agents

Targeting
  Audiences
  Feature flags

Observability
  Analytics
  Session replay
  Traces

Settings
  Auth settings
  Site languages
  Site domain
  Integrations
  Access

Platform   (platform host only; absent from a tenant nav)
  ...

Account    (profile menu after the top bar ships; not a work group)
```

The main changes from the old proposal:

- **Drop "Authoring" and "Operations".** Routes, Content, Forms, Workflows, Layouts and Orders are
  primary work; leave them as direct items. "Authoring" is a phase, not a user noun. "Operations"
  would wrap a single item (Orders) in a heading that adds no information.
- **Move Feature flags out of Observability and into Targeting with Audiences.** Both decide who
  sees what; flags are not observation. This fixes the most obviously mixed group.
- **Keep AI as a product domain, with AI & LLM and Agents together.** A product domain may own its
  own configuration; "Settings" here means cross-cutting configuration. This preserves the accepted
  AI-settings IA rather than reopening it.
- **Put Settings at the bottom** — ideally as a separate settings context later. Today its routes
  have earlier order values than AI/Observability, so it appears in the middle.
- **Account is not a sidebar group** once the top-bar profile exists. Until then it remains the last
  group.
- **Platform is a separate console**, not a group a tenant sees. On the platform host it can be the
  whole sidebar, as it effectively is now.
- **The unlabelled first section is fine.** It is the primary work list. Do not name it "Authoring"
  and expect the label to show — the shell deliberately hides the first group's heading. Rename its
  internal section key to something honest like `Primary`; do not add a visible label just to fix a
  data name.

## What OSS actually does

### Medusa Admin — work domains flat; Settings at the bottom, with a different sidebar

Medusa describes its sidebar as the place to navigate between **domains such as Products or
Orders**. Settings is a bottom item; clicking it shows a settings panel with a **different sidebar**
(with categories such as General and My Account). Search is `Ctrl/⌘+K`, notifications sit in the
header, and profile quick actions (profile, shortcuts, theme) are attached to the avatar.

**Borrow:** flat domain work items; Settings as a mode/context; profile as a menu; search and
notifications in the header. This is the closest overall match to Noname.

[Medusa Admin guide](https://docs.medusajs.com/user-guide),
[Medusa Settings](https://docs.medusajs.com/user-guide/settings),
[Medusa sidebar layout](https://docs.medusajs.com/user-guide/tips/layout-configurations)

### Directus — top-level modules, each with its own navigation

Directus splits the Data Studio into **modules** — Content, Users, Files, Insights, Flows, Settings
— shown in the left module bar. Each module controls its own navigation bar for its sub-pages, and
the module bar is configurable in Project Settings.

**Borrow:** module/domain labels, not phases; each top-level area can have its own sub-navigation.
Noname does not need to copy the icon rail, but the "top-level area owns its own pages" model is a
good fit for a growing Settings area.

[Directus modules](https://directus.com/docs/guides/extensions/app-extensions/modules),
[Directus project settings](https://directus.com/docs/configuration/project-settings)

### Cal.com — flat primary objects; Settings grouped by job, with empty groups hidden

Cal.com's main navigation is a flat list of objects/work surfaces (Event Types, Bookings,
Availability, Apps, and More). Its settings navigation is grouped by job — **My account**,
**Security**, **Developer**, **Team** — and a group is hidden when the user has no permitted pages.
The settings pages are included in settings search and the command palette; unavailable pages are
left out of both.

**Borrow:** flat primary items; settings grouped by job; permission pruning hides whole groups
when empty; settings search/command-palette parity.

[Cal.com primary navigation source](https://raw.githubusercontent.com/calcom/cal.com/main/apps/web/modules/shell/navigation/Navigation.tsx),
[Cal.com settings page permissions](https://cal.com/docs/features/settings-page-permissions)

### PostHog — products grouped by category, not by one "Analytics" umbrella

PostHog's sidebar is a customizable list of products, grouped by categories such as **Analytics**,
**AI engineering**, **Monitoring**, **Product engineering**, **Data**, **Tools** and
**Messaging**. Feature flags sit under **Product engineering**, not under Analytics or Monitoring;
Session Replay is also Product engineering. Account/project/organization settings are separate, and
the sidebar can be customized and starred.

**Borrow:** group by the product's domain; don't put flags under analytics; separate Settings;
optional customization comes after the default is good.

[PostHog product categories](https://raw.githubusercontent.com/PostHog/posthog/master/frontend/src/products.json),
[PostHog account settings](https://posthog.com/docs/settings/account-settings)

### GitLab — job phases work because the product has one shared lifecycle; Admin is separate

GitLab's context-specific left sidebar is organized around its DevSecOps lifecycle (for example
**Plan > Work items**, **Operate > Environments**). The top bar's **Search or go to** switches
contexts; the **Admin** area is a separate control in the upper-right, not a work section; users
can pin frequently used items.

**Borrow:** the Admin area is a separate context; search/command is the context switcher; pinning
is a later optimization. Do not copy GitLab's phase labels — they work because GitLab users share
one lifecycle. Noname is a multi-domain platform, so phase labels such as "Authoring" and
"Operations" are not a shared vocabulary.

[GitLab interface tutorial](https://docs.gitlab.com/tutorials/left_sidebar/),
[GitLab Operate > Environments](https://docs.gitlab.com/ci/environments/deployments)

### Grafana — navigation sections; Administration separate; sections own their pages

Grafana's navigation has sections, with **Administration** separate from the observability work.
Administrators can move app plugin pages or whole plugins to another section, using a sort weight
within that section. Its plugin-management docs describe this as tuning the navigation to the
user's work.

**Borrow:** sections with explicit placement/order; Administration as its own destination. A
section is a place a page belongs to, not a phase label glued over unrelated pages.

[Grafana navigation placement](https://grafana.com/docs/grafana/latest/administration/plugin-management/customize-nav-bar/),
[Grafana Administration](https://grafana.com/docs/grafana/latest/administration/)

### WordPress — flat domain menus with Settings at the end

The classic WordPress admin has top-level menus such as Posts, Media, Pages, Comments, Appearance,
Plugins, Users, Tools and Settings. The label names the thing being managed; Settings is the
configuration bucket at the end.

**Borrow:** plain object/domain nouns and a trailing Settings entry. It is old, but it is a useful
check that a multi-domain admin does not need abstract "Authoring" buckets.

[WordPress administration screens](https://wordpress.org/documentation/article/administration-screens/)

## The rule that emerges

1. **Name the thing, not the stage.** Use nouns from the operator's vocabulary: Content, Forms,
   Workflows, Orders, Audiences, Feature flags, Settings. "Authoring" and "Operations" are phases;
   "Navigation" names the container. Only use phase labels where users share one lifecycle (GitLab).
2. **Primary work is flat.** Dashboard and the core work surfaces are direct items in the first,
   unlabelled group. Do not wrap them in an "Authoring" heading. If the list grows past roughly
   eight items, group a genuine sub-domain (for example all content/publishing surfaces) — not a
   phase.
3. **Group only related secondary surfaces; never wrap one item.** A heading should tell you
   something the item label does not. "Operations > Orders" does not; "Targeting > Feature flags"
   does (it tells you the job). Show single items directly; let the group appear when it has a
   second member.
4. **A product domain owns its own configuration; Settings is cross-cutting.** Auth, site address,
   languages, integrations and access are org/site-wide configuration. AI provider/model setup is
   part of the AI capability, so AI stays with Agents. This is why "AI contains settings and work"
   is not by itself a fault; the fault was the abstract top-level bucket and flags under analytics.
5. **Settings is a trailing context, not a peer work group.** Put it at the bottom. When it grows,
   use a separate settings sidebar/context (Medusa) with job groups (Site, Access, Connections);
   do not add a third level inside the main nav.
6. **Account is a profile menu, not a work area.** The avatar/top bar is its home (Medusa, GitLab,
   PostHog). Do not put "My account" alongside orders or workflows.
7. **Platform is a separate console.** Administering the platform is a different job from running a
   tenant (GitLab Admin area; Grafana Administration). Do not present it as a tenant work group.
8. **Permissions prune pages and empty groups.** The manifest already filters routes; the client
   already drops empty sections. Keep that — a hidden item must not leave a phantom heading or an
   empty gap. (Cal.com hides a settings group when none of its pages remain.)
9. **Order is frequency, not alphabet.** Primary work first; the things operators use to run the
   business next; settings last. Search/command palette, not another nav tier, is the escape hatch
   for infrequent pages.
10. **Validate labels with a tree test.** Ask 5 operators to find "change the site address",
    "review an agent draft", "turn on a feature flag", "see why a run failed" and "invite someone to
    a folder". If they cannot find the group, the label is wrong, not the test.

## Why the previous proposal loses

| Previous proposal | Problem | Better |
|---|---|---|
| **Authoring** — Routes, Content, Forms, Workflows, Layouts | A phase, not a domain. Forms collect data, Workflows automate, Layouts render; a user looking for "Orders" or "Agents" does not mentally file them under authoring. | Leave these as direct primary work; group only if the primary list grows and the sub-domain is real. |
| **Operations** — Orders | One item wrapped in a synonym. Medusa puts Orders directly in its main domains. | Orders is a direct primary item; add a Commerce group only when there are multiple commerce surfaces (products, customers, discounts). |
| **Settings** — Auth, Languages, Domain, Integrations, Access, Audiences | Mixes cross-cutting configuration (auth, domain, access) with a product capability (Audiences). Also sits in the middle because its route order is lower than AI/Observability. | Move Audiences to Targeting; keep only cross-cutting config in Settings; move Settings to the bottom. |
| **AI** — AI & LLM, Agents | At first glance this mixes settings and work. On the OSS evidence, a product domain owning its own configuration is normal; the original blanket "group by job" rule was too crude. | Keep AI as a domain; put its provider/model configuration with its agents. If you later make Settings a pure configuration mode, revisit this explicitly (it reopens the accepted AI IA). |
| **Observability** — Analytics, Feature flags, Session replay, Traces | Flags are a release/targeting control, not observation. PostHog puts them under Product engineering, not Analytics/Monitoring. | Keep Observability for Analytics/Replay/Traces; move flags to Targeting. Rename Observability to Insights if the audience is non-technical. |
| **Account** — My account | A personal settings page styled as a work area. | Profile menu after the top bar; keep a route only as the destination. |
| **Platform** — platform console, LLM, routes management, fallback language | Administering the platform is a different job; on a tenant host the group is absent anyway. | Separate platform console; expose it as an Admin/Platform context (GitLab upper-right / Grafana Administration). |

## Mapping current → revised

| Revised group | Items | Change vs today |
|---|---|---|
| **Primary** (first group, no visible label) | Dashboard, Routes, Content, Forms, Workflows, Layouts, Orders | Same items; drop the internal `Navigation` name; do **not** add an "Authoring" heading. |
| **AI** | AI & LLM, Agents | Unchanged; keeps the accepted AI IA. Product-domain configuration stays with the domain. |
| **Targeting** | Audiences, Feature flags | Audiences moves out of Settings; Feature flags moves out of Observability. |
| **Observability** | Analytics, Session replay, Traces | Flags removed; otherwise unchanged. "Insights" is the friendlier label if operators are non-technical. |
| **Settings** | Auth settings, Site languages, Site domain, Integrations, Access | Audiences removed; group moved to the bottom. |
| **Platform** | platform console, Admin panels & routes, Platform LLM, Admin fallback language | Platform host only. Not a tenant group. |
| **Account** | My account | Moves to the profile menu once the top bar exists; until then, keep it as the last group. |

**Label choices to test before shipping:** `Targeting` vs `Audience & flags`; `Observability` vs
`Insights`; `AI & LLM` vs `AI settings`; `Site languages` vs `Languages`. Use the label the
operator would say, not the one the code uses.

**Order note.** Sidebar group order is **not** a separate setting: it is the minimum route `order`
in each section, then the label. Today Settings has order 100–160, AI 170–184, Observability
200–230, so Settings renders **before** AI/Observability despite being a "settings" group. To put
Settings at the bottom, the settings routes must be ordered after the work groups (for example
Primary 10–70, AI 80–89, Targeting 100–110, Observability 200–230, Settings 300–350; exact numbers
are free). The first section's label remains hidden. Verify the resulting group order on both
tenant and platform hosts. If Account has to remain until the profile menu ships, give it an order
after Settings so it stays last.

## Migration and verification notes (for a future implementation)

- This is a **metadata/label** change: route `section`, route `order`, the admin label packs and
  the shell's nav derivation. No route URLs need to change, and no new page is needed.
- Keep one level in the main sidebar: **section → item**. The only allowed extra level is a
  **separate Settings context/sidebar** later; do not add collapsible sub-items to the main nav.
- Rename the internal first section from `Navigation` to `Primary` (or `Workspace`); it stays
  hidden. Do not add a visual label only to satisfy the data naming.
- Settings route orders must move after the work groups. The current placement is a consequence of
  numeric order, not a designed decision.
- Account: keep `/admin/settings/account` reachable, but remove its nav entry once the top-bar
  profile menu is live.
- Platform: the route `surface` already separates the platform console from tenant routes. Keep
  that gate; do not introduce a tenant Platform group.
- Empty groups are already filtered by the manifest/client; verify after the change with roles
  that lose some groups (for example an editor without Access or AI permissions). A hidden group
  must not leave a heading or a gap.
- Verify at 1440 px and 375 px, tenant and platform, owner/editor/analyst roles, and with the active
  nav on detail routes (e.g. a route detail must still highlight Routes).
- No live browser walk is claimed by this research; implementation needs its own walk.

## Validation before shipping

Run a short tree test with 5 operators, showing only the group labels and item labels:

1. "Change the site address." → **Settings → Site domain**.
2. "Review an agent draft waiting for you." → **AI → Agents** / the review queue (top-bar inbox
   shortcut).
3. "Turn a feature on for a subset of visitors." → **Targeting → Feature flags**.
4. "See why a checkout run failed." → **Workflows** (its run history) / **Observability →
   Traces** for the technical request.
5. "Invite a teammate to a folder." → **Settings → Access**.

Pass = each task is found without a prompt. If "Where do I author?" or "Where is Operations?" is
the first thing someone asks, the label is doing the wrong job.

## Sources

- [Medusa Admin guide](https://docs.medusajs.com/user-guide)
- [Medusa Settings](https://docs.medusajs.com/user-guide/settings)
- [Medusa sidebar layout](https://docs.medusajs.com/user-guide/tips/layout-configurations)
- [Directus modules](https://directus.com/docs/guides/extensions/app-extensions/modules)
- [Directus project settings / module bar](https://directus.com/docs/configuration/project-settings)
- [Cal.com primary navigation source](https://raw.githubusercontent.com/calcom/cal.com/main/apps/web/modules/shell/navigation/Navigation.tsx)
- [Cal.com settings page permissions](https://cal.com/docs/features/settings-page-permissions)
- [PostHog product categories](https://raw.githubusercontent.com/PostHog/posthog/master/frontend/src/products.json)
- [PostHog account settings](https://posthog.com/docs/settings/account-settings)
- [GitLab interface tutorial](https://docs.gitlab.com/tutorials/left_sidebar/)
- [GitLab Operate > Environments](https://docs.gitlab.com/ci/environments/deployments)
- [Grafana navigation placement](https://grafana.com/docs/grafana/latest/administration/plugin-management/customize-nav-bar/)
- [Grafana Administration](https://grafana.com/docs/grafana/latest/administration/)
- [WordPress administration screens](https://wordpress.org/documentation/article/administration-screens/)

Repo evidence: `packages/seeding/src/profiles/platform/admin-registry-seed-data.ts` (sections,
route order, surfaces), `packages/client/src/platform/admin-manifest.ts` (section derivation and
empty-group filtering), `packages/client/src/admin/components/shell/AdminNav.tsx` (first label
hidden), `packages/layout-defaults/src/specs.ts` (shell account props), and the 2026-12-25
admin UX set.
