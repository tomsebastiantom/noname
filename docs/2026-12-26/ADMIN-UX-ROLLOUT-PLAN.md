# Admin UX rollout — grouped implementation plan

**Run:** `2026-12-26-admin-ux-rollout` (generation 5).
**Base:** `ad3d2d6a` (Bun 1.5 main; L118 admin shell already merged/verified).
**Backlog of record:** [ADMIN-UX-ISSUE-REGISTER.md](../2026-12-25/ADMIN-UX-ISSUE-REGISTER.md)
(137 IDs) and the area documents it indexes. **Plan:** this file.
**Contract:** `docs/AGENT-OPERATING-CONTRACT.md`.
**Gate:** `bun run verify`; build `bun run build`; live UI gate is the DSH-sidebar live walk from
the merged head. `scripts/verify-ui.mjs` is removed — never cite it.

Owner direction: finish the immediate shell follow-ups first, then continue the rest of the admin UX
research set in priority order. Group similar rows by shared write scope; use OSS precedent where
the area docs record it; keep the spec-driven UI rules (flat props, no hardcoded copy, no fetch in
catalog components) and run Standards + Spec/DDD + Spec-driven-ui review before merge.

## Write-scope groups (similar rows stay together)

| Group | Rows | Shared surface/files | Wave |
|---|---|---|---|
| **G0 Shell consolidation** | UX-GEN-05, UX-HOME-03, UX-INT-01, UX-ACCOUNT-01 | Admin shell/top bar, dashboard, Integrations, My account; shell labels/specs/seeds | **P0 (L130)** |
| **G1 Safety dialogs** | UX-ORDER-01, UX-DOMAIN-01 | Orders admin, Site domain form; consequence labels/specs | **P0 (L131)** |
| **G2 Authoring: layouts + forms** | UX-FORM-01, UX-LAYOUT-01, UX-LAYOUT-02 | Forms admin/editor, Layouts panel/editor entry, content picker | P1 |
| **G3 Feature flags** | UX-FLAG-01, UX-FLAG-03 | Feature flags admin components/specs | P1 |
| **G4 Agents / AI review entry** | UX-GEN-18, UX-AGENT-01, UX-AGENT-02 | Admin top bar/needs-review entry, Agents landing/review queue | P1 |
| **G5 Trust + settings transparency** | UX-ACCESS-02 (verify-only), UX-REPLAY-02, UX-INT-03 | Access summary, Session replay privacy card, Integrations email test | P1 |
| **G6 Cross-cutting shell/page system** | UX-GEN-03, UX-GEN-04, UX-GEN-06…UX-GEN-17 (and any remaining GEN P2/P3) | Shell labels/grouping, page frame, list state machine, URL state, jargon, preference/dirty/freshness/AI entry | P2/P3 |
| **G7 Authoring surfaces P2/P3** | UX-CONTENT-*, UX-ROUTE-*, UX-WORKFLOW-*, UX-EDITOR-* | Content, Routes, Workflows, editor | P2/P3 |
| **G8 Commerce surfaces** | UX-ORDER-02…06, commerce-adjacent settings | Orders, checkout presentation | P2/P3 |
| **G9 Settings/observability P2/P3** | UX-ANALYTICS-*, UX-TRACE-*, UX-AUTH-*, UX-LANG-*, UX-DOMAIN-*, UX-INT-*, UX-ACCESS-*, UX-AUD-*, UX-REPLAY-*, UX-AI-*, UX-AGENT-* (P2/P3) | Settings / analytics / AI / agents / replay / traces | P2/P3 |
| **G10 Platform console** | UX-PLATFORM-*, UX-ONBOARD-*, UX-ROUTESMGR-*, UX-PLATFORM-LLM-*, UX-LANGFALLBACK-* | Platform surfaces | P2/P3 |

The P1 sequence from the issue register is preserved: (1) shell consolidation, (2) safety, (3)
authoring, (4) AI/agent review, (5) trust. Within a wave, rows with disjoint files run concurrently
(max two heavy lanes on this 4-core host). Anything touching shell labels/specs or the admin registry
is serialized; the coordinator merges sequentially.

## Immediate wave (P0)

### L130 — shell consolidation
Rows: **UX-GEN-05** (move storefront/sign-out out of the sidebar into the profile menu; keep the
sidebar navigation-only), **UX-HOME-03** (remove the duplicate personal notification block from the
dashboard now that the shell top bar owns it), **UX-INT-01** (remove the In-app inbox tab from
Integrations), **UX-ACCOUNT-01** (move personal notification preferences into admin My account; the
shell notification/profile links should point there, not to storefront chrome).

Acceptance shape: no duplicate personal-inbox surfaces remain in admin; one feed is represented by
the shell top bar (and the profile/account preferences); labels are flat props; no new route or
permission; the existing notification/inbox APIs remain the source of truth.

### L131 — safety consequence dialogs
Rows: **UX-ORDER-01** (replace `window.confirm()` cancel/fulfill/refund with one consequence dialog
that names the action, amount/items/currency, irreversibility and resulting state; reason where the
API requires it) and **UX-DOMAIN-01** (site-domain rename preview current → new URL, explain that
the old address stops serving, require explicit confirmation).

Acceptance shape: no `window.confirm()` for these operations; the dialog is a flat-labeled catalog
component or existing shared UI; no direct fetch in catalog components; permission and server
contracts unchanged; keyboard/focus and error states walked.

## P1 waves after P0

- **L132 / G2**: Forms draft preview + Layouts visual-editor-first/detail and content picker.
- **L133 / G3**: Feature flags default/targeting controls and detail/evaluation/history.
- **L134 / G4**: Agents needs-review entry in the shell/top bar and the actionable two-pane review
  queue/landing.
- **L135 / G5**: effective access summary completeness, replay privacy posture, email provider test
  send/verified state.
- **UX-ACCESS-02 is verify-only:** L101/L108 already closed the direct-document and truthful-hint
  gap. Do not open a code lane for it; add the Team-drawer access-summary walk and open a follow-up
  only if the walk finds a gap.
- Recommended order after P0: **L132 alone** (broad forms/layouts scope) → **L133 + L135**
  concurrently (disjoint flags vs. trust/replay/email) → **L134 alone** (serialized shell/agents
  labels). If priority puts G4 first, run L134 before the concurrent pair. All lanes touch the
  shared label/schema/spec files, so merges remain sequential.
- After these, all 17 P1 rows are addressed; the remaining 120 P2/P3 rows are grouped by surface
  (G6–G10) and run in priority order, with each row's full finding in the area document.

## Review + merge protocol

1. Each lane starts from current `origin/main`, owns only its declared paths and its
   `docs/progress/L<N>.md` ledger, and uses Bun only.
2. Parent-failing tests for every behavioural change; scoped typecheck/lint/tests green.
3. Dual review (Standards + Spec/DDD) and the **spec-driven-ui** review checklist; findings fixed and
   re-reviewed on the new revision. Sibling-of-similar rows are group-reviewed, not merged randomly.
4. Coordinator merges each lane `--no-ff`, tags it `l<N>-merged`, runs `bun run verify` +
   `bun run build` on the accumulated head, restarts the stack from merged head, and walks the
   changed paths in the DSH sidebar browser. Update `WALKS.md`, the row/issue register, lane ledger,
   run state and closure.

## Owner-approved RFC wave — admin navigation menus as content (Phase 1, lanes L139–L142)

Owner direction 2026-12-28: implement
[RFC-ADMIN-NAVIGATION-MENUS-AS-CONTENT.md](../2026-12-28/RFC-ADMIN-NAVIGATION-MENUS-AS-CONTENT.md)
under this same run, after the current P1 lanes, with the RFC split into lanes before dispatch. The
full briefs, owned paths, acceptance tests and invariants are in
[ADMIN-NAVIGATION-RFC-LANES.md](../2026-12-28/ADMIN-NAVIGATION-RFC-LANES.md).

| Lane | Goal | Depends on | Merge / concurrency |
|---|---|---|---|
| **L139** | Shared menu tree/target contract + validator and content-field capability (additive; optional manifest shape). | none | first, alone |
| **L140** | Platform-org `navigation_menu` content type and seed entries + server `manifest.navigation` projection + label-pack node overrides + explicit extension menu contribution. Legacy route fields remain. | L139 | concurrent with L141; merge first |
| **L141** | Client cutover: sidebar, profile menu, command palette, badges and active highlighting from `manifest.navigation`; delete route-derived nav helpers. | L139; integrates with L140 | concurrent with L140; merge after L140 |
| **L142** | Legacy removal: route `nav/profileMenu/section/order/icon` from contract/server/seeds/route-manager, route `section` label overrides, old extension `nav`, required `navigation`; final gates and live walk. | L140 + L141 | last, alone |

Cutover invariant: the legacy route fields stay until L142, because the client and manifest still
use them through L140/L141. No compatibility reader or backfill ships; L142 requires a full DB
reset + migrate + seeds. Owner reset sequence for each accumulated head:
reset schemas → `bun --filter @noname/server db:migrate` → `bun run init:platform-accounts` →
`bun run seed:demo` → `bun run seed:admin-registry` → `bun run seed:admin-language` →
`bun run verify` → `bun run build` (run when lanes are idle).

## Owner-only rows

Rows that need an owner product decision or external access remain named with the exact action;
they are not converted into code tasks. No such row is currently selected for this rollout.
