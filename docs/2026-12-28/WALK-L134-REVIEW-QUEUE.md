# Walk — L134 Needs-review entry and two-pane review queue

**Rows:** `UX-GEN-18`, `UX-AGENT-01`, `UX-AGENT-02` (rider `UX-AGENT-06`).
**Walk IDs:** `W-20261228-002` / `WS-20261228-002` (first run — **failed**), rerun after the refresh
fix recorded below.
**Lane:** L134 merged `84c2f998` (tag `l134-merged`); fix lane `lane/L134-review-refresh-fix`.
**Browser:** Playwright headless Chrome fallback, because the DSH sidebar browser tools were not
exposed in this session; evidence captured in `docs/2026-12-28/walk-evidence/l134-*.png`.
**Stack for first run:** `6a5bb6f5` · generation 11 · fresh reset actually run
(`bun run env reset --yes`) at `6a5bb6f5` — 31 panels / 42 routes, both navigation menus, 2 admin
language packs. Three open review fixtures created with
`.dsh/scratch/2026-12-26-admin-ux-rollout/l134-agent-review-fixtures.ts` (agent owner admin; waiting
fixture started by editor).
**Pre-walk gates:** full verify from main at `84c2f998` — **9,509 pass / 159 skip / 0 fail**,
lint/format clean, all typechecks exit 0; `bun run build` all builds exit 0. Evidence logs:
`.dsh/scratch/2026-12-26-admin-ux-rollout/verify-l134-main.log`, `build-l134-main.log`.
(Note: the shell pipeline reported exit 1 from Bun's stderr warning while the log contains
`0 fail` and every typecheck `Exited with code 0`; this mirrors earlier clean verify runs.)

## First run — W-20261228-002: FAILED (one blocking refresh defect)

### Passed

- **Top-bar Needs-review entry:** tenant admin header shows `Needs review 3`; the entry is an
  anchor to `/admin/settings/agents/review`. Clicking the **header** entry navigates to the queue.
  Sidebar Agents badge shows `3`; there is one top-bar entry, one dashboard launcher and one
  landing link.
- **Agents landing:** `/admin/settings/agents` shows `Needs review →3`, with the review route
  resolved from `manifest.routes`. The three fixture rows are present in the agent registry.
- **Route resolution / no sidebar node:** manifest 200, `orgType: tenant`, review route
  `/admin/settings/agents/review` exists in `routes`; `reviewInNavigation: false`; `nav` contains
  no `/admin/settings/agents/review` link (0). The review URL is direct and cold-addressable.
- **Queue sections (admin):** `Needs my review 1`, `Waiting on someone else 0`, `Ready to apply 2`;
  the admin sees the editor-started fixture as Ready because admin can review and apply it. The
  editor's own view shows `Needs my review 0`, `Waiting on someone else 1`, `Ready to apply 0`.
- **Two-pane preview / diff / provenance:** selecting Needs shows request note, agent
  `L134 Review Agent` (not a raw UUID), model `gpt-4o-mini`, recorded source
  `l134-walk-source-home`, run `13400000-0000-4000-8000-000000000011`, the generated time, an open
  diff table, and the `Request changes` form.
- **Action gating:** admin (agent manager + layout/content draft write) has `Request changes`,
  `Approve all & apply (1)`, `Approve & apply`, `Approve only`, `Apply`, `Reject` enabled as
  applicable, and `You can apply: Content ✓`. The editor starter has no `Request changes` button;
  `Approve all & apply`, `Apply`, and `Reject` are disabled, and the page says
  `Waiting for someone with the permission to act on these drafts.` The editor is a run starter
  without the review gate; editing `Request changes` is review-gated.
- **Request-changes form validation:** opening the form from the Needs row shows the textarea
  `Describe the change the agent should make.`; `Send request` is disabled while empty and enabled
  after entering a note. Submitting POSTs the draft reject and returns 200.
- **Bell unchanged:** clicking `Notifications` opens the personal list (`No notifications yet.`,
  `Notification settings`) alongside the single top-bar review entry; no second personal inbox.
- **Zero-work visibility:** after all three fixtures were rejected, `/admin` top bar no longer
  shows `Needs review`, the sidebar Agents badge is gone, and the dashboard launcher remains a
  route-available link. The editor top bar is hidden; the Agents landing link remains at `0`.
- **No admin console errors**; the editor's three 403s are baseline capability calls
  (`/api/capabilities/commerce.orders.search` ×2,
  `/api/auth/yogastore/scope/collections`), not review-queue calls.

### Defect found

After submitting **Request changes** with a note on the Needs fixture, the reject returned
**200**, but for at least seven seconds the queue and shell counts remained stale:

- Queue still showed `Needs my review 1`, `Waiting on someone else 0`, `Ready to apply 2`; the
  resolved request still appeared.
- Top-bar stayed `Needs review 3`; sidebar Agents badge stayed `3`.
- Network trace: POST `/api/agents/drafts/13400000-0000-4000-8000-000000000101/reject` 200, then
  GET `/api/agents/tasks/:run`, `/approval-requests`, `/runs/:run/review` 200 — **no GET
  `/api/agents/reviews`**.
- Clicking the queue's `Refresh` button issued GET `/api/agents/reviews` 200 and immediately
  corrected the queue to `Needs 0 / Ready 2` and the top bar/badge to `2`.
- After rejecting the remaining two fixtures, the top bar eventually disappeared only after a
  full navigation to `/admin`.

**Root cause:** json-render action handlers receive the nested snapshot
`{ admin: { agentReview: { … } } }`. `refreshLoadedSurfaces` in
`packages/client/src/core/actions/agent-workspace.ts` checks
`state[ADMIN_STATE.agentReview.reviews]` (a flat JSON-pointer key), which is always `undefined` in
production, so the queue reload is skipped. Line 204 has the same flat lookup for
`ADMIN_STATE.agentRun.runId`. `packages/client/src/core/actions/flags.ts` already uses
`getByPath(state, ADMIN_STATE.flags.selectedId)` for this nested shape. Existing action tests used
a flat state fixture and therefore passed.

**Follow-up:** fix lane `lane/L134-review-refresh-fix` (base `6a5bb6f5`) uses `getByPath` for both
snapshot lookups and adds a parent-failing nested-state action test. The walk will be rerun after
that fix merges.

### Known residual (not blocking this run)

On the editor starter's Waiting row, the disabled-reason copy says
`You can apply: Content ✗ (needs content:draft_write)` / `Apply is disabled: requires
content:draft_write.` even though the starter has content write and only lacks the review gate.
The correct waiting message and disabled actions are present, and `Request changes` is absent; the
misleading kind-permission reason is recorded as `UX-DISC-01` in the issue register
(`docs/progress/L134-refresh-fix.md` records the mechanism; owner: lead).

### Evidence files

`l134-admin-home-topbar.png`, `l134-admin-review-queue.png`,
`l134-admin-review-cold.png`, `l134-admin-review-ready-selected.png`,
`l134-admin-review-waiting-selected.png`, `l134-admin-request-changes-open.png`,
`l134-admin-review-after-needs-rejected.png`, `l134-admin-review-empty.png`,
`l134-admin-agents-landing.png`, `l134-admin-zero-work-home.png`,
`l134-admin-notifications-bell.png`, `l134-editor-home.png`,
`l134-editor-review-queue.png`, `l134-editor-agents-landing.png`.
Session output: `.dsh/scratch/2026-12-26-admin-ux-rollout/l134-walk-inspect2.out`,
`l134-walk-act1.out`, `l134-walk-act2.out`, `l134-walk-refresh-repro.out`.

## Rerun after refresh fix

_Pending the fix merge and a fresh stack at the new merged head._
