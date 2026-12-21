# W-AA — authority ceiling, effect approvals, and grouped draft review live walk

**Date:** 2026-12-21 (stack started from merged main; API `:3300`, edge `:8787`, client `:5173`)
**Code:** AR-AA1 merged `fa1d7491` (tag `l79-merged`); AR-AA2 merged `3d13a555`, import-graph fix `d5d29c1a` (tag `l80-merged`)
**Scope of this walk:** admin dashboard → Create with AI → site_builder run → grouped draft review/apply; restricted starter; approval/trace state. Restricted-reviewer and effect-approval browser paths remain test-covered follow-ups (see below).

## Gate evidence on merged head

- `pnpm -r typecheck`: exit 0
- `pnpm agent:eval`: `first-slice@1.3.0` fixture **13/13**, exit 0
- Full `pnpm test`: **1032 files passed | 27 skipped (1059); 7113 tests passed | 125 skipped (7238); exit 0**
- `pnpm -r build`: exit 0
- Shared Postgres migration **0020 applied**; `approvals.integration.test.ts` **8/8** passed.
- Coordinator reseeded `pnpm seed:admin-registry` (new panels/routes created). Because the seed is
  intentionally non-destructive, the changed existing panels `admin_home`, `admin_agents`,
  `admin_agents_review` were explicitly republished through the platform-admin service
  (`docs/2026-12-21` dev operator action; deployment must publish these changed seed panels the same
  way or use the operator UI). No source change was made for this data update.

## Live browser walk

1. **Dashboard `/admin`** after republishing the home panel: **Create with AI** card above “What
   needs attention”, authority line (`Running as … · can read + propose drafts · can apply Layout,
   Content · cannot publish`), **Build a landing page** link, **Open the composer** link,
   **Drafts to review**, **Agent settings**.
2. **Composer `/admin/agents/create?agentType=site_builder&prompt=…`**: prompt prefilled and
   editable; authority line; registered agent `404294781938761764:live-site-builder`; modes
   “Generate drafts” / “Generate + request review”; no per-tool checkboxes. The site_builder
   registry record was created for this walk (registered agent
   `3577c961-f78a-42fc-9911-8e7f9770c5cf`) because the demo org had no typed agent registered.
3. **Start run** → `/admin/agents/runs/566f055d-cff3-4d0b-bb32-ce18f44da9bf`. Run completed
   (`Succeeded`, `openai/gpt-4o-mini`, task tokens 5571) **without any proposal approval stop**:
   steps `readContentInventory` (ok), `generateLayoutDraft` (ok, 16.0s), `generateContentDraft`
   (ok, 8.0s; content proposal refused `invalid_output` for product missing productId/price).
   `GET /api/agents/tasks/<id>/approval-requests` returned **`{"data":{"requests":[]}}`**.
4. **Run workspace**: timeline; `Drafts to review` grouped card; authority line
   `You can apply: Layout ✓` (content was not a valid draft); layout draft
   `a4a71a92-d666-4bd2-b11f-835af45bb2bd` (“sycamore-yoga-landing”); actions
   **Approve all & apply (1)**, **Approve & apply**, **Approve only**, **Reject**; no proposal
   approval rows/cards. Clicking **Approve all & apply** applied the draft; draft status became
   **applied** (verified via `/api/agents/drafts/<id>`), no reviewer-authority widening.
5. **Review queue `/admin/settings/agents/review`**: new copy/surface (“Open review requests for
   drafts, filtered by what you can review and apply…”); no open requests waiting (no request was
   sent in this run); “No open review requests are waiting for you.”
6. **Restricted starter (editor account)** on the same composer: authority line shows the editor's
   own ceiling, and Start is blocked with **“You can only start agents you own. This agent belongs
   to someone else.”** No run was created. (No second admin/owner was changed.)
7. **Data check:** `agent_approval_items` for task `566f055d…` = **0**; ClickHouse trace for run
   `566f055d…` = **10 spans, 0 approval spans**, kinds `run`, `step`, `tool_call`, `model_attempt`.
   Proposal generation no longer produces approval rows/spans.
8. **Two-agent workflow under the new policy:** after the admin session was re-established, started
   the existing published `live-two-agent-walk` workflow (`562927fb…`): run
   `88d9f327-25dc-4577-acf0-9a3c5fbc0af7` completed `status=done`, `stepCount=2`; site_builder child
   `cb7e38e7-75d2-5adf-bcdf-d3fb57e0faf3` and localization child
   `0be752f4-c2c3-58d5-a3ad-89b48cf658fe` both completed with **0 approval items** and no
   approval stops. ClickHouse across the three runs: **36 spans, 3 `run` spans, 9 `tool_call`
   spans, 0 `approval` spans** (kinds `run`, `step`, `model_attempt`, `tool_call`), first
   22:18:04Z / last 22:20:25Z.

## What was not walked live

- **Restricted reviewer with review gate but missing one draft-kind permission** (e.g.
  `AGENT_MANAGE` + layout-only or content-only apply) was covered by client/server tests, not a
  live seeded-user walk; all seeded non-admin users lack `AGENT_MANAGE`.
- **Guarded effect approval card** (e.g. `nango_trigger`/live write) was covered by unit/integration
  tests (grouped request, approve/reject/all/subset, one resume, authority gate, trace), not a live
  provider action in this walk.
- **Request-review notification delivery** remains `AR-AA-NOTIFY`; draft review requests open a
  queue row + audit event, no per-user notification template/trigger yet.
- Contract follow-ups recorded in backlog: `AR-AA-CONTRACT-1` (server runnable-agent/start
  projection incl. `content:draft_write`, registered allowedTools/ownership), `AR-AA-CONTRACT-2`
  (`canReject` + missing-permission decision reasons; UI Reject disabled unless `canApprove`),
  `AR-AA-CONTRACT-3` (effect-only request-review queue). Approved drafts cannot be rejected from
  the UI until `canReject` is projected (safe narrowing).
- Admin panels changed by seed require explicit publish on existing environments (the seed preserves
  operator edits); this walk republished `admin_home`, `admin_agents`, `admin_agents_review` via the
  platform-admin service.

## Result

The primary product journey is live-verified: **dashboard launcher → composer with authority line
→ site_builder run with no proposal approvals → grouped draft review → Approve all & apply →
applied**, with restricted-starter blocking and no approval rows/spans for proposal generation.
Restricted-reviewer/effect-card live paths and notifications remain the named follow-ups above.
The two-agent workflow under the proposal-auto policy is live-verified with no approval rows/spans.
