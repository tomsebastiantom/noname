# Team members + Content access — unify, widen, or reorganise?

**Status:** analysis only — **no code changed**. Written for owner review on 2026-12-24.
**Scope:** `/admin/settings/users` (Team members), `/admin/settings/scope` (Content access), the admin
shell width, and the shared table/card patterns.
**Evidence:** source read. The browser tab was signed out, so the numbers below are measured from the
layout code, not from screenshots.

**Related earlier work:** [ADMIN-ACCESS-AND-USER-MANAGEMENT-UX.md](../2026-12-05/ADMIN-ACCESS-AND-USER-MANAGEMENT-UX.md)
already records the "two screens to answer one question" gap and the user-drawer link.

---

## 1. The short answer

1. **The fixed widths are real, and they are too narrow for these two pages.** Team members caps its
   whole page at `max-w-3xl` (48rem / 768px) and its invite card at `max-w-xl` (36rem / 576px);
   Content access caps its page at `max-w-2xl` (42rem / 672px). The content is left-aligned, so the
   unused space is all on the right.
2. **Removing those caps is not the whole fix.** The admin shell itself has a non-collapsing 224px
   sidebar and fixed `p-8` padding. At narrow widths that, not the page cap, is what breaks responsive
   use.
3. **Unify the frame, not the forms.** Team members and Content access should become one clearer
   "Access" area with separate tabs/routes for People, Teams and Folder access. Do **not** merge them
   into one long page: they are two different authority models (org role vs content scope), and one
   page would repeat the current four-card wall.
4. **The UX preference in comparable tools is list-first.** A full-width table is the primary
   surface; creating a user is an action (button → drawer/dialog), and the per-row detail carries the
   lifecycle actions. Forms stay narrow; tables do not.

---

## 2. What is actually applied today

| Surface | Where the cap is | What it means at a 1440px viewport |
|---|---|---|
| Team members | [`UsersAdminForm.tsx:141`](../../packages/client/src/admin/components/team/UsersAdminForm.tsx#L141) `max-w-3xl` | Admin area is about 1152px wide after the 224px sidebar and 64px padding; the page uses 768px and leaves **~384px** empty on the right. |
| Team members invite card | [`UsersAdminForm.tsx:178`](../../packages/client/src/admin/components/team/UsersAdminForm.tsx#L178) `max-w-xl` | Even after the page is widened, this card stays 576px. That is fine for a form, but wrong for an always-visible primary action. |
| Content access | [`ScopeAdminForm.tsx:302`](../../packages/client/src/admin/components/team/ScopeAdminForm.tsx#L302) `max-w-2xl` | The same admin area is 1152px; the page uses 672px and leaves **~480px** empty. |
| Content access tables | Child sections and `overflow-x-auto` wrappers | The tables do not have their own cap; they are only as wide as the 672px parent. They can scroll, but they never use the free space. |
| Admin shell | [`AdminShell.tsx:31-46`](../../packages/client/src/admin/components/shell/AdminShell.tsx#L31-L46) | `aside w-56 shrink-0` + `p-8`; no breakpoint. At a 375px viewport the main column is ~151px, leaving **~87px** after padding. |
| Shared table | [`table.tsx:9-13`](../../packages/client/src/components/ui/table.tsx#L9-L13) | Wraps the table in `overflow-auto`, so narrow content scrolls rather than clips. Correct defensive behaviour, but not a substitute for a responsive layout. |

At 1920px the same gap grows to roughly 864px (Team members) and 960px (Content access), because the
sidebar and padding are fixed while the page cap is not fluid.

These caps are not accidental. They are a reading-width choice: a 768px text column is comfortable. The
problem is that the same measure was applied to **data surfaces** (four-column tables, four stacked
cards, several selects and a membership picker), where the eye expects the table to use the available
width. It is also not one system: adjacent admin pages use `max-w-4xl`, `max-w-3xl` and `max-w-5xl`
(Account, Dashboard, agent workspace), so there is no shared content-width rule to follow.

**Conclusion:** yes, a fixed width is applied, and yes, widening is justified. But the root cause is
the absence of a shared admin page container, not those two class names alone.

---

## 3. Why Team members and Content access are related but not the same page

| | Team members | Content access |
|---|---|---|
| Question it answers | "Who is on staff, and what is their org role and account state?" | "Which folder can which team edit or publish, and who is on that team?" |
| Objects | ZITADEL users, org/project roles, MFA, account state | Folders (collections), content teams, folder↔team tuples, agent tuples |
| Actions | Invite, change role, reset MFA/password, deactivate/reactivate, remove | Create/delete folder or team, bind/unbind, add/remove team member |
| Screen shape | One table + one invite form | Four stacked cards: Folders, Teams, Folder access, Team members |

The overlap is the **person**: a staff member is also a member of content teams. Today the user detail
drawer already summarises teams/folders and links to Content access for changes
([`labels.ts:1245-1252`](../../packages/layout-defaults/src/labels.ts#L1245-L1252)). That is the right
seam: the person view is a read model of access, not a second editor for tuples.

Merging all fields into one page would:

- mix two different authorities (org role from ZITADEL vs content scope from Keto tuples) in one form;
- make a very long page on top of an already four-card Content access panel;
- create ambiguity about which "role" is being changed (staff role vs team membership slot);
- risk recreating the permission disagreements already described in the 2026-12-05 analysis.

It also causes a naming collision today: **Team members** is the nav page for staff, while
Content access has an inner section also titled **Team members**
([`labels.ts:2166`](../../packages/layout-defaults/src/labels.ts#L2166)) that actually means "people on
this content team". That inner label should become "Team membership" (or "People on this team") in any
future change.

---

## 4. What comparable OSS admin tools do

| Tool | Shape | What to copy |
|---|---|---|
| **Medusa** | Settings → Users is the people list; a row opens a user detail page; invite is a separate action; Roles/Policies is its own settings area. The invite page shows a pending-invites table. | List-first People page, row detail, invite as an action rather than a permanent form card. |
| **Directus** | Users are managed as users; roles, policies and permissions are configured as access control, separate from the user list. | Keep the person record separate from the permission model; link from one to the other. |
| **Grafana** | Administration → Users and access groups Users, Teams and Service accounts as related pages under one area. Role assignment lives in the user list/detail. | One access-oriented area with tabs/sections, not one giant form. |
| **Payload** | Users is an auth-enabled collection; access rules are configured in code, and the admin panel's collapsible sidebar is explicitly described as giving "greater horizontal real estate". | List views can use the width; access rules are a distinct concern; the nav should get out of the way on smaller screens. |

Sources: [Medusa Users](https://docs.medusajs.com/user-guide/settings/users),
[Medusa Invites](https://docs.medusajs.com/user-guide/settings/users/invites),
[Medusa Roles](https://docs.medusajs.com/user-guide/settings/roles),
[Directus Access Control](https://directus.com/docs/guides/auth/access-control),
[Grafana organization users](https://grafana.com/docs/grafana/latest/administration/user-management/manage-org-users/),
[Payload Admin Panel](https://payloadcms.com/docs/admin/overview).

The common pattern is not "one form for everything". It is:

- **principals** (people) and **permissions/scope** (roles, teams, folder rules) are different pages;
- they sit under one clear area or tab set;
- the list is the primary surface and rows open detail;
- create/edit actions are buttons, drawers or dialogs, so they do not permanently consume half the
  page.

---

## 5. Recommended IA: one Access area, three tabs

This is the "unify" that makes sense: unify the **entry point, header, container and vocabulary**, while
keeping the data and write paths separate.

| Tab | Content | Absorbs |
|---|---|---|
| **People** | Team member table full-width, invite button, row drawer with identity/role/lifecycle and an "Access" summary linking to the folder view. | Current Team members. |
| **Teams** | Content teams: create/delete, per-team membership and editor/publisher slots. | Current Content access "Teams" + "Team members" sections. |
| **Folder access** | Folder↔team edit/publish rules, folder management, agent folder access. | Current Content access "Folders", "Folder access" and agent bindings. |

Why three tabs: Content access is already four long cards with a three-step instruction at the top. A
single People/Content access pair would still contain that wall. Splitting it by the object the
operator is thinking about ("a person", "a team", "a folder") makes each screen one job and lets a
person's access summary link directly to the relevant tab.

**Conservative option if tabs are too much for this round:** keep the two routes and nav items, unify
only the page container and table pattern, and add a bidirectional link (person drawer → Content
access; Content access member row → person). This is the least disruptive change and still fixes the
user-visible width problem. It does not solve the inner "Team members" naming collision unless that
label is renamed.

**Not recommended:** one route with both full forms stacked. It makes a longer page, mixes authority
models, and hides the simple People list behind access configuration.

---

## 6. Responsive and width proposal

### 6.1 One admin page container, two measures

Replace per-page root caps with one shared layout primitive (name illustrative):

- **Wide/list mode:** fills the admin content area up to a sensible high cap (roughly 1440–1600px),
  with responsive gutters (`p-4 sm:p-6 lg:p-8`). This is the default for tables, dashboards and
  multi-column work.
- **Form/reading mode:** the page still fills the area, but the form column is capped around 576–768px.
  This keeps inputs scannable without leaving an empty half-page behind a table.
- **Grid:** a 12-column grid at large widths; the table spans the full row; invite/creation controls
  are a button → drawer/dialog, or a right-hand panel only at `xl+`. Everything stacks below `lg`.

This fixes the real inconsistency: page width becomes an explicit page-level decision instead of a
`max-w-*` class chosen independently in each component.

### 6.2 Team members

- Make the table the full-width primary card.
- Move "Invite member" to a button in the page header that opens a drawer or dialog. This mirrors
  Medusa and removes the narrow always-visible card.
- Keep inputs inside the invite form capped; do not stretch them to the full card.
- On narrow screens, the table should either scroll internally with a sticky first column or switch
  to row cards. The row drawer should be full-width below `sm`.

### 6.3 Content access

- Folders, teams, folder access and membership should not all be ever-open cards in one narrow column.
  Under the tab model each tab is a full-width table/list with its create action in a drawer/dialog.
- The folder-access table is the main table: fill the tab width; keep action columns compact; allow
  horizontal scroll inside the card if needed, never page-level overflow.
- The "add people" picker and team selectors should sit in a constrained form area, not stretch across
  1600px.

### 6.4 Shell

- Collapse the sidebar to an off-canvas drawer below roughly `lg`; expose a menu button and
  skip-to-content. At 375px the current fixed sidebar leaves almost no usable content area.
- Reduce padding at small widths instead of keeping `p-8` everywhere.
- Preserve the "You" badge, last-admin guards, permission-filtered nav and deep links. Grouping tabs
  must not change who sees what.

### 6.5 What "full screen" should not mean

- Do not remove every max width. Full-width prose and full-width two-field forms become harder to
  read and scan.
- Do not hide table columns on small screens without an alternative; that loses information.
- Do not widen the page while leaving the shell's 224px sidebar and fixed padding to consume the
  viewport.
- Do not merge the two domains to achieve visual consistency; consistency comes from the container,
  row action, drawer and table patterns.

---

## 7. Does unification make sense? Decision framing

**Yes, if "unify" means:** one Access area, one header/frame, one table pattern, one row-detail
pattern, one invite/create pattern, and cross-links between person and folder access.

**No, if "unify" means:** one page that edits staff roles, account lifecycle, content teams, folder
bindings and agent bindings together.

Why the recommended shape wins:

- the user gets one obvious place to answer "who can do what";
- each tab answers one question and can use the available width;
- the existing permission boundaries and server authority stay intact;
- the risky and expensive part (merging backend models and write contracts) is avoided.

Precedent: Medusa and Directus keep people and permissions distinct; Grafana groups related access
pages under one area; Payload treats the list as the main surface and gives the nav a collapse path.
The proposed shape follows the same pattern rather than inventing a bespoke one.

---

## 8. Suggested acceptance criteria for a future implementation

1. At 1440px, both Team member and Content access tables/cards use the available admin content width
   (within the shared high cap), not 672px/768px, and no page has a large empty right gutter.
2. At 375px, no page-level horizontal scroll; the sidebar becomes a drawer; main content has at least
   one full row of usable width; tables scroll inside their card or become row cards.
3. People table is the primary full-width surface; invite opens from a button, not a permanent
   `max-w-xl` card.
4. Content access is split by object (Teams, Folder access) and no card is wider than its content
   needs; selects/fields do not stretch across the screen.
5. The inner "Team members" label under Content access is renamed (e.g. "Team membership") so it no
   longer collides with the staff page.
6. Person drawer and Content access link to each other; no duplicated source of truth for effective
   access.
7. Permission walk unchanged: admin and access manager see both areas; editor loses both; the
   last-admin/self-action guards still behave as today.
8. Existing deep links `/admin/settings/users` and `/admin/settings/scope` still resolve (redirects
   are acceptable if the IA changes).

---

## 9. Recommendation

Do **not** remove the caps and call it responsive. Do **not** merge the two pages into one form.

Adopt one Access area with **People / Teams / Folder access** tabs, keep the separate data and write
paths, use a shared full-width page container for list surfaces, keep forms in drawers/capped columns,
and make the sidebar collapsible. If that is larger than the owner wants now, do the conservative
version first: shared container + full-width tables + invite as an action + cross-links; the tabs can
follow without changing the underlying model.

No code or tests were changed in this analysis.
