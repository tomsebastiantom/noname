# Admin shell UX L118 — top bar and sidebar chrome

**Run:** `2026-12-26-admin-shell-chrome` (generation 4).
**Base:** `origin/main` at `ff9bdc92`.
**Scope:** exactly the two rows the owner selected:
- **UX-GEN-01** — a shell-owned admin top bar with search/commands, notifications and profile; the
  page title stays in the page header.
- **UX-GEN-02** — sidebar icons, a collapsible rail with persisted state, persisted section collapse,
  and actionable work-queue counts for reviews and failed deliveries.

**Non-goals:** the revised grouping research from 2026-12-26 (labels/sections/order), the notification
action-URL/category contract, full inbox redesign, bulk actions, or any other UX-GEN row. Existing
routes, permissions and group labels stay as they are.

**Lane:** L118 (`lane/L118-admin-shell-chrome`, worktree `C:\Workspace\noname-lane-L64`), owned by the
lead. Shared files are inside the lane; no other lane is building on this worktree.

**Spec-driven UI:** `AdminShell` stays a catalog component rendered from `admin_shell`; all new
visible/accessible copy enters through flat shell labels in the catalog schema and the layout spec.
The new data hooks are host/hook-level reads; the presentation components do not issue fetches.
New icons are presentation data from the seeded route `icon` field (plus a fallback), not a second
nav list.

## Implementation outline

1. **Shell labels** — add the top-bar/search/notifications/profile/sidebar-collapse label keys to
   `layout-defaults` base shell labels, the catalog `AdminShell` schema, the seeded shell spec (via the
   base set) and the fr-CA admin language pack. No hardcoded UI copy.
2. **Shell data** — hook-level client reads for unread count/inbox items (existing notification APIs
   plus SSE), agent review-queue count, and overview `deliveries_failed`; session identity via the
   shared admin session read.
3. **Top bar** — shell-owned, responsive; search/command dialog (route navigation + open
   notifications + toggle sidebar + sign out), notification popover with unread count/list/mark
   read/mark all/open inbox, profile menu with identity/My account/sign out. Page title remains in
   `AdminPageHeader`.
4. **Sidebar** — icons from route metadata, persisted desktop collapse rail, persisted section
   collapse, badges keyed by route href and only shown for positive actionable counts.
5. **Seed** — add icon names to the nav route seeds; manifest nav items carry the icon.
6. **Tests** — race/action tests where useful, UI tests for both features, label/pack schema fixtures
   updated; every new test is expected to fail on the pre-change tree.
7. **Reviews** — standards + spec/DDD + spec-driven-ui review; fix findings; full gates; live DSH
   browser walk on merged head; cluster/push.

## Acceptance

- Top bar visible on every admin page at desktop and 375 px; title still rendered once by the page
  header.
- ⌘/Ctrl+K opens search; routes/actions work; Escape closes and focus returns; route navigation works.
- Bell shows unread count, opens a truthful list, marking read/all updates, failures are named and
  retryable; no notification is marked read by an unverified success.
- Profile shows the signed-in identity and a menu with My account and sign-in/out.
- Sidebar has icons for routes, collapse rail persists across reload, section collapse persists,
  badges show only positive review / failed-delivery counts and are announced accessibly.
- No new route, no schema/permission change, no hardcoded copy, no direct fetch in a catalog
  component; all label packs validate.
