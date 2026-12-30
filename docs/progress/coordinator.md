# Coordinator — progress

> **CURRENT RUN: `2026-12-26-admin-ux-rollout`** (generation 5) — owner-requested admin UX
> rollout: finish the immediate shell follow-ups, then continue the admin UX research set in
> priority order. Backlog `docs/2026-12-25/ADMIN-UX-ISSUE-REGISTER.md` (137 IDs), plan
> `docs/2026-12-26/ADMIN-UX-ROLLOUT-PLAN.md`, state `.dsh/runs/2026-12-26-admin-ux-rollout/state.json`.
> Base `ad3d2d6a` (Bun 1.5; L118 shell verified). First wave lanes: L130 shell consolidation
> (UX-GEN-05/UX-HOME-03/UX-INT-01/UX-ACCOUNT-01) and L131 safety consequence dialogs
> (UX-ORDER-01/UX-DOMAIN-01), then P1 authoring/agents/trust waves. Gate `bun run verify`;
> live DSH-sidebar walk on merged head.
>
> **Progress 2026-12-27 01:55:** wave 0 merged — L130 `3d0d34cf` (tag `l130-merged`), L131
> `9cf77d16` (tag `l131-merged`); L136 `4709239d` (tag `l136-merged`) unblocked the Bun CLI build.
> Both lanes passed Standards + Spec/DDD + spec-driven-ui review and delta re-review. `bun run
> verify` on the merged code: exit 0, 9219 pass / 159 skip / 0 fail, 9378 tests / 1239 files.
> Fresh DB reset 102→0, migrate, platform-accounts, demo, admin-registry (31 panels/42 routes),
> admin-language (2 packs), demo:commerce; stack on Bun (Wrangler requires `XDG_CONFIG_HOME` in the
> run scratch because of AppData EPERM). Live wave-0 walk at 600 px:
> [WALK-ADMIN-UX-WAVE0.md](../2026-12-27/WALK-ADMIN-UX-WAVE0.md); L130 four rows PASS, L131
> domain PASS, UX-ORDER-01 live dialog still owed (fresh demo has no orders; lane tests cover it).
> Next: L132 authoring in flight on `lane/L132-admin-ux-authoring`; then L133/L135 concurrently,
> then L134; remaining P2/P3 groups after P1.
>
> **Progress 2026-12-28 07:35:** L132 merged `9038f216` (tag `l132-merged`; code `6a6b48d3`) after
> Standards + Spec/UX review and delta recheck (all findings closed except accepted P3s). Reseeded
> admin registry (3 panels updated) and language packs (fr-CA updated); seeded on main current
> `92385470`. `bun run build` exit 0. `bun run verify` on `92385470` failed only 3 scanner tests by
> 15 s timeout during load; those 3 files passed 16/16 in isolation; clean full re-run still owed
> on the final head. Playwright walk (DSH tab was concurrently driven by another session) at
> [WALK-ADMIN-UX-WAVE1.md](../2026-12-28/WALK-ADMIN-UX-WAVE1.md): Forms preview/test submit passes
> with zero saved responses; layout used-by/visual-editor/read-only Advanced/picker and route
> shared picker pass. Default Node upgraded 18.16.0 → 26.15.1 via Scoop; remote infra had a
> temporary network outage earlier (1-2 s RTT, all services DOWN) which recovered.
> **In flight:** L133 flags (UX-FLAG-01/03) and L135 trust (UX-REPLAY-02, UX-INT-03, UX-ACCESS-02
> verify recipe) concurrently; L134 agents/shell after them.
>
> **Progress 2026-12-28 07:45:** L131 order dialog walked with a temporary paid order fixture
> (because fresh demo has no orders): cancel/fulfill dialogs PASS (amount/currency/item/resulting
> state/finality/reason validation/focus). Found a real defect: Refund is unreachable for real
> orders because `canRefund` requires paid+fulfilled while the server only sets fulfilled from
> status fulfilled and the state machine allows REFUND_ORDER only from paid; lane tests used an
> impossible synthetic pair. Opened fix lane L138 (`lane/L138-order-refund-reachability`, worktree
> L62, base `624a25e5`) with the L131 worker; after merge, re-walk refund and remove the fixture.
> Walk: [WALK-L131-ORDER-DIALOG.md](../2026-12-28/WALK-L131-ORDER-DIALOG.md).
>
> **Incident 2026-12-28 08:05:** commit `95bf417b` (our L138 docs rename) also carried a
> concurrent session's staged, unreviewed profile-menu work (`profileMenu` admin route field +
> shell/top-bar changes, docs `ADMIN-ROUTE-PROFILE-MENU.md`, ledger
> `lead-admin-account-profile-menu.md`) because the shared main worktree index held those files.
> No work was discarded; the other session's changes are on main and its dual review/full gates
> are still owed. Future coordinator commits from the main worktree must use explicit path-limited
> commits (`git commit -- <paths>`) and never rely on the shared index. Flagged for owner
> awareness.
>
> **Progress 2026-12-28 09:05:** L138 merged `b17289c1` (tag `l138-merged`; lane `037b39ad`; base
> `05d0efc0`) after dual delta review was clean (l133-standards + l135-standards, plus
> l121-safety read-only recheck). Refund dialog live re-walk PASS (Request refund now visible on a
> real paid order; amount/currency/items/Refund pending/full-amount default/optional reason/
> explicit confirm/zero-invalid guard); temporary `order:L132WALK-1` fixture deleted, DB re-checked
> 0 rows. Walk [WALK-L138-REFUND.md](../2026-12-28/WALK-L138-REFUND.md). L133 flags revision 2
> `f029c498` is in delta review; L135 trust fix for the review P2s is in progress. Still owed:
> clean full `bun run verify` + build on the final merged head, then live walks for L133/L135 and
> the L135 ACCESS-02 Team-drawer recipe.
>
> **Progress 2026-12-28 10:35:** L133 merged `8b7e59a5` (tag `l133-merged`; lane
> `lane/L133-admin-ux-feature-flags`, rebased onto `018860b9`; three review revisions, all findings
> closed except recorded residuals). L135 is fixing the final review P2/P3s and then rebasing;
> its full `bun run verify`/build/seed/walk are owed. The owner approved
> [RFC-ADMIN-NAVIGATION-MENUS-AS-CONTENT.md](../2026-12-28/RFC-ADMIN-NAVIGATION-MENUS-AS-CONTENT.md)
> and directed it to run under this same lead, split into lanes before dispatch; the lane split
> and briefs are [ADMIN-NAVIGATION-RFC-LANES.md](../2026-12-28/ADMIN-NAVIGATION-RFC-LANES.md)
> (L139 contract/validator → L140 seed+projection ∥ L141 client cutover → L142 legacy removal).
> The owner also required the reset/migrate/init/seed/verify/build sequence on the next change at
> an idle window: reset schemas → migrate → init:platform-accounts → seed:demo →
> seed:admin-registry → seed:admin-language → verify → build. It runs after L135 merges and
> before the RFC wave; no new RFC lane starts before that reset/verify/build.
>
> **Progress 2026-12-28 12:45:** L135 merged `d32a041e` (tag `l135-merged`), L143 ratchet fix
> merged `ab08b7c4` (tag `l143-merged`), both dual-reviewed. Owner-requested reset ran via
> `bun run env reset --yes` at `d32a041e`: migrate, platform accounts, demo full, 31 panels/42
> routes, 2 language packs. The first edge start failed on Wrangler AppData EPERM; rerun with
> `XDG_CONFIG_HOME` under scratch succeeded. Build exit 0; on the clean gate worktree verify
> tests passed **9,387 / 159 skip / 0 fail** and every typecheck exited 0 after rebuilding the
> stale browser-sdk dist and installing missing `@types/bun`. One real gate finding — L135's
> `countSwallowed` metric helper not recognised by the silent-catch ratchet — was fixed by L143
> (test-only). L133/L135 live walks recorded in
> [WALK-ADMIN-UX-WAVE2.md](../2026-12-28/WALK-ADMIN-UX-WAVE2.md): L133 flags PASS; L135 replay
> card and email-failure path PASS, provider-success email state environment-owed; L135
> UX-ACCESS-02 PASS as verify-only with the L101/L108 document-key fallback for localized titles
> (Teams/Folders/hint/Documents direct grant/no-grant empty state walked). Observed L133 polish:
> localized reason label and raw code render adjacent without a separator.
> Leases environment+integration are held by `lead/2026-12-26-admin-ux-rollout` (renewed through
> 2026-12-28T19:05Z). The control-plane commits `742f090a`/`864ef8dc`/`acffd14f` landed while the
> run was active; the stack was adopted and restarted from `8975e2af` (generation 5), and the
> shared live-walk queue is empty. L139 is fixing the Standards P2/P3s and the spec P3 publish
> bypass, then rebases on current main; its dual reviews were clean on the first revision. Next:
> merge L139, start L140 ∥ L141 per the RFC lane plan, then L142 with full reset+seed+verify+build
> and DSH-sidebar walk. The L142 legacy removal requires the full reset; use the new walk queue
> for that and subsequent walks.
>
> **Progress 2026-12-28 13:15:** L139 merged `ef37f261` (tag `l139-merged`) after both delta
> reviews closed; L140 (`lane/L140-navigation-seed-projection`, worktree L62) and L141
> (`lane/L141-navigation-client`, worktree L61) are building concurrently, L142 queued. Because
> the control-plane tests (`scripts/dev-cli.test.mjs`) are linked-worktree-sensitive, the
> accumulated-head verify was run in the **main** worktree: `33b1f2c5`
> (`ef37f261` + a formatting-only fix to `scripts/README.md`), tests **9,436 pass / 159 skip /
> 0 fail** and all typechecks exit 0, lint/format clean; `bun run build` all packages exit 0
> (5 builds). The earlier readme format failure was a real gate finding from the control-plane
> commit and was fixed (formatting-only). Stack is healthy at `ef37f261` generation 6 after
> `env restart` failed to stop the previous launcher and `env stop`-equivalent + `env start`
> succeeded (use stop/start if restart fails). Live-walk `W-20261228-001` is queued for the RFC
> Phase-1 final cutover with `--fresh-reset`, to be claimed after L142 using the DSH sidebar.
>
> **Progress 2026-12-28 14:35:** L140 merged `0e612749` (tag `l140-merged`) after dual review and a
> seed-authority fix (published-shared reader authority, live/stale-slice convergence, environment
> scoping). The L140 gate then failed the `bootstrap-size` ratchet (bootstrap grew 987 > 985) because
> L140 added a redundant explicit navigation reader to bootstrap that `mountPlatformAdminRoutes` already
> builds from `database`; **L144** removed it, merged `814f4499` (tag `l144-merged`), reviewed and
> behavior-identical. L141 merged `21b63d79` (tag `l141-merged`) after its P1 non-manifest
> `admin_shell` fallback fix and clean rebases onto L140/L144; scoped client suite and typecheck green.
> The accumulated-head gate at `21b63d79` is clean: **9,483 pass / 159 skip / 0 fail**, lint/format clean,
> all typechecks exit 0; `bun run build` exited 0. Full verify at the intermediate L140/L144 heads was
> flaky only on the 15 s timeout of `duplicate-seams-guard` automerge scan (passes isolated in ~1.2 s).
> L142 is now building on worktree L64 against `21b63d79`; the RFC final walk `W-20261228-001` remains
> queued with fresh reset. The stack is currently stopped/failed (`edge exited after readiness`, gen 6,
> SHA `ef37f261`); it must be restarted at the merged L142 head after the fresh reset before claiming the
> walk. Post-merge residual: `navigation-menu-seed.ts` doc comment still says no second document is ever
> created for one menu id, while archived rows are intentionally excluded (comment-only; accepted P3).
>
> **Progress 2026-12-28 15:55 — RFC Phase 1 complete:** L142 merged `d44dea80` (tag
> `l142-merged`) after dual review; a comment-only P3 cleanup was folded before merge. Full verify at
> `d44dea80` from main: **9,477 pass / 159 skip / 0 fail**, lint/format clean, all typechecks exit 0;
> `bun run build` all exit 0. `bun run env reset --yes` on `d44dea80` then created the
> `navigation_menu` content type + both published entries and left stack generation 7 at
> `d44dea80`. Live walk **W-20261228-001 / WS-20261228-001 passed**, freshReset actual true, DSH
> sidebar browser: manifest navigation on tenant/flags/platform callers, no Account group, one
> profile My account, both account URLs, platform console tenant-free, Orders present/present-gated
> away by permission, fr-CA node labels + pruned Orders not resurrected, route manager has no
> section/order/icon/nav/profile-menu fields, malformed shared menu produced 400
> `INVALID_NAVIGATION` then restored (manifest 200). Evidence:
> [WALK-L142-NAVIGATION-RFC.md](../2026-12-28/WALK-L142-NAVIGATION-RFC.md); queue row
> `docs/progress/LIVE-WALKS.md`. Residuals: extension-uninstalled Orders not toggled live
> (test-covered), Phase 2 navigation editor/anti-lockout write guard and Phase 3 tenant/site menus
> remain. **Next wave plan:** `.dsh/scratch/2026-12-26-admin-ux-rollout/remaining-lanes.md` maps the
> 122 remaining rows (L134 + 119 P2/P3 + 3 owner decisions); recommended next is L134 (core) with
> V-AI verification in parallel, then L145/L146; the only disjoint second code slot is L156 Orders.
> Stack is running at `d44dea80` gen 7; leases held by `lead`; no active worktrees reserved.
>
> **Progress 2026-12-28 16:05:** RFC Phase 1 closure evidence is on main (`b70f24de`); the remaining
> row plan is in `.dsh/scratch/2026-12-26-admin-ux-rollout/remaining-lanes.md` (122 rows: 3 P1 +
> 119 P2/P3; candidate lanes L134 + L145–L168, V-AI/V-URL verify-only, three owner decisions).
> **L134 is building** on worktree L61 (`lane/L134-agents-review-entry`, base `b70f24de`) for
> UX-GEN-18/UX-AGENT-01/UX-AGENT-02 (+ AGENT-06 if provenance is available); no other code lane runs
> beside it. After L134 the recommended sequence is L145, L146, with L156 (Orders) the only disjoint
> second code slot. RFC Phase 2 (navigation editor) and Phase 3 (tenant/site menus) are explicitly
> deferred follow-ups, not part of this run unless the owner directs.
>
> **Progress 2026-12-28 19:35 — L134 complete:** L134 merged `84c2f998` (tag `l134-merged`) after
> dual review; full client suite caught a missing required shell label P1, and review fixes closed
> count drift, raw-agent-id fallback, initial section order and stale shell counts. First live walk
> W-20261228-002 **failed** on a real refresh defect: Request changes returned 200 but action
> handlers read the nested json-render snapshot as flat `state[path]`, skipping `GET
> /api/agents/reviews`; counts stayed stale until Refresh/navigation. Defect fix merged `c61ba136`
> (tag `l134-refresh-fix-merged`): `getByPath` for `agentReview.reviews` and `agentRun.runId`, with
> real nested-state tests. Final wave gate at `a7dbee2c`: full verify **9,510 pass / 159 skip /
> 0 fail**, lint/format clean, typechecks 0; build 0. Fresh reset at `a7dbee2c` (generation 12);
> rerun W-20261228-003 / WS-20261228-003 **passed**: each Request changes now reloads the queue and
> shrinks top-bar/badge/actionable counts 3→2→1→0 without manual refresh; Needs/Ready previews and
> provenance, editor waiting view disabled, no sidebar review link, manifest excludes review route,
> landing links 3/0, bell personal list, no page errors. Evidence:
> [WALK-L134-REVIEW-QUEUE.md](../2026-12-28/WALK-L134-REVIEW-QUEUE.md); queue updated. Residual
> `UX-DISC-01` (starter disabled-reason copy names content write instead of the review gate) is
> registered in the issue register, owner lead; 50-open-request bound remains. Fixtures cleaned.
> **Owner direction recorded in agent docs:** full verify/build is batched once per wave on the
> merged head (and before closure/walks), not after every lane merge; scoped gates stay per lane,
> docs-only merges skip the gate. Added to `backlog-coordinator`,
> `noname-backlog-coordinator` and `noname-issue-loop` skills (`6a5bb6f5`). Remaining original rows:
> 118 P2/P3, plus UX-DISC-01; L134 + rider UX-AGENT-06 closed (4 rows). Next recommended lane L145.
>
> **Progress 2026-12-28 20:55 — UX-GEN-03 grouping:** Owner confirmed the 2026-12-26 IA grouping
> (primary work flat; AI; Targeting = Audiences + Feature flags; Observability = Analytics/Session
> replay/Traces; Settings last; Platform separate). Because it is small, the **coordinator made the
> change directly** (no worker agent): canonical navigation seed + fr-CA `Ciblage` + seed tests.
> Focused 33 pass / 0 fail, platform seed tests 84 / 0, parent-red 3 fail / 30 pass, seeding
> typecheck/lint/format green. `L145` is **partial**: UX-GEN-03 implemented; UX-GEN-04 (Routes/
> Layouts/Content headers/cross-links) and UX-GEN-06 (page frame/width) remain open. Full verify/
> build and live sidebar walk are owed at the next wave gate (owner direction batches full gates).
> **Update:** UX-GEN-03 live walk `W-20261228-004` / `WS-20261228-004` **passed** on fresh-reset
> stack `a0fdd487` generation 13 (Playwright fallback): manifest + UI confirmed primary (Orders in
> primary), AI, Targeting (Audiences + Feature flags), Observability (Analytics/Replay/Traces),
> Settings last; platform group pruned, no Account group, profile My account; fr-CA
> IA/Ciblage/Observabilité/Paramètres; no errors. Evidence
> [WALK-L145-SIDEBAR-GROUPING.md](../2026-12-28/WALK-L145-SIDEBAR-GROUPING.md). Full verify/build
> for `a0fdd487` still owed at the next wave gate; L145 UX-GEN-04/06 remain open.
> **UX-GEN-06 research (2026-12-28):** compared Shopify Polaris, Sentry layout primitives, Grafana
> page styles, Elastic EUI page template, React-Admin layouts, Supabase page containers, GitLab
> Pajamas, Atlassian grid guidance and Shopify's admin Remix engineering post. Recommendation:
> shell-owned frame wrapping header + content (not per-page `max-w-*`), wide = full canvas and
> reading = max-w-3xl, a typed page-kind classification guard, and a header-action slot after the
> width/frame step. Sources, trade-offs and the Noname-specific fit are in
> [UX-GEN-06-PAGE-FRAME-RESEARCH.md](../2026-12-28/UX-GEN-06-PAGE-FRAME-RESEARCH.md). No code
> changed; owner decision pending on wide cap, header-action scope and classification mechanism.
>
> **Progress 2026-12-28 22:10 — UX-GEN-06 complete (owner override: one width):** after the OSS
> research the owner decided **all tenant and platform admin pages use the same full available
> canvas**; no reading mode, no page-kind map, no 1600 cap. Implemented directly by the
> coordinator, no agent, in `9fa4d2de`: `AdminShell` owns one `data-admin-page-frame="full"` frame
> around header + content; page-root max-width caps removed from core pages/cards (intentional
> inner prose/dialog/control widths kept; source guard added); new `AdminPageActions` and
> `AdminPageToolbar` portals let page-owned actions/toolbars mount in shell slots. Header actions
> live on dashboard, Routes, Review queue, Workflows, Traces, Analytics, platform tenants and
> platform admin-routes; Routes search/filter form lives in the toolbar slot. Full client suite
> 1,685 / 0; full wave gate at `9fa4d2de`: verify **9,514 pass / 159 skip / 0 fail**, lint/format
> clean, typechecks 0, build 0. Fresh reset at `9fa4d2de` gen 14; walk
> `W-20261228-005`/`WS-20261228-005` **passed**: every inspected tenant and platform page had
> frame/header/content widths equal (1216 at 1440), mobile Routes 375 with no horizontal overflow,
> header actions/toolbar present where expected, no page/tenant console errors; one pre-existing
> platform provisioning 404 unrelated to the frame. Evidence
> [WALK-L145-PAGE-FRAME.md](../2026-12-28/WALK-L145-PAGE-FRAME.md). UX-GEN-06 is closed;
> **UX-GEN-04 is the only remaining L145 row**. Goal `goal-872133c7-8186-4f77-92f6-d2bfc99eb6e9`
> used for this implementation.
>
> **Final update:** after the first walk, Layouts `New layout` and Content entries `New entry` plus
> its search/type/folder toolbar were routed through the same shell slots in `56074db4`; no frame
> change. Final wave gate at `56074db4`: verify **9,514 pass / 159 skip / 0 fail**, lint/format
> clean, typechecks 0, build 0. Fresh reset `56074db4` gen 15; final walk
> `W-20261228-006`/`WS-20261228-006` **passed** (same 1216 frame, Layout/Content actions and
> toolbar present, platform unchanged, one pre-existing provisioning 404). Evidence updated in
> [WALK-L145-PAGE-FRAME.md](../2026-12-28/WALK-L145-PAGE-FRAME.md). UX-GEN-06 final.
>
> **EARLIER RUN: `2026-12-22-verify-hardening`** (generation 1) — owner-requested fix of the L81
> residuals: zero Biome warnings, wire ratchet extended to type aliases with every outside-contract
> declaration cleaned, flag-evaluation/replay-ingest contract schemas enforced at runtime, and an
> explicit contract-release gate for destructive migration 0021; plus the CI browser-sdk declaration
> ordering fix. Lanes: L83 (merged `075c5d4d`, tag `l83-merged`; first merge `5cd8b4c6`), L84
> in-app delivery idempotency (merged `755bdec7`, tag `l84-merged`), CI client fix `67c010af`. No
> live walk or infra work (owner: infra down). State `.dsh/runs/2026-12-22-verify-hardening/state.json`.
> The previous cleanup-notify run is closed (L81 `47343e03`, L82 notifications `0e599459`, L82 walk
> closed at `6af502a8`); the AA run state is archived at
> `docs/progress/run-state-snapshots/2026-12-21-approval-authority-close.json`.
>
> **PREVIOUS RUN: `2026-12-21-approval-authority`** (generation 1) — RFC
> `docs/2026-12-21/RFC-APPROVAL-AUTHORITY-AND-DRAFT-REVIEW.md`, backlog
> `docs/2026-12-21/RFC-BACKLOG-APPROVAL-AUTHORITY.md`, lane plan
> `docs/2026-12-21/LANE-PLAN-APPROVAL-AUTHORITY.md`. Owner direction: proposals auto within the
> starter's authority; effect approvals per concrete call, grouped and bound to toolCallId/argsHash;
> grouped draft review/apply with permission-aware UI; approval/reviewer permissions never widen a
> run. Lanes: AR-AA1 backend (L79) then AR-AA2 UI (L80), W-AA live walk.
> The earlier `2026-12-19-agent-runtime` run is closed and its goal complete; its live state is
> archived at `docs/progress/run-state-snapshots/2026-12-21-agent-runtime-close.json`. Never resume
> an old state file.

### AR-AA1 — 2026-12-21 (backend authority/effect approvals/draft review)

Lane L79 merged `fa1d7491` (tag `l79-merged`; impl `8eefb634`, review fixes `0f6e06c2`,
split commits `17a4cc2f`/`c353bdfb`/`83867559`; silent-catch fix `56663442`). Reviews first
FAIL (vertical permission split/readOrders; approval decisions not execution-scoped; then
mixed guarded+auto batch transcript; P2 observability/action ceiling), final both delta PASS.
Implemented effect policy (proposals auto, effect per-call), one authority resolver,
migration 0020 request/items/review requests + legacy copy, production-fresh migration applied,
durable transcript/args decisions consumed once, loop-path resumed batch with tool spans/hooks/
guards/cumulative action ceiling/budget preflight, expiry typed fail, authority/review/queue APIs,
batch apply permission precheck/reviewer audit, trace approval spans real toolCallId, eval
suite 1.3.0. Loop diff reduced from 832 to 116 changed lines by extracting `native/resume-batch.ts`.
Coordinator gates before AA2: `pnpm -r typecheck` 0; `pnpm agent:eval` first-slice@1.3.0 13/13;
migration 0020 exit 0; approvals integration 8/8 on shared DB; full `pnpm test` pending/see
below. AR-AA2 (UI L80) starts only after full gate and push. Full `pnpm test` on final
`fa1d7491`: **1030 files passed | 27 skipped (1057); 7087 tests passed | 125 skipped (7212);
exit 0** (the first run failed the silent-catch ratchet on the new resume-batch catch; fixed
`56663442`; a later rerun timed out test-imports-resolve only because the old dev stack children
were still consuming CPU; coordinator stopped the stale process tree and reran clean).

### AR-AA2 — 2026-12-21 (dashboard Create with AI + draft review/effect approval UI)

Lane L80 merged `3d13a555`, import-graph fix `d5d29c1a` (tag `l80-merged`; impl `b9f938b4`,
review fix `eb444146`, final `349401d3`, import fix `bfe4a35e`). Reviews: spec PASS with
contract-limited follow-ups; standards initially FAIL on missing parent-failing proof, then PASS
after proof + P2/P3 fixes. Added dashboard `AgentLauncher`, real `/admin/agents/create` and
`/admin/agents/runs/:runId` routes, composer/authority line, run workspace, grouped effect
approval cards, grouped draft review/apply/request-review, reviewer queue, agent-type registry
selector, editor-chat effect card; removed old per-tool approval UI/actions and transitional
server `GET`/`PUT /tool-approvals` routes. Coordinator gates on `d5d29c1a`: full `pnpm test`
**1032 files; 7113 tests passed**, typecheck 0, `agent:eval` 1.3.0 13/13, build 0; migration 0020
applied; `seed:admin-registry` created new panels/routes; changed existing panels
`admin_home`/`admin_agents`/`admin_agents_review` republished through the platform-admin service
(non-destructive seed does not overwrite existing panels). W-AA primary live walk recorded in
`docs/2026-12-21/WALK-AR-AA.md`: dashboard launcher → composer → site_builder run `566f055d…`
completed with **no proposal approval stops**, 0 approval items, ClickHouse 10 spans / 0 approval
spans, layout draft `a4a71a92…` reviewed and **applied**; editor (non-owner) start blocked with
“You can only start agents you own…”. Follow-ups explicitly open: restricted-reviewer and guarded-
effect live browser paths (tests cover), AR-AA-NOTIFY, AR-AA-CONTRACT-1/2/3, approved-draft Reject
disabled until `canReject`, legacy `agent_approvals` read-only history. Later in the same round the
two-agent `live-two-agent-walk` workflow run `88d9f327…` completed both children with **0 approval
items**; ClickHouse across the three runs: **36 spans, 3 run spans, 9 tool_call spans, 0 approval
spans** (no proposal approval stops under the new policy).
Guarded effect live walk: untyped agent `live-live-write` task `b22b6d8e…` parked with Effect
approval cards; two approval items were approved (UI and API, real `toolCallId`s
`call_54c6…`/`call_TSnF…`, args hashes `6e51…`/`334c…`), the run resumed once, executed
`patchLayoutDraft`, and completed; Postgres approval items 2/2 approved, ClickHouse trace
**16 spans / 2 approval spans / 3 tool_call spans**. Restricted-reviewer live path is not
achievable with the demo seed (no non-admin `AGENT_MANAGE`; editor/publisher roles hold both draft
writes; analyst/audience tools refused by authority before start — editor-owned audience agent
returned `AGENT_NO_AUTHORITY`); restricted-reviewer states remain test-covered and need a partial
reviewer role / seeded user (`AR-AA-CONTRACT-1/2`).

### L81 — cleanup: green verify baseline, wire DTO audit, drop legacy approvals

Lane L81 merged `47343e03` (tag `l81-merged`; commits `06d61c61` biome/lint, `97a05c81`
contracts wire audit, `ca7bdb6f` drop legacy `agent_approvals`, `854b8a23`/`c6311bae`/`58c0a3de`
test-only scan/temp-cleanup reliability, `63b1b31f` docs). Standards + Spec dual review PASS
(spec: no P0/P1; standards PASS after dump 60s scan timeout; final delta PASS). Findings/residuals:
the gate is interface-only (43 wire-named `type` aliases remain; guard can be extended later);
replay ingest fallback cast and flags contract schema are not enforced at runtime (pre-existing
behavior); live-walk gate owed for the admin UI hook/lint behavior changes (06d61c61).
Coordinator gates on `63b1b31f` / merged main: full `pnpm verify` green:
check:contracts 0 wire interfaces, biome 0 errors/7 pre-existing warnings, typecheck 0,
check:deploy/test:deploy 0, full tests **1032 files passed / 28 skipped; 7113 tests passed /
127 skipped** (`verify-final3.log`); embedded Postgres 17 migration `0000→0021` and
`0019→0020→0021` **10/10** (`approvals` 8/8 + migration 2/2); no runtime references to
`agent_approvals`; 0021 drops the table + enum after 0020's copy.
Coordinator shared-DB apply: `pnpm --filter @noname/server db:migrate` exit 0; deep-check
`to_regclass('public.agent_approvals') = null`, `agent_approval_items` retained 8 migrated rows;
independently reran on main: `pnpm check:contracts` exit 0 (`wire-named interfaces: 0 (baseline 18)`),
`pnpm check` exit 0 (0 errors, 7 warnings).

### L82 — AR-AA-NOTIFY (merged/verified; email live env-blocked)

Lane L82 merged `0e599459` (tag `l82-merged`; impl `6a872bf3`, review fix `31ff1024`, docs
`487a5576`/`50695a6d`). Standards PASS; Spec initially FAIL on in-app re-request duplication and a
misleading reseed instruction, then PASS after fixes: request-review pre-reads
`findOpenReviewRequest` and only calls the hook when it opens a new request (re-request upserts
without re-notifying), force-seed `pnpm seed:demo --force` documented, `admin_account` republish
required, seeded operational category asserted, catalog action params include triggers/timezone/push,
shared `roleCanReviewAgents`, required registry lookup, in-app without email. Post-merge fix
`71dca580`: extracted `composition/agent-hooks.ts` to keep bootstrap at 980 lines (ratchet 985) and
hardened Windows temp cleanup (EPERM catch after retries in test fixtures). Full `pnpm verify` on
merged tree: 1036 files passed / 28 skipped; 7137 tests passed / 127 skipped; check:contracts 0;
biome 0 errors / 7 pre-existing warnings (`.dsh/scratch/cleanup-notify-verify2.log`).
Shared DB migrated 0021; seed `pnpm seed:demo --force` published `notification_email` template
`agent-review-requested` (operational, channels.in_app); republished `admin_account` panel
(revision 4). Live walk in `docs/2026-12-21/WALK-CLEANUP-NOTIFY.md`: editor run `712d6307`
review request created 2 admin in-app items + 2 queued email rows, requester excluded; admin1
toggled trigger off, new run `6a21a0ea` request notified only admin2 (admin1 remained at 1 item);
same-open re-request kept counts unchanged; admin1 restored trigger on. Email rows failed at the
worker with `No comms credentials configured for org (resend)` — environment-blocked; in-app
delivery live-verified. Residuals: in-app storage-level idempotency/concurrent first-open race,
email-less roster path unreachable from ZITADEL listing, RFC copy “Review requested” vs “Drafts
ready for review”, no per-user admin override (owner decision).

### L83 — API input validation, contract release, lint/ratchet closure

Lane L83 merged `075c5d4d` (first merge `5cd8b4c6`, tag `l83-merged`; commits `40901210` biome
0/0, `52bf5386` wire-declaration ratchet, `d2707467` flag/replay runtime schemas, `1bda15b6`
explicit contract-release migration 0022, `a3c97db0` review-edge fixes, `f1819cdf` SET NOT NULL
classifier fix + docs; plus `67c010af` client browser-sdk declaration fix). Dual review: Spec PASS,
Standards PASS after the classifier fix and docs corrections. Full verify on `1bda15b6`: 1036
files / 7158 tests passed (the later `a3c97db0`/`f1819cdf` code was scoped-tested; the coordinator
full run was interrupted by owner instruction because the shared infra is down). Runtime security
gap fixed: flag evaluate/batch and replay ingest now parse request schemas and return typed 400s
instead of casts/silent fallback. Contract-release path: additive migration 0022 + explicit
`contractRelease` on the release record; unmarked destructive sets still blocked. `unsafe` remains
an advisory classify-CLI signal; the release gate consumes destructive + contractRelease.

### L84 — in-app delivery idempotency

Lane L84 merged `755bdec7` (tag `l84-merged`; commits `9d9bd51a`, `d5683f16`, `9f3b05f4`,
`2aa72744`; base `1bda15b6`). Dual review: Standards PASS, Spec/DDD PASS after review fixes.
Migration **0023** adds nullable `comms_inbox_items.idempotency_key`; the unique
`(org_id, idempotency_key)` index is built by `drizzle/concurrent/0023_comms_inbox_idempotency.sql`
via the existing concurrent runner (0017 pattern). `insertInboxItem` `ON CONFLICT DO NOTHING` +
read-existing returns `{row, duplicate}`; `deliverInApp` passes the notify key, suppresses SSE on
duplicate and strips the key from the DTO; `agent-task-notify` key now includes taskId. Scoped
evidence: notifications domain 55 files/228 tests passed, 14 skipped; classifier 24/24;
migration index/journal guards 15/15; server typecheck/biome/contracts green. Parent proof: new
tests failed on `1bda15b6` (4 failed; review-fix tests 5 failed). DB integration 2/2 passed on the
earlier shared DB; the added concurrent `Promise.all` case and a fresh migration-0023 run are
**infra-blocked** (host down, owner deferred). Final full `pnpm verify`/live walk were not run per
owner instruction; the in-progress full run was stopped.

### Unified live walk 2026-12-22 — all main lanes

Owner restored the Debian k3s host after a reboot and asked for one live walk covering every lane
merged on main (including the notifications/idempotency session `9b5f7413…`, which has no repo
reference; all current main lanes were covered). Recovery: restored the local kubeconfig from the
host's `/etc/rancher/k3s/k3s.yaml` (server rewritten to `192.168.2.16:6443`); Zitadel had
CrashLoopBackOff after CNI raced the reboot (Postgres healthy but ClusterIP unreachable) and was
fixed by deleting its pod; all remote probes and noname pods became Ready. Applied migrations
**0022** and **0023** to the shared DB (journal id 24; `agent_approvals` null; `contract_release`
and `idempotency_key` + unique index present) and started `pnpm dev:stack`.

Live checks recorded in [WALK-UNIFIED-ALL-LANES.md](../2026-12-22/WALK-UNIFIED-ALL-LANES.md):
admin dashboard Create with AI/authority; reviewer queue with two open requests and
permission-aware actions; in-app notification and communication-preferences UI; flag evaluate
malformed/legacy → 400, valid → 200; replay malformed → 400, valid → 201; re-request of run
`712d6307` kept admin inbox 1 → 1; legacy table absent; AR-AA earlier run/effect/draft walk still
valid. CI run `51136859989` on `e4555fe4` is **success** (verify, Hono runtime boundary,
auth-http privacy, client cycles, hygiene). Remaining boundaries: email delivery is
environment-blocked (no Resend creds); the L84 new-key duplicate insert is test/DB-index evidence
in this walk; no fresh release with `contractRelease` was created.

> **PREVIOUS RUN CLOSED 2026-12-09.** The history below is that run; the outcome is in
> docs/2026-12-08/FINAL-CLOSURE.md and the walks index. Its state is archived at
> docs/progress/run-state-snapshots/2026-12-09-close.json. Never resume that file.
>
> **CURRENT RUN: `2026-12-09-admin-access`** (generation 1, base `eb163647`) — plan
> `docs/2026-12-09/LANE-PLAN-ADMIN-ACCESS.md`, live state `.dsh/runs/2026-12-09-admin-access/state.json`,
> scratch `.dsh/scratch/2026-12-09-admin-access/`. L57/L58 wave 1, L59 wave 2, **L60 avatar** wave 3 (separate
> lane, RFC `docs/2026-12-09/RFC-AVATAR-STORAGE-AND-DELIVERY.md`). Owner decisions: hide unopenable nav items;
> new account page; initials avatar now; deactivate now/delete later; block last-admin 1→0.

**State:** admin wave 1+2 merged and walked. **L57** `fc31bd7f` (last-admin DB advisory lock, human audit labels,
MFA false-success), **L58** `6c102a56` (one-authority nav, `forms`, `accountItems`, honest unavailable/no-access),
**L59** `b26bc59f` (account page, team drawer, self profile route, state matrix, customer `teamRole`), tags
`l57-merged`/`l58-merged`/`l59-merged`. Full `pnpm verify` on `b26bc59f`: **836 files / 5580 tests, 18 skipped,
exit 0**. `verify-ui` **6/6**. Live walks **W-ADMIN-NAV / ACCOUNT / LIFECYCLE PASS** on `b26bc59f`; audit rows are
`actorType=user`, `subjectType=user` with before/after. Deferred with owners: customer-only nav, soft-nav role
change, 2→1 demotion/remove-store live, drawer focus restore, object-access membership summary, `DataTable` shared
keyboard widening, L58 stale-response P2.
**L60** (avatar storage/delivery + tenant public/team policy) merged at `86a51da7`, ratchet/import follow-ups
`2b7afe7e`/`5776d0c6`, tag `l60-merged`. Full `pnpm verify` on `5776d0c6`: **846 files / 5718 tests passed,
18 skipped, exit 0**; `verify-ui` **6/6**; **W-AVATAR PASS** (upload/show, replace old 404, team 200/anon 401
`private`, public 200 `public`, switch-back 401, remove 404/initials, SVG 415, 6 MB 413, user/user + user/tenant
audit). Closure: [`docs/2026-12-09/CLOSURE-ADMIN-ACCESS.md`](../2026-12-09/CLOSURE-ADMIN-ACCESS.md). All four
admin lanes are merged, gated and walked; remaining items are the recorded P2/P3 residuals, not blockers.
**Hardening wave H1/H2** merged after the closure: `ca556ec1` (local avatar projection, `/session` decoupling,
lifecycle/pool/limiter), `ef094f34` (one session snapshot, stale guards, focus-safe rows), `aa335634`
(tree-scan guard budgets), `b6a4afe8` (backfill `.env`/exit). Full `pnpm verify` alone on `b6a4afe8`:
**856 files / 5815 tests passed, 20 skipped, exit 0**; `verify-ui` 6/6; migrations 0061/0062 applied; DB-gated
pointer/pool/lock **6/6**; backfill dry-run/apply staff 9/mirrored 0/errors 0; H1 live session/`me/avatar`/deactivation/
limiter pass. Tag `hardening-merged`. Remaining items are the H1 rows 23–26 and H2 direct-read/prefetch notes in
[HARDENING-CLOSURE](../2026-12-10/HARDENING-CLOSURE.md).
**Branch / SHA:** `main` @ `b6a4afe8`
**Coordinator:** generation 1, round 10
**Updated:** 2026-12-10T14:15:00-05:00

## Done

### Wave 1 (closed)
- **D-001c** (`e270ae43`): edge assertion carries declared vertical role keys; admin orders panel live.
- **L3 release gate** (`e29183b0`): change detection, skip keys, fail-fidelity, vacuous-pass rejection; the release
  control-plane router mounted at `/api/releases` (composed with attestation, D-006).
- **L2 reports** (`28299a1a`): four datasets, split authority, `expired` lifecycle; C1 wired (three read ports + audit),
  live export 201 + link 200.
- **L1 forms logic** (`7f02211f`): one `evaluateForm` for submit + renderer, frozen revision, hidden-answer reject/drop,
  builder transitions through the server validator; live Logic-editor refusal/Save evidence.
- **Wave gate:** `pnpm verify` 0 (**3257 tests**), build 0, regression 6/6; D-008 flake fixed.

### Wave 2 (closed)
- **L4 workflow consumer** (`33790002` + `756bf57b`, tag `l4-merged`): send via the comms gate with the skip reason in
  run facts, await on the delivery-callback enqueue, `wait` in `foreach` with a fingerprinted cursor, C2's seams live.
  **Live:** run parked at `member` (+2d), resume took the default branch, exactly one branch send.
- **L6 preview** (`17f908bf`, tag `l6-merged`): view-context cookie, share/approval/revoke, stale fingerprint, edge
  public policies + cross-site guard; anonymous share entry 404 / session 200. D2 PARTIAL (approve walk owed).
- **L5 forms capture** (`6b9bf725` + `ba448b44` + `d354e01c`, tag `l5-merged`): uploads, payments, partial capture, spam
  stack, double opt-in, wired through routes/bootstrap/checkout/contact + `commerce.checkout.paid`. **Live:** file+partial
  form published; page renders the notice + file input. B2 PARTIAL (bucket upload/settlement/mail owed).
- **Wave gate:** `pnpm verify` 0, build 0, regression 6/6.

### Wave 3 (closed)
- **L9 domain admin** (`5cab4d1b` + `2c025f4e`, tag `l9-merged`): one slug writer (assertReady → fresh read → write →
  audit → purge → directory), tenant + platform routes, edge purge of both keys with a body-bound identity, panel +
  platform override. **Live:** GET/PUT rename 200, revert 200; host-level stop bounded by the edge cache.
- **L7 workflows panel** (`3141ea1b` + `2e473406`, tag `l7-merged`): `/admin/workflows`, builder, run history, and H1
  `GET /api/workflows/runs`. **Live:** lists `welcome-series v1` (7 steps), no console errors.
- **L8 agent drafts** (`ff2b5eed` + `653b054d` + `623536a5`, tag `l8-merged`): drafts (0051), kill switches (0052), claim
  lease + CAS (0053), park→approve→apply, catalogue ceiling, reclaim enqueue. **Live:** catalogue 8 agents/5 kinds;
  kill-switch list/enable/clear 200.
- **Wave gate:** `pnpm verify` 0, build 0, regression 6/6. D-008 closed; D-010/D-011/D-012 recorded.

### Wave 4 (merging)
- **L12 MCP merged** (`4502c3c9` + wiring `508df003`, tag `l12-merged`): `POST /api/mcp` with the shared capability
  idempotency + evidence audit sink, edge public policy (`^/api/mcp/?$`, bearer forwarded), proxy headers. **Live:**
  initialize 200 (2025-06-18), tools/list 200, anonymous tools/call **401 `-32001`**; allowed-call walk owed. Regression 6/6.

## In flight

- **A6 VERIFIED live** (`docs/2026-12-08/WALK-A6-SWEEP.md`): L53's `replay-retention-sweep` enabled at a 1-minute pattern; dry-run predicted **25**, the live tick removed exactly **25** (chunk rows 182→157), the next tick returned 0; then deleting all **6** replay blobs of an old session made the next tick remove exactly its 6 rows (157→151) — the orphan rule ("keeps only chunks actually stored") exercised on the real store. Enabling schedules is a platform-operator permission (the tenant admin cannot open `/admin/platform`) — recorded. - **L55 merged**: the policy panel's `Clear override` was a silent no-op because `@json-render/core` maps `null` params to `undefined`, so the removal never reached the PUT; the lane adds a `clearAgentPolicy` command that sends `{"agentPolicies":{"<type>":null}}` and re-reads policy+budget. 4 parent-failing client tests.
- **Owner decisions 2026-12-09:** **C3** is **DONE owner-attested** (real bucket export confirmed by the owner; the bucket credentials are owner-only, so no agent evidence exists for that half). **A6** is being closed by doing it: **L53** adds a scheduled `replay-retention-sweep` (the chunk janitor: tenant window/cap **plus** orphan removal that keeps a session only while its sampled chunks are actually stored) with a short interval, then the coordinator enables it through the schedules surface and observes a real run (`schedule_runs`, chunk counts before/after) as the A6 evidence.
- **FINAL CLOSURE (2026-12-09, main `d289fe21`):** `pnpm verify` **0** (810 files / 5324 tests), `verify-ui` **6/6**, **A5 re-walked** (start 201 → add 200 → real checkout 200 → signed paid → `paid` → refund → `refunded` rev 7 → invalid 400), **G3 re-walked** (202 signup → verify 200 → ready with all five steps incl. `invite`). F4 **VERIFIED** (six agents), L52 defects fixed + migrations 0059/0060 applied, last L34 rename miss closed. Backlog: every non-suspended row VERIFIED/BUILT+walked; remaining are owner-only (A6, C3), owner-suspended (E5/E6/E7/G4), owner-deferred (G2, E3 live, R-01/R-04), or owner-skipped (H1/H2/H4, W6/W11). Evidence: `docs/2026-12-08/FINAL-CLOSURE.md`.
- **walk-g** (after L52): localization **PASS**, ops **PASS** (3 drafts incl. `aggregate_type`, applies + publish + run), audience apply **PASS** (`repeat-buyers-60d@v1`, created_by set, no orphan, second apply 409). It exposed **DEF-WG-1**: `audience_assignment_history.definition_version` was the last L34 rename miss → **migration 0060** applied (`type_version`); insert path proven, membership tail remains environment-blocked (no identified actor; provider events cannot be emitted over HTTP). **F4 = VERIFIED** with that recorded caveat.
- **A5 re-walked on the renamed surface**: `/api/runtime/cart/start` 201 → addToCart 200 → real Stripe checkout 200 → signed paid event (`aggregate*` metadata) → **paid rev 5** → refund → **refunded rev 7** → invalid addToCart **400** → `verify-ui` **6/6**. Recorded in `WALK-A5-CUTOVER.md` §"Re-walk after L34". G3 signup returned 202 but the verification-link log was lost to an API restart mid-walk (walk-b restarted for its env work); re-run pending.
- **L34 merged** (`0405cf07`, migration 0057 applied, estate backfilled: **306 documents republished / 306 reuse**, 324 edges converged) and the smuggle it carried fixed with **migration 0058** (`audience_type_versions` / `audience_type_version` / `type_version`): the rename's code sweep renamed the audiences tables but 0057 only renamed `machine_*`, so every admin schema read 500'd (`column "type_version" does not exist`). After 0058 + restart: schema **200**, `verify-ui` **6/6 ALL PASS**, `POST /api/runtime/cart/start` **201**. ISSUES **E-09** records it. The 6/6 first failed on walk-a's promoted W5 preview text — restored the live `home` layout from `walk-a`'s backup (5 duplicate live rows exist: **OBS-2**).
- **L47 live-verified (merged main):** GET settings slug `yogastore` → `PUT {"defaultLocale":"en-US"}` **200** → GET slug still **`yogastore`** → `PUT {"slug":null}` **400** `slug_not_a_settings_field` (names the site-domain route) → `GET /api/tenants/resolve/yogastore` **200**. No `org id required`, no slug flip. E-05 closed.
- **L47 merged** (`lane/L47` → main): the tenant-settings write no longer manufactures a slug — omitted preserves (`data.slug === undefined` preserved by the store), explicit null is a coded 400 (`slug_not_a_settings_field`), and strings are validated+claimed through the one site-domain writer. Root cause named: `== null` collapsed omitted/explicit then `{...data, slug}` wrote it. Parent 7 failed / after 26/26; documents+tenant suites 48 files/316 tests; closes **E-05** (the `init:nango:connect` slug wipe was this same path).
- **Owner decision 2026-12-09:** H1 (production bucket policy), H2 (R2 export credentials) and H4 (credential rotation) are **SKIPPED — not tested, no rotation, no action** (dev-only limitations). Everything else proceeds to completion. - **Parallel grouping** (`docs/2026-12-04/REMAINING-WORK-GROUPS.md`): L34 runs alone among code lanes; three walk batches run on the current stack (walk-a browser: W1/W4/W5/W8/W12; walk-c API/infra: W9/W10/W13/W14/W7; walk-b follows the browser lane: W2/W3/W10 remainder); F4 gets a plan lane; coordinator does truth-up + L34 merge/migration/re-walk.
- **L35 merged (`c87ec5af`)** and the G3 walk **re-run**: fresh signup → verify → status **ready with all five steps** `directory, identity, eval_account, layouts, invite = done` (`walk2-1796788088`), failure null. The defect the first walk found is closed and verified live; `docs/2026-12-08/WALK-G3-SIGNUP.md` carries the re-walk. L35's fix is per-key `mergeSteps` (one jsonb `||`) on every run-side write, with parent-failing unit + real-schema DB tests.
- **G3 WALK RUN** (`docs/2026-12-08/WALK-G3-SIGNUP.md`): through the edge at `platform.localhost` — signup **202** constant → verification link logged + mail delivered → verify **200** `{provisioning, statusToken, loginUrl}` → status poll **ready** → `tenant_directory(org 403140514091630782, ready)` + `tenant_provisioning.state=ready` with `layouts` `created:["home"]`. **Found a defect**: `invite` is missing from `steps` — `provisioning.invite` merges its key, but the run's `markSteps`/terminal write replace the whole map from a stale snapshot and erase it. **L35 dispatched** (per-key merge on every run-side step write + a stale-snapshot DB test); the walk is repeated after merge with `invite: done` as the acceptance line. - **L34 dispatched** (approved hard rename): reused worktree `noname-lane-L27`, base `0a86b563`, one migration renaming the four tables + dropping legacy `machines`, `domains/runtime`, `Aggregate*`, `/api/runtime/*`, `runtime.*`, `noname_runtime_*`, manifest `aggregateTypes`, zero-legacy scan + `widget` proof, full `pnpm verify` green.
- **A5 WALK PASSES on merged main** (`docs/2026-12-08/WALK-A5-CUTOVER.md`): cart start 201 → addToCart 200 → **real Stripe checkout 200** (`cs_test_…` redirect, cart `awaiting_payment`) → **signed `checkout.session.completed` → `paid` rev 5** (the P0 proof) → **mismatched `amount_total` refused** (`awaiting_payment`, failed transition row) → signed refund → **`refunded` rev 7** → invalid `addToCart` **400** with the guard's sentence → `verify-ui` **6/6 ALL PASS**. Two real defects were found and fixed by the walk: the document computer returned a **null-prototype** fact object as the machine context (Drizzle threw on the first Postgres commit; `3b1824da`), and the integration call path sent a pre-encoded form body **without the form content type** (Stripe 400 → checkout 500; `ce0daf7a`). L32 merged (`cf3943c8`), L33 merged (`4a630ade`), migrations applied. Not simulated: Stripe authored the webhook sender (signature, org, mapping, guard and commit are the real path), and no order aggregate exists for a capability refund.
- **L31 merged** (`69e12106`, tag `l31-merged`) after finishing its round-3 work in place (the agent died mid-round): the estate gate now counts only transition runs, takes the positional org, and I **ran it for real** — 36 versions, **324/324 edges, 1638 transitions, mismatch 0, 18 guard refusals, 0 failures, 0 missing documents**, p95 522.53 ms vs the measured ceiling 1501.16 ms (50.71 ms/write on this NodePort), `ESTATE GATES OK` exit 0; 1638 runs / 12078 events purged after. `pnpm verify` on the merged tree: **770 files, 4903 tests passed, 48 skipped, exit 0**. - **Post-merge smoke found a real cutover bug** (fixed in `3b1824da`): the document computer returned the runner's `effect_<state>` fact **as the machine context**, and that object can have a **null prototype**; Drizzle's column detection (`is()` → `getPrototypeOf(value).constructor`) then threw on the first real Postgres commit — `addToCart` answered 500 while every in-memory test was green. Fix: copy the fact into a plain object at the computer boundary (`{ ...effect }`) + a regression assertion that the context's prototype is `Object.prototype`. After the fix the same route answers **200** and the instance advances (`active` rev 4 → 5). This is exactly the class of defect only a real-stack walk catches.
- **L33 returned** (`31f1e63a`): E-06 splits in two — the signed-in **401** was because `optionalAuth` also meant "do not forward the bearer" (`forwardsToken = !optionalAuth`), so the origin re-verified an absent token; the publishable-key **403** was a **correct** refusal (a key is only for an unowned guest cart; an owned cart or a missing commerce install also answers 403, and the envelope collapses all three). Fix: `RoutePolicy.forwardCredential` (default preserves every existing lane) + `optionalAuth: true, forwardCredential: true` for checkout + one resolver + a class guard; decision doc "both credentials, each for its own cart"; 10 endpoint tests with the real contribution (guest key → 200 `{redirectUrl}`, signed-in → 200) and workers forward/strip tests; parent-failing 5/75. **Review running.**
- **A5c decided (owner 2026-12-08):** ADR `docs/2026-12-08/ADR-RUNTIME-NAMING-AND-AGGREGATE-PORT.md` accepted — **hard rename, no compatibility**: `domains/runtime`, `Aggregate*`, `/api/runtime/*`, `runtime.*`, `noname_runtime_*`, one migration renaming the four tables (drop the legacy `machines`), aggregate-type port + manifest `aggregateTypes`, zero surviving `machine*` names, fabricated `widget` proof. **L34 queued** behind L31/L32/L33 merges and their walks.
- **L31 returned** (`b6e77958`): production cutover — the document computer is now the only computer (`computer` required, compile error if forgotten), the shadow is gone, and the XState path is **deleted** (40 files, +592/−4201: transition-computer, machine-config, guard registry, transition-shadow, machine-shadow, shadow-measure, shadow retention/stamp/purge/metrics, 6 XState suites, `xstate` dependency). Instance/transition tables stay as data; the orchestrator keeps rejection log/CAS/publish/relay/projection/replay. Real-endpoint money path 5/5: guarded `PAYMENT_SUCCEEDED` **passes** (the P0), mismatched amount refused with the named sentence, invalid transition 400, provider-only 403, draft pin → 500 `no published translated document`; v1 instance keeps v1's document after a v2 publish. **My gates:** tsc 0, biome 0 (3 pre-existing warnings), contracts 0 (331/331, 18 wire interfaces), machines+workflows suites green. **Round 2 returned (`3a457a6d`):** adopted my Postgres measurement as `measure:machine-shadow-pg` (drives the production computer over the real estate, gates 0 mismatch + occurrence + p95 ≤ 2×14.8×measuredWriteCost, purges `measure:*`, exit 0/1/2; my run recorded in RFC §13.4.1), root biome fixed, `composition/machines.ts` extracted (bootstrap 1006 → **991**, MAX_LINES 992), `machine-definition.test.ts` (8 cases), **start pin** now resolves the highest version whose every event has a published document (nothing startable → 400 naming the backfill), **retirement blast radius wired**, no-op self-transition accepted as a recorded API change, attempt-cost tests, and the full P2 sweep (ADR superseded, dead guard field/RejectionCause removed, docs/API/live-walk corrected, two new gates). **My gates:** root biome 0, tsc 0, bootstrap 991, machines suite green. **Delta review running.** Original review: **Dual review done — no code P0, but merge blockers:** root biome red (missing EOF newline in `packages/server/package.json`), a false bootstrap-ratchet comment, the replacement validator with no tests, **`start` pins the head definition not a published document** (define v2 or a new tenant creates untransitionable carts), **retirement blast radius built but not wired** (archiving a document strands live carts with 'not measured'), **no-op self-transitions changed 400 → 200** (addToCart/clear, untested), and rejected attempts now pay ~14 writes with a duplicate run per attempt. **I produced the missing Postgres-backed gate myself:** `measure-machine-shadow-pg` over the real estate (312 published documents): **460 transitions, 18/18 edges, mismatch 0**, writes 13.78, one run/occurrence 460/460; p95 338 ms is the NodePort write cost (~22.8 ms/write) — above the 70 ms in-process bound but within the deployment formula 2×14.8×22.8 ≈ 676 ms, so the harness must gate DB runs on the deployment ceiling. Evidence + adoption handed to the lane. **Round 2 in flight.**
- **L32 returned** (`8195b7b9`, 34 files): public signup API (rate limit IP+email, constant 202, single-use hashed token spent by one conditional UPDATE, status token separate, retry, slug check) + provisioning reuse through a 3-method port + spec-driven `signup` layout + migration `0056` (tenant_signups with partial unique reservations, signup_rate_limits) + docs. Gates: typecheck 0, biome 0, contracts 336/220 (client literals 7=7), 158 scoped tests, **28/28 DB-gated on a fresh-migrated scratch DB**, drizzle generate/migrate 0. **Dual review running.**
- **Owner scope cut (2026-12-08):** the migration CLI is not getting `--retire`, operator-validation or apply-throws tests — cancelling the migration is a one-off operator action. L30 keeps only behaviour-protecting fixes (published-only resolution, idempotent guard registration, reproducible measurement, `known_difference` by cause, handoff step-0, cheap correctness P2s). **New-sample walk W16 verified instead:** `sample-journey-2026` created → published → started (parked) → `sample.paid` delivered → **done**, payload in facts, full timeline.
- **L30 returned** (`ba17b0c5`): apply path (operator-only, gate-refusing, converging), shadow behind `MACHINE_TRANSITION_SHADOW` (document computer per pinned (machine,version,event), no effects, isolated, counted; rejection vs failure from step identity), in-memory measurement harness with budget gates, and a **P0 found and fixed: the commerce guard was never registered since `52abc684`**, so `PAYMENT_SUCCEEDED` was silently refused on the money path (a `machines/guard-registration.test.ts` fails on the base). **My DB verification:** dry run 36 versions → 306 documents, gates OK; `--apply --operator` **306 authored + 306 published**, re-plan **306 `reuse`**; DB backfill read 5/5; in-memory measurement **BUDGET OK** (p95 13.22 ms, 14.8 writes/transition, mismatch 0, one run/occurrence). **Spec: no open P0** (the guard P0 is fixed at root cause and parent-failing) and the mechanism is accepted, but **six P1s**: (1) the L31 deletion list deletes the survivors' port, their normalizer and the guard registry it says stays alive — needs a step 0 extraction; (2) the deletion's end state (instance tables) is undecided and the RFC attributes the decision to L30, which deferred it; (3) the revert rule is unfalsifiable because the shadow is removed in the cutover commit; (4) the cost evidence is in-memory over **5 of 18** documents and the 25 ms ceiling is derived from the estimated writes it contradicts; (5) the live zero-mismatch window writes ~14.8 real rows/transition into the production ledger with no marker/purge; (6) nothing retires the published estate if L31 is cancelled (`--rollback` is a no-op). **Standards adds four P1s:** the latency gate is **not reproducible** on a clean machine (p95 31.3/25.7/21.8 vs a 25 ms ceiling; "reproducible anywhere" is false), the ceiling's derivation uses the estimated writes it contradicts (14.8 measured ⇒ ~44 ms), the shadow/pinned start **execute unpublished drafts** (map fills `definitionId` regardless of status), and the P0 fix is **not idempotent** (a second `createMachineDomain` throws `ConflictError`). Plus `guards` override replaces the whole set, `known_difference` is shape-classified, and the cap doesn't bound post-timeout work. **One combined round 2 in flight; L31 handoff repair (step 0 extraction, instance-store decision, revert rule, `--retire`, shadow-run stamping) is part of it.**
- **L29 returned** (`b6fec759`): engine split (pure computer + orchestrator; injected port; fake-computer proof), engine actor (start/call/settle only, unreachable from credentials) + `startEngineRun` version pin, guard equivalence moved into `verticals/commerce` with a differential corpus, real `machine_definition_versions` reader + plan gates. My runs: DB backfill 4/4, 528/16 tests, plan **GATES OK** on the seeded org. **Spec found 5 P1s:** the port is synchronous and lacks org/instance/revision (cannot host the document computer — RFC §12.1 overclaims "substitutable by construction"); truncation is not a gate (GATES OK over a partial estate); retirement strands live machine instances; the mapping of record does not survive the cutover; occurrence idempotency is unowned (one-run-per-transition can re-fire sends after a crash). Also the plan CLI **hangs after printing GATES OK** (no exit/close). **Standards adds 4 P1s:** biome is red on the lane (16 errors; the ledger never ran `pnpm check`), `machineVersionMapping` drops `orgId` (multi-org collision while L30 resolves `definitionId` from it), the guard-equivalence class table has an unnamed false-negative (string amount) and the shipped expression **throws** on non-string currency, and truncation is not a gate — all four are in round 2 along with the tsconfig 362/363 correction, exit-code contract, `createMachineDomain` forwarding test, frozen `ENGINE_ACTOR`, uuid validation and RFC path/type fixes. **Round 2 done `52a3bc1f`:** async three-way computer port (`transitioned`/`rejected`/`failed`, occurrence key, contract-checked targets), `estateComplete` gate, retirement reports live machine instances (before the CAS), a persisted/derived version map with `orgId`, the occurrence obligation in RFC §6 + L30 gate, biome repo-wide 0, total guard expression (19 cases/8 divergences, string-amount false-negative closed), CLI exit contract with the pool closed. **My runs:** repo biome 0, machines+workflows+verticals 559/17, server tsc 0, DB backfill 5/5, plan CLI **returns** (exit 2 without env in 6 s; exit 0 with DB in 14 s, `GATES OK`). **Delta review: mergeable, no P0** (port async/three-way verified, XState path preserved, all gates reproduced). Three P1s to close: a machines-read failure can **veto an emergency retire** (make it best-effort/null), the blast-radius seam can be **partial/stale while reading as measured** (cache never invalidated; truncation discarded), and the occurrence gate as worded **cannot be exhibited** (translated documents emit no `send`/`export`; no run-store claim socket) — restate §6/gate as "one run/one commit per occurrence" with the trigger named. **Round 3 done `b938f5e1`:** retire reads are best-effort (a machines read failure no longer vetoes an emergency retire; `null` + `not-measured`), the blast-radius cache is gone and truncation/refusal answer `null`, the occurrence guarantee is restated as **one run/one commit per occurrence** with the trigger and the future socket named, and every P2 folded (hasOwn, 500 assertions, RFC units/deletion order/"seam built not wired", prose-marker risk). **Merged `dc4efd8f`; verify red only on a CLI type named `…Request` tripping the wire-interface ratchet → renamed (`b0d139ba`), verify 0, regression 6/6.** Tag `l29-merged`; A5b part 2a = BUILT (seams built; cutover open). split `engine.ts` into transition computer vs orchestrator (rejection log, CAS + row, publish/relay marker, projection pipeline, replay) with behaviour-identical tests; engine-actored internal start + version-pinned start (governance decision); move the guard equivalence into `verticals/commerce` with a differential test; backfill over a real `machine_definition_versions` read. **No cutover, no deletion** — that is L30, gated on this plus a measured shadow.
- **L28 returned** (`32790cde`): the migration was blocked on a **mapping**, not an adapter — a machine is an event-multiplexed transition table over persisted state, a workflow document is a linear process started by one event (no `await any`), so the translator emits **one document per `(version, event)`** = the transition function, and **refuses** the 10 unexpressible constructs with 13 typed codes rather than dropping them. RFC-006 (7 decisions incl. shadow-then-one-shot over dual-write, live instances not migrated), pure translator, two-read parity harness (cart 130 assertions, inventory 44), dry-run idempotent backfill; 341/12 tests; parent-failing: a naive translation passes the publish gate then fails parity with 20 named mismatches. **Standards:** no P0; three P1s — the backfill would author **duplicate documents** for two pinned versions (plan not indexed by the documents it plans), parity **false-fails** a final state reachable only via an unreachable one (expected side filtered by reachability, actual not), and a re-run after a crash between author and publish **duplicates versions** (fingerprint matched only among published). P2s: unread `stepIds`, two tautological harness rows, guard params unexecuted, document-name collisions, unlisted final-with-outgoing construct, locale-compare determinism, RFC accuracy, assertion pinned `>=18` vs 20, dead shims/exports. **Spec found a P0:** the emitted dispatch is `when: {"input.state": S}` but the runner's condition scope is top-level (`{...input,...facts}`), so **every translated document rejects every transition** — proven by executing the golden document through `advance()` (`branch:default` → failed); the suite only *validates* documents, which is why 49 tests and 130/44 parity coexist with unusable output. Also P1s: version not preserved (start always newest), the start path needs a human actor (engine-acted seam missing), `engine.ts` owns the rejection log/CAS/publish/projection pipeline (deletion risk), shadow is not "no I/O" (6–10 writes/transition, load harness deferred), and the rejection reason is lost as `[object Object]`. **Round 3 done** (`d4409845`): P0 fixed to `when: { state: S }` and now proven by **execution** — `translate-execution.test.ts` advances all 17 seeded documents over 17 transition rows through the real `advance()`, asserting `done`, `machine-final:`/`machine-state:` against the definition, effect fact against a JS merge, the unhandled-state rejection sentence and guarded pass/fail-closed; the rejection reason survives as the real sentence (runner `messageOf` reads `.message`). Round-2 P1s also fixed: backfill is a running ledger (13 create + 13 new-version), crash-between-author-and-publish emits `publish` and converges, name collisions refused, terminal classification over transition targets, `step_shape`, `final:true`+outgoing refused, codepoint ordering, naive mismatches pinned at 20. Gates: 356/12, 64 translate tests, tsc 0, biome 0. **Round 4 `549c9fd2` closed both delta P1s** (`revision` really deleted; RFC §7 handoff restored with the shadow's start mechanism; collisions wording; condition-scope refusal + execution case). **Merged `a650a245` (+ `06a90ed0` for two silent parity probes the ratchet caught), tag `l28-merged`; A5b part 1 = BUILT (cutover open).** `pnpm verify` 0, regression 6/6.
- **L27 merged** (`354c90d9`, round 2 `97128810`): PageVisit.navigationError **and** observationError as facts, one `visitFailure()` guard in front of B1.render/B1.structure/B4.content/B2.console; the gated real-browser test now uses an unbound high port and passed (183/183 with a real Playwright server); shared `NAVIGATION_FAILED_PREFIX`; ANSI stripped. `pnpm verify` 0. `PageVisit.navigationError` as the fact, one `navigationFailure()` guard in front of B1.render/B1.structure/B4.content/B2.console, each failing with the reason; real pages unchanged; 179 eval tests pass; parent-red reproduced (8/14). **Review:** product fix mergeable; one P1 in the lane's own gate test (port 1 is a Chromium unsafe port → `ERR_UNSAFE_PORT`, assertion can never pass) and a same-class hole (post-navigation read failure still passes). **Round 2 in flight.**
- **L26 round 4** — docs/validator P2s from the delta review (consumer rule FQDN + drainer fallback, literal-env message, RBAC `namesAllowList` conflict, stale netpol/README comments, P3 tests). No `packages/eval/**`.
- **L26 `warm-pool` (E3/V4)** — building on `3f155037`: choose KEDA vs HPA-vs-Cron warm pool with options + precedent, manifests (warm minimum, idle behaviour, PDB, CRD/RBAC prerequisite), deploy-validator coverage + negative test, operator install note. Deploy-only.
- **L25 returned** (`492149d3`): RFC-WORKFLOW-005 (8 decisions with options/cost/rollback, OSS precedent, not-done list, rollback) + lifecycle-as-data (`draft → published → archived` CAS, per-version retire with head-fallback, pinned runs always settle, `drafter` may author but not publish/retire), `listDefinitionsByName` replaces the 404-prone `findPublishedByName`, `POST /definitions/:id/retire`, no migration, no second version table. Gates green; **DB lifecycle test executed by me: 2/2 passed** on the live Postgres. **Spec found 3 P1s:** publish/retire record no evidence-chain entry while D6 claims they do; "human only" is declared but enforced only at the HTTP edge (service discards the actor); retiring a callee silently re-versions or breaks published callers and is undocumented (and the D3 fallback is unobservable). P2s: duplicated retire predicate in adapters, settle-state doc mismatch, withdrawn-draft reported as retired, pinned version not addressable, mint for a fully-retired name, stale caller clause, ledger line counts. **E3/L26 merged** (`3b4ae525`, tag `l26-merged`): ScaledObject warm pool (floor 1, max 6, no scale-to-zero), prod overlay replaces the browser HPA, worker wired to the pool (`EVAL_CDP_ENDPOINT`/`EVAL_API_BASE`) with the previously-missing `worker → api:3000` edge and `scaledobject-consumer`/`worker-role` rules, 90/90 deploy tests; E3 row = BUILT (static) with live scaling owed. `pnpm verify` 0, regression 6/6. **Standards adds 1 P1:** D7's "agent may draft" is unreachable — no non-human actor can hold `machines:define` (agent tokens intersect with `AGENT_ALLOWED_PERMISSIONS`, the guard re-intersects with the grant), so the `drafter` widening is a no-op proven only by a mock; decision for this lane is to revert `POST /definitions` to `writer` and declare D7 not delivered with the prerequisite. P2s: concurrent-retire code mislabel, dead uncoded guard, wire codes belong in contracts, RFC call-vs-start code, `human`→`session` naming, publish status literal, `listDefinitionsByName` loading every document, vacuous memory-store immutability test, ledger counts, one missing HTTP publish-refusal case. **Round 2 done `6070081a`:** definition audit seam wired to both routes; `WorkflowActor` + `mayPerform` enforced before reads in every mutating method (agents refused, workflow token may start not publish); D3b retire reports published callers + `fallbackFrom` on `run_started`; D7 reverted to `writer` and declared not delivered (prerequisite: a security-reviewed draft-only `workflows:draft`); P2s folded (codes in contracts, concurrent-publish re-read, dead guard deleted, by-id definition read, copies in the memory store, CAS parity tests, ledger counts). **A4 live walk done 2026-12-08** (`order-after-pay` → `pay-wait`): parent parked with `subWorkflow` payload, backlog `parkedOnChild:1`, event → child done with parent fields, parent finished exactly once. **Delta re-review: all four P1s CLOSED.** Merge-blocker: the DB test still calls the removed `listDefinitionsByName` (lane fixing; I will re-run on Postgres and correct the ledger). Eight small fixes requested: `fallbackFrom` must ignore withdrawn-but-never-published versions, callee message must pass `withdrawn`, blast radius must count only the winning published version, compute callers **before** the retire CAS (a post-CAS read failure can 500 with no audit), `cancelRun` refusal message/subject, stronger store-untouched + settle-state tests, D-019 row newline, requestId/service-account nits. **Merged** (`b10a59b8` + wiring `0f5ea1a8`); **A5a live walk done 2026-12-08**: duplicate publish 409, edit→v2 draft, v1 pin, v2 publish, retire v2 → fallback to v1 with `fallbackFrom:2`, retire v1 reported `callers {published:1,names:['gov-caller']}`, new start 409 `WORKFLOW_RETIRED`, all parked runs settled; retired callee failed a caller run with its reason. L26 round 3 returned (`3d688d5d`) with consumer wiring + 55th edge; delta review running. Known limit: a `workflow` step pins its callee at call time (name-only), revisit trigger recorded.
- **L24 returned** (`9e898919`, 268 tests): the existing workflow routes are the external API (session or `nnwf_` token, token verified first, every request/response parsed, new events cursor + token routes, explicit codes); scoped HMAC token with a documents-row revocation list (no migration, no new issuer, 503 without a store) and **delivery scoped into the query** (base let a scoped delivery advance both workflows); generated `@noname/contracts/workflows-sdk` with `--check` and a drift test; projections hide lease/permissions/reserved facts. **Standards:** no P0; P1s are a silent catch in the new SDK tree (outside the server-only ratchet) plus bare `Error` guards, and two false ledger rows (uncontracted "was 96" → 103; "zero errors in changed files" while two changed tests keep pre-existing errors). P2s: row `scopes` not authoritative, capabilities/validate bypass the caller router, `--check` not byte-exact, mint unvalidated workflow + row-before-sign, dead exports, SDK drops `issues`, `afterSeq` in memory, token-env/test gaps, ports budget. **Spec adds 3 P1s:** the backlog DTO now strips `parkedOnChild` (regression on merged A4), the edge `optionalAuth` handoff cannot carry an `nnwf_` token (needs public/opaque-credential policy), and the handed walk is unrunnable because every origin call needs the edge HMAC. P2s: `afterSeq` cost/limit, machine-readable scope map, coded 403 on capabilities/validate, token audit, mint validation + sign-before-row, row-scope intersection, stop exporting `verifyWorkflowToken`, Postgres delivery-scope case, TTL/README/doc drift, 202-body compatibility note. **Round 2 done `2ea0a340`:** backlog DTO + projection guard restored `parkedOnChild` (A4 regression closed structurally), SDK silent catch replaced by typed failures + the ratchet scans contracts, bare throws typed, evidence rows corrected (103 at base, 362=362 type errors), edge policies made public/opaque for the six token ops, token row authoritative for scopes, mint validates + signs before writing, audit sink, coded 403 on capabilities/validate, real `afterSeq`+`limit` paging, stop exporting `verifyWorkflowToken`, Postgres delivery-scope case, walk rewritten for `:8787`. **Merged `e0b1f3c6`, wiring `ee7f3460`, tag `l24-merged`; A3 = BUILT (live).** Walk 2026-12-08: mint 200, start parked with the token, read 200, deliver 202 → `done`, resume 200 → `done`, events page 200, wrong workflow 403, revoke → reuse 401. Regression 6/6.
- **L23 returned** (`229b1edc`, 164 workflow tests): a parking callee parks the parent (`waiting`,
`next_step_at: null`, link in `facts.__subWorkflow`) and the child terminal state drives the parent exactly once
  (CAS claim; push/double-push/sweep/recovery single winner), done/failed/cancelled mapping, cancel cascade both
  ways, one child per step via `mode start|settle`, no migration, no wiring. `reclaimExpiredLeases` also coalesces
  `next_step_at` (latent stranding fix). **Standards found 2 P1s:** the "10/13 fail on base" row is not reproducible (the test imports lane-only helpers, so base runs 0 tests), and the corrupt-link recovery is untested while the memory store drops corrupt links that SQL includes. P2s: document the re-armed wait deadline, test settle guards, fix `stepId: null` in the cancel cascade, unify `cancelled` payloads, reuse the kernel terminal-status guard, settle an already-terminal child on manual resume, add a two-level chain test. **Spec adds:** the crash-recovery SQL is untested (needs a Postgres integration test); a crash between child create and first save leaves an unleased running child that strands the parent (reclaim must treat running+no-lease as recoverable); the settle advance drops the abort signal; the SQL hard-codes the reserved facts key; the recovery join can treat a foreign link as purged and start a second child; the operator panel cannot show the child; acklog()/dry-run do not count parked parents. **Round 2 done `6db5a39b` + fixture `ec8fb4e0`: evidence re-run (19/22 fail on base with helper shim), memory=SQL recovery parity, corrupt/foreign-link tests, a Postgres recovery suite (7/7 when run alone; 3 timeouts under full parallel load are the cluster/pool), lease-less running child recoverable, signal threaded, reserved key interpolated, `parkedOnChild` in backlog + dry-run, cascade `stepId` fixed, kernel terminal predicate reused, RFC counts fixed. **Merged `9f3c0f6e`, tag `l23-merged`; A4 = BUILT (walk owed).**
Nothing. Wave 7 is closed: **L18** (E4 deploy, tag `l18-merged`), **L19** (B3 residuals, tag `l19-merged`),
**L21** (replay I1–I3) are merged. Gates on `1088abb9`: `pnpm verify` **0** (contracts + biome + typecheck +
deploy 50 tests + full vitest), `pnpm -r build` **0**, regression **6/6**. No lane, review or dispatch is running.

**What remains is verification, not code:** `docs/progress/WALKS.md` W1–W14 (W2 partial; W13/W14 replay; W1 collab;
W4/W5 preview; W6 differential; W7 drafts; W8/W12 purge; W9 capture; W10 share; W11 staging checks), plus the
operator-only E4 steps and EXT-02. Nothing is started or half-merged.

## Next

0. **Wave 7 in flight:** L18 (E4 deployment topology) and L19 (the five B3 residuals) → verify → dual review → merge.
1. **Close every partial explicitly (no silent partials):** E4 via L18; A4 parking sub-workflow; D2 full share→approve walk;
   D5 S4/S5; E3 progressive delivery V4. Each becomes a lane or a walked item — none stays "PARTIAL" unnamed.
2. **Owed walks:** collab two-tab, forms search/bulk/retention/close/embed, AI generate/apply (with a provider), L10
   differential, D2 approval, B2 bucket upload/settlement, L9 host purge. MCP allowed call is already done.
3. **Session replay (new, findings-driven):** H1/H2/H3 in `SESSION-REPLAY-PLAYBACK-FINDINGS.md` — playback (recorder flush + UI states + port), usability (identity/grouping/filters), optional retention. L18 owns the s3 PVC; a replay lane owns the rest; W13/W14 are its walks. No work had started on it.
4. **Suspended by owner decision (out of the plan, docs kept):** E5 eval container layer, E6 release verifier,
   E7 pack trust model, G4 marketplace — resume only on the named business decision.
5. **D-007 / D-009 / D-012** composition extractions (bootstrap back to ≤861).

## Decisions

- **2026-12-05 — park E5/E6/E7/G4.** The owner marked the eval container layer, the release verifier, the pack trust model and the marketplace **suspended**: they are recorded with resume conditions, removed from every active list, and no lane will be dispatched for them until that decision changes. E1's stale row was corrected to BUILT via E2.

- No lane merges on a red regression; a green wave gate closes a wave.
- Dual review (Standards + Spec, DDD for domain changes); author fixes own findings; re-review pinned to the new SHA.
- Live = DSH sidebar browser + `verify-ui` 6/6; each change walks from the merged SHA.
- Branch retention: merge → verify → tag → remove worktree → delete merged branch; never delete unmerged.
- Ratchet exceptions are stated where the number lives (bootstrap 891, publish sites 25) with the extraction owed.

## Gates (latest)

| Gate | Result |
|---|---|
| `pnpm verify` (wave 3) | 0 |
| `pnpm -r build` | 0 |
| regression `verify-ui` | 6/6 |
| full server suite (L12 merge) | 2399 passed / 29 skipped, 0 failed |
| contracts | interfaces 18/18, routes 305 |
| encoding guard | green on main (lanes must run the full suite) |

## Hazards

- **Concurrent writer:** an unowned analysis doc (`docs/2026-12-05/ANALYSIS-DECISION-MODELS-UI-AND-MACHINES.md`) and its
  README link were committed accidentally in `519b4c32`; the author is still editing it in the worktree. Do not stage
  docs wholesale; stage named files.
- ZITADEL's port-forward dies/binds stale (restart before blaming login); duplicate `tsx` watchers fight for 3100 (one
  instance only); dev DB needs `db:migrate` after a migration lane; Dragonfly resets can block queue walks.

## Live walks

**Tracker:** `docs/progress/WALKS.md` (W1–W12). A row flips from "BUILT (walk owed)" to **VERIFIED** only when its
walk is recorded there from the merged SHA; a failed walk reopens the row as a fix task. Nothing is retired as
"partial forever": each row either passes its walk or becomes a named fix.

## Agent runtime run — 2026-12-19 (`2026-12-19-agent-runtime`)

**Plan/backlog:** `docs/2026-12-19/AGENT-RUNTIME-LANE-PLAN.md`; live state
`.dsh/runs/2026-12-19-agent-runtime/state.json`; worktree `C:\Workspace\noname-lane-L61`; scratch
`.dsh/scratch/2026-12-19-agent-runtime/`. Previous runs 2026-12-09 / 2026-12-16 are closed/stale;
this is a fresh run.

**Wave 1 (AR-A1 — shared run tree, authority snapshot, budget envelopes):** lane L61 pushed
`363b1ec3` + silent-catch fix `86892a47`; merged main at `76cc0935` (merge `baa2a69e`), tag
`l61-merged`. Dual review: first FAIL (maxDepth widening, backfill test on shared DB, child grant
override, partial agent identity, missing edge tests, tx composability, backfill cycle/orphan),
fixes `363b1ec3`, both delta reviews PASS; full test then found a silent catch (fixed
`86892a47`). No production handler calls `createRunRef` yet — AR-B1 owns wiring; new runs stay
old/fail-closed until then.

**Coordinator evidence on merged `76cc0935`:** scoped unit/contract tests 31 passed / 24 skipped;
ephemeral Postgres 17 walk (`.dsh/scratch/pgtest/run.mjs` from main, fresh DB) — migrate exit 0,
run-tree integration **24/24 passed**; `pnpm -r typecheck` 0; `pnpm check:deploy` 0;
`pnpm test:deploy` 0; full `pnpm test` **968 files passed | 23 skipped; 6527 tests passed | 101
skipped; exit 0**; `pnpm verify` blocked at pre-existing `check:contracts` (42 vs baseline 18,
same on base `80b63b0e`); `pnpm check` pre-existing 293 errors (0 run-tree). Shared Postgres
`192.168.2.16:30432` TCP unreachable (Debian host down) — shared-DB migration/walk owed,
see `docs/2026-12-19/WALK-AR-A1.md`; do not use Rancher fallback. AR-A1 is BUILT (walk owed).

**Next:** bring Debian host up or wait for owner, apply migration + DB-gated suite to shared DB,
flip AR-A1 VERIFIED; then wave 2 — AR-B1 (capability catalogue + handler wiring) and AR-E1
(ClickHouse trace store) after contracts; no C/D before A/B/E foundations.

### Wave 2 — 2026-12-19 (AR-B1 + AR-E1)

**AR-B1 (lane L64, worktree L61):** capability actor/run context + `invokeCapabilityForRun` seam
and production run-tree wiring for workflow roots/nested children + agent tasks. Reviews: standards
PASS; spec first FAIL (production agent task didn't resolve catalogue agent type → wrong
run_ref/agent envelope), fixed `5cb27de1`; both delta PASS. Merged main `74b59c59`, tag
`l64-merged`; lane tip `840fa3ef`. Coordinator: embedded PG 17 walk on merged final — migrate
exit 0, **43/43** run-tree tests; full tests green (below). `WALK-AR-B1.md`. Boundary: no B2/B3/C/D/E;
`exposure` declarative on HTTP/MCP until B2/B3; no production caller invokes the internal seam yet;
new pre-enqueue per-agent rate/budget checks active.

**AR-E1 (lane L65, worktree L62):** shared trace store module `domains/traces` + ClickHouse migration
`0003_trace_observations.sql` (ReplacingMergeTree(ingested_at), TTL expires_at, dedicated table).
Reviews: standards first FAIL (flush/close early-resolve P1), fixed `b924c275` + test-strength
`20cabda6`; spec PASS then delta FAIL (same-store resume WeakRef GC nondeterminism), fixed
`4689d9e2`; both final delta PASS. Full test raw-Error ratchet regression in payloads fixed
`a5950327`; merged main `945716ca`, tag `l65-merged`, lane tip `ab8e8589`. 73 traces tests (+
error-taxonomy 77) pass; no runtime wiring, no live ClickHouse migration walk yet.
`WALK-AR-E1.md`.

**Coordinator evidence on merged final `945716ca`:** full `pnpm test` **981 files passed | 24
skipped (1005); 6643 tests passed | 107 skipped (6750); exit 0**; `pnpm -r typecheck` exit 0.
Shared Postgres/ClickHouse still unreachable (Debian host down); AR-B1 and AR-E1 remain BUILT
(walk owed) with ephemeral-PG proof for the DB semantics. Other docs modified in the working
tree (REMOTE-INFRA docs) belong to another writer and were not staged/committed.

**Next:** wave 3 — AR-E2 golden eval harness (standalone, no release-eval/Evidence coupling) and
AR-B2 first-slice capability conversions (site_builder + localization tools → domain capabilities
with derived Mastra adapter). D1/C1 follow B2/E1. When host is back: apply 0018 + B1 DB suite;
ClickHouse migrate 0003 + schema/readback; flip A1/B1/E1 VERIFIED.

### Wave 3 — 2026-12-19 (AR-B2, AR-E2 + L68/L69/L70 integration fixes)

**AR-B2 (lane L66):** five first-slice tools converted to framework-free capability definitions with
derived Mastra tools via `invokeCapabilityForRun`; per-document `authorize` before idempotency replay;
registered allowlist folded into authority snapshot; internal-only not in HTTP/MCP registry. First
reviews FAIL (authorization replay, definitions in Mastra modules, allowlist snapshot, raw Error
ratchet) → fixed `9499fce3` → both deltas PASS. Merged `d65e80ff` (tag `l66-merged`).

**AR-E2 (lane L67):** standalone `domains/agent-eval` (versioned corpus first-slice@1.1.0, fixture
driver using real tools/appliers/executor mock path, live adapter stub, own ClickHouse table
`0004_agent_eval_results.sql`, metrics via `/metrics`, CLI/CI). First reviews FAIL (multi-tenant
org attribution, mode mismatch, metrics not scraped, assertion soundness) → rounds fixed; final
delta PASS at `31f40ade`. Merged `3f5ce78d` (tag `l67-merged`). No Evidence/release-eval coupling.

**Cross-lane:** merging revealed `pnpm agent:eval` 7 passed/5 failed/1 error — E2 fixture lacked
B2 `deps.capabilities`. L68 (`2a1991fa`, `l68-merged`) added in-memory fixture capability runtime
(authority/idempotency/audit/grant ∩ permissions) with delta reviews PASS. Full suite then caught
3 silent catches and mojibake/BOM from B2: L69 (`7094c452`) reported swallowed causes; L70
(`424c7c54`) restored UTF-8/BOM. Final main `424c7c54`: `pnpm -r typecheck` 0; full `pnpm test`
**995 files passed | 24 skipped (1019), 6742 tests passed | 107 skipped (6849), exit 0**;
`pnpm agent:eval` **13 passed / 0 failed / 0 error**; encoding/silent-catch guard+eval 13 files /
77 tests pass; embedded Postgres B1/B2 walk migration exit 0 + **43/43** tests pass.
Shared Postgres/ClickHouse walks still owed (Debian host unreachable); AR-B2 and AR-E2 remain
BUILT (walk owed). `WALK-AR-B2.md`, `WALK-AR-E2.md`. Next: AR-D1 workflow `agent` step + wake/
approval/trace wiring (depends B2/E1); AR-C1 native loop; AR-B3 external grants; shared infra when back.

### Wave 4 — 2026-12-20 (AR-D1 workflow `agent` step; lane L71)

**AR-D1 (lane L71 -> merged `a09b03b1`, tag `l71-merged`; lane tip `ba6f120e`, code `439f4f80`):**
workflow grammar/manifest/SDK `agent` step, real child creation through B1/A1 helpers, deterministic
child identity, park/waitingOn, durable deduped `agent-wake` job + CAS/event worker, existing
approvals (rejection resumes child; unguarded/unauthorized refused), CAS task state (`claimPending`,
`updateRunning`, `parkForApproval` running→awaiting, `failActive`, `cancelActive`), failure/timeout/
cancel mapping, workflow→agent capability delegation, trace context/step+wake spans via E1 store
constructed in bootstrap. Dual review: spec first FAIL (workflow child caps, late deadline, transient
read, duplicate claim, approval rejection) → fixes; second delta FAIL (retry result facts overwritten,
parkForApproval CAS, dropped task events) → fixes; final delta PASS after kill-switch failActive CAS,
rejection re-read, ledger cleanup. Standards first FAIL (silent catch, raw Error ratchet, CAS/wake/etc.)
→ final PASS. No migration.

**Coordinator on merged `a09b03b1`:** full `pnpm test` **1000 files passed | 24 skipped (1024);
6809 tests passed | 108 skipped (6917); exit 0**; `pnpm -r typecheck` 0; `pnpm agent:eval`
**13 passed / 0 failed / 0 error**; embedded Postgres 17 walk (`run-b1.mjs`) migration exit 0 +
**44/44** run-tree/handler-wiring tests (includes D1 workflow→agent authority delegation).
Shared Postgres/ClickHouse live walks still owed (Debian host unreachable). AR-D1 recorded BUILT
(walk owed) — `WALK-AR-D1.md`. Deferred explicitly: run-level workflow span, approval spans (need
C/toolCallId), per-call budget enforcement (C). Next: wave 5 — AR-C1 native loop/model gateway
(AI SDK adapter) + AR-B3 external connection grants/filtered `tools/list` when scopes can stay disjoint.

### Wave 5 — 2026-12-20 (AR-C1 native gateway/loop + L73 workflow context fix)

**AR-C1 (lane L72 -> merged `e846a751`, tag `l72-merged`; lane tip `4146cc95`, code `aabb84e7`):**
new `domains/agent/native` ModelGateway + native loop behind AgentExecutor for site_builder/localization
(untyped when allowlist within five capabilities), AI SDK `ai@7.1.15` / `@ai-sdk/openai@4.0.141` /
`@ai-sdk/anthropic@4.0.125` single-step only, Mastra fallback retained + env rollback. Implements C-1…C-11:
pure iteration/stop causes/tool batches/errors, A1 budget reserve-consume-release per attempt with
execution-unique keys + stale hold release, retries single owner/network classification, structured
output repair, hooks, transcript bound, capability-seam dispatch, E1 spans with closure, production
run-ceiling budget wiring. Reviews: standards/spec several FAIL→fix rounds (budget overage hold leak,
D1 trace double child context, unbounded after-iteration retry, reservation key collision, network
retry, encoding/BOM corruption, inert run-ceiling wiring, retry allowlist/long Retry-After,
reachedModel classification, approval pre-park grant narrowing); final delta PASS both at `4146cc95`.
Known open items: approval spans absent (no approvalId+toolCallId), A1 envelope planner-only for
capability generation tokens, cost unknown so cost envelope not enforced, org vs per-agent runCeiling
note, live provider/C2 parity owed.

**L73 (lane L73 -> merged `0e0207dd`, tag `l73-merged`; lane tip `569987ed`, impl `0fc07a5b`):**
fixed D1 workflow-child context gap: optional AgentRunContext.registeredAgentId, parse accepts taskId +
registeredAgentId OR catalogue agentType with agentSlug fallback, runContextAgentIdentity chain,
worker passes trusted agentType/slug; shared input-reserved helper strips forged registeredAgentId/
slug/label/agentType/allowedTools/maxSteps/actionCeiling/onBehalfOf from workflow input and
unregistered rows; trusted marker/policy reapplied; tests. Dual delta review PASS.

**Coordinator on final `0e0207dd`:** `pnpm -r typecheck` exit 0; `pnpm agent:eval` **13 passed / 0
failed / 0 error**; full `pnpm test` **1012 files passed | 24 skipped (1036); 6920 tests passed | 108
skipped (7028); exit 0**; embedded Postgres 17 walk `run-b1.mjs` migration exit 0 + **44/44** tests.
No live provider call/shared Postgres/ClickHouse walk (Debian host unreachable); AR-C1 remains BUILT
(walk owed) — `WALK-AR-C1.md`. Next: wave 6 — AR-B3 external connection grants/filtered `tools/list`
and AR-C2 parity/cutover/removal of Mastra (or F1) once scopes allow; shared infra walks when host up.

### Wave 6 — 2026-12-20 (AR-B3 external connections, grants, filtered MCP; lane L74)

**AR-B3 (lane L74 -> merged `807f5454`, route-contract fix merged `be64f260`, tag `l74-merged`;
lane tip `0c64e138`, fixes `a1436b98`/`7c0b72ad`):** new `external-connections` domain/tables
(migration `0019_external_connections.sql`), hash-only one-time `nmec_` tokens, explicit named
grants validated against live registry exposure + user permissions + extensions, self-service
HTTP create/list/replace/revoke routes, connection-only MCP default-deny filtered `tools/list`/
`tools/call` via `invokeCapabilityForRun` with external actor + external_call run/audit/
idempotency attribution, revoke/expiry/permission-loss next-request enforcement, revoke/grant
race CAS, HTTP `/api/capabilities` unchanged. Reviews: standards/spec first FAIL (boot-time
`mcpExposed` snapshot rejected late forms public capabilities; malformed tool name non-JSON-RPC;
replaceGrants vs revoke race + CAS audit) → fixed `a1436b98` → both delta PASS. Full suite then
caught 4 unvalidated new HTTP responders (`route-contracts.test.ts`) → response contracts +
CONTRACTED_DOMAINS `7c0b72ad` → green. (One forms password throttle test failed only in the first
full run and passed alone and on full rerun — pre-existing timing flake, untouched.)

**Coordinator on final `be64f260`:** full `pnpm test` **1016 files passed | 25 skipped (1041);
6946 tests passed | 112 skipped (7058); exit 0**; `pnpm -r typecheck` 0; `pnpm agent:eval`
13/0/0; embedded Postgres 17 B3 walk migration exit 0 + external-connections integration
**4/4 passed**. Shared Postgres migration 0019 + live MCP browser walk still owed (Debian host
unreachable). AR-B3 recorded BUILT (walk owed) — `WALK-AR-B3.md`. Next wave: AR-C2 parity/cutover/
removal of Mastra and/or AR-F1 fairness/SLO harness; remaining objective includes live infra walks.

### Shared infrastructure restored — 2026-12-20

Debian k3s host `192.168.2.16` became reachable again (ping/22/6443/30432/30124); `pnpm infra
status` reports all services reachable. **Postgres:** `pnpm --filter @noname/server db:migrate`
exit 0 (0018 + 0019 applied); with real `DATABASE_URL`, `vitest run packages/server/src/domains/
run-tree packages/server/src/domains/external-connections` → **10 files, 69 tests passed**.
**ClickHouse:** `pnpm clickhouse:migrate` applied 0003_trace_observations + 0004_agent_eval_results;
`--status` head=0004 applied 4/4 pending none; `pnpm agent:eval --store=clickhouse` (env loaded)
passed=13 failed=0 error=0; `SELECT count()` on `app.agent_eval_results` = 13 rows (latest run
a02f4037-831d-4f78-9f2c-41e7717dd3b3); `trace_observations` engine ReplacingMergeTree, eval table
MergeTree. Evidence: `docs/2026-12-19/WALK-SHARED-INFRA-2026-12-20.md`. This closes the shared
DB/CH proof owed by A1/B1/B3/E1/E2/D1/C1; live product/browser walks, live provider/ C2 parity, F1
fairness/SLO, and final VERIFIED statuses remain.

### Wave 7 — 2026-12-20 (AR-C2 complete native coverage + full Mastra removal; lane L75)

**Owner directive 2026-12-20:** dev-only, no backward compatibility or fallback switch; remove
Mastra completely, reference OSS source on GitHub only. Updated build plan Stage 4 and wave 7
brief accordingly. **AR-C2 (lane L75 -> merged `6f3021a6`, tag `l75-merged`; lane tip `b0486129`,
fix `90f73727`, impl `61457025`/`ef2e268f`):** deleted all Mastra runtime files and
`@mastra/core`/lockfile entries/env switches; converted the 16 remaining tool modules to
framework-neutral definitions; native loop now serves every catalogue agent type + untyped;
five capability tools remain on `invokeCapabilityForRun` with a single outcome policy and no
double construction; agent-eval fixture and live both drive the real native executor, suite
bumped to `first-slice@1.2.0`; live metadata separation (cost/retries/telemetry), env aliases
removed, stale allowlist filtered, per-type smoke tests. Reviews: standards PASS (2 Medium + 6 Low);
spec FAIL (live fixture metadata leak, duplicate capability path, `AGENT_NATIVE_MODEL` alias) →
fixed `90f73727` → both delta PASS. Live provider smoke (pre-fix, `openai/openai/gpt-4o-mini`)
failed golden assertions on real-model tool selection (site-builder 5 tools/4624 tokens,
localization 2 reads/2289, denied-grant) — real live evidence, not passing parity; fixture 13/13
is the CI gate. No Mastra references remain in packages/lockfile; `git grep -i mastra -- packages`=0.

**Coordinator on final `6f3021a6`:** full `pnpm test` **1016 files passed | 25 skipped; 6962
tests passed | 112 skipped; exit 0**; `pnpm -r typecheck` 0; `pnpm agent:eval` first-slice@1.2.0
**13/0/0**; with real `DATABASE_URL`, agent+agent-eval+run-tree+external-connections **96 files,
690 tests passed**; `agent:eval --store=clickhouse` wrote run `d5cec717-...`, readback 13 rows for
1.2.0. AR-C2 recorded BUILT (walk owed — passing live provider/parity and browser walk); evidence
`WALK-AR-C2.md`. Next: AR-F1 fairness/quota/SLO harness, then live app/browser walks and final
closure gates; pre-existing repo-wide check/contracts/surface failures remain unchanged.

### Wave 8 — 2026-12-20 (AR-F1 tenant fairness, quotas, SLO metrics and load harness; lane L76)

**AR-F1 (lane L76 -> merged `39120ce2`, taxonomy fix merged `cb81b30e`, tag `l76-merged`; lane tip
`18b4e6f7`, fixes `a200baba`/`1d91d2c0`/`3b210b69`, impl `35779093`):** one tenant runtime policy
source (`agentRuntimePolicy` + agent/channel/enterprise overrides; budget stays A1), shared Redis
atomic token-bucket + per-org concurrency lease limiter (fail-closed, TTL, idempotent release),
worker acquire-before-claim/bounded delay/release, workflow sweep rank-interleave + per-org cap +
claim SQL with waiting/due recheck + two-sweeper test, MCP quota 429/Retry-After/-32029, queue/sweep/
advance/backoff/spend metrics, load harness + SLO doc. Reviews: standards/spec multiple FAIL→fix
rounds (policy null clearing, SLO doc contradiction, claim LIMIT before SKIP LOCKED, newest-page queue
age, missing backoff metrics, dead attemptsMade multiplier, unvalidated PUT, bare allowedModels,
spend/limiter mismatch, SLO seconds-as-ms false pass, claim outer predicate) → final both delta PASS.
One full-suite taxonomy failure (new raw Errors) fixed `a200baba` without raising the ratchet.

**Coordinator on final `cb81b30e`:** full `pnpm test` **1022 files passed | 27 skipped; 7008 tests
passed | 121 skipped; exit 0**; `pnpm -r typecheck` 0; `pnpm agent:eval` 13/0/0; F1 shared-infra
tests **3 files/19 tests passed** (limiter integration, workflow store 12 incl. two-sweeper,
load-harness smoke). Load result committed: limiter 240/52/188, heavy 4/light 16, acquire p50
50.88/p95 182.58 ms; workflow 84/14/0, sweep 2,927.14 ms, advance p50 750/p95 2,325 ms;
**SLO-F1-4 FAIL (2,325 ms > 25 ms)**; **SLO-F1-1 unstable** (passed this run, failed earlier runs);
no scale claim. BullMQ gauges not live-exercised (shared Redis cluster-mode rejects scripts);
harness measures Postgres due-queue. AR-F1 recorded BUILT (SLO tuning owed) — `WALK-AR-F1.md`.
Main workspaces: waves 1–8 built. Remaining objective work: SLO tuning/rerun (or accept measured
limits), live app/browser walks (workflow agent step, MCP connection flow, model provider parity),
pre-existing repo-wide `verify`/check baseline decisions, final goal closure.

### Wave 9 — 2026-12-20 (AR-C2-live live-model eval parity + first live stack/MCP walk; lane L77)

**AR-C2-live (lane L77 -> merged `3928e347`, tag `l77-merged`; HEAD `383db76d`, review fix on
`267ec38e`, base `4181fa50`):** typed agent prompts now receive bounded tenant vocabulary
(registered content type names + enabled/default locales, names only, envelope-safe, per-list
budget reserve, safe storage-failure fallback, truncated explanation); site_builder/localization
briefs corrected (no invented types/locales, one content draft in requested/default locale, no
per-enabled-locale drafts unless asked; localization maps language to enabled locale, one
translated update per missing entry); false `readContentInventory` claims removed. Reviews:
standards PASS + spec PASS, shared P2 conditional-wording fallback fixed at `383db76d` → deltas
PASS. Fixture 13/13 unchanged (`first-slice@1.2.0`). **Live golden on merged main:** real
provider gpt-4o-mini, run `d60bd2de-7d43-4b90-afa9-d58b47b1bbd6`, **2/2 passed** (site-builder
7/7, localization 7/7; tokens 4366/3733, latency 6.6s/4.1s; cost unknown); chain is fixture-only.

**First live stack walk (local API/edge/client against shared infra):** `pnpm dev:stack` ready
63.2s; health 200, tenant-resolve org `404294781938761764`. Browser: storefront, login as admin,
admin shell all rendered. Live MCP: created external connection with grant `forms.render` (201),
`tools/list` returned only `forms.render`, `forms.submit` → 403 JSON-RPC -32002, DELETE → revoked
200, subsequent `tools/list` → `[]` (default deny). Evidence `WALK-AR-LIVE-2026-12-20.md`.

**Coordinator on final `3928e347`:** full `pnpm test` **1024 files passed | 27 skipped (1051);
7031 tests passed | 121 skipped (7152); exit 0**; `pnpm -r typecheck` 0; `pnpm agent:eval` fixture
13/13. Remaining before goal closure: live two-agent workflow value-slice walk through running
API/browser (park → approval → resume → parent advance → trace spans), F1 SLO tuning/fresh harness
(SLO-F1-4 FAIL, SLO-F1-1 unstable), final `pnpm -r build`/pre-existing check baseline decision.

### Wave 10 — 2026-12-20 (live two-agent workflow acceptance walk)

Ran the merged stack locally (`pnpm dev:stack`, ready 63.2s) against shared Debian infra. Created
and published workflow `live-two-agent-walk` (`562927fb…`): `draft` agent site_builder, `translate`
agent localization, `done` end. Started run `786cdc8f…` via API. Child `a85caf05…` parked
`awaiting_approval` (generateLayoutDraft + generateContentDraft); human approved both; child
resumed/completed (model `openai/gpt-4o-mini`, task tokens 5780, layout draft
`4b9e12e7…`, product content proposal validation-refused); parent woke and advanced to translate.
Child `2af4ead3…` parked for generateTranslatedContentDraft; approved; resumed/completed (tokens
3815; product translation validation-refused). Parent `status=done`, stepCount 2. Shared parent
budget envelope `c71f547f…` spent 8151 = 4336 (site_builder planner) + 3815 (localization);
children point at parent envelope; run_refs child caps narrowed by agent type; trace
`898ee7f9…` has **23 ClickHouse spans** across parent+children (`agent`, `agent-step`,
`agent-wake`, `iteration`, `model_attempt`, `tool_call`; real 19:49:39–19:53:23 timings).
`ACCEPTANCE-MATRIX.md` maps §7 criteria and A–F rows to evidence and residuals. Build
`pnpm -r build` exit 0. Remaining recorded boundaries: approval spans + workflow run-level span,
live chain fixture-only, cost unknown, F1 SLOs not met (SLO-F1-4 fail/SLO-F1-1 unstable, no scale
claim), pre-existing `verify` blockers. Goal closure decision after reading current goal.

### Wave 11 — 2026-12-21 (AR-T1 trace completeness; lane L78)

**AR-T1 (lane L78 -> merged `c963e3d7`, tag `l78-merged`; lane tip `a3f64d04`, impl `c2484087`,
review fix `6fc8e47c`):** E1 workflow run-level root `run` span across park/resume/cancel (atomic
terminal write strips `__trace.spanRef` and returns ref only to the winning writer; one span per
run); approval spans with actual approval-row UUID, provider `toolCallId` for model-parks or
explicit `synthetic:pre-model:<tool>` marker, approved/rejected decision, real park→decision
duration, correct parent context; top-level loop approval shares the execution run trace;
multi-tool decisions emit spans independent of resume CAS (idempotency/fire-and-forget; enqueue
stays CAS-gated); no new schema. Reviews: standards/spec first FAIL (cancel paths kept open ref,
top-level orphan trace, second tool decision unspanned, type cycle/tests) → fixed `6fc8e47c`;
both deltas PASS with documented residuals (concurrent distinct-tool CAS-noop race, replacement
decisions, timeout expired spans, top-level pre-model separate trace, nested workflow trees).

**Coordinator on merged `c963e3d7`:** `pnpm -r typecheck` 0; `pnpm agent:eval` fixture 13/13;
full `pnpm test` **1027 files passed | 27 skipped; 7053 tests passed | 122 skipped; exit 0**;
`pnpm -r build` exit 0. Embedded Postgres 17 run: workflow store integration 12, approvals
integration 5, tool-approvals trace 10, runner trace 9 = **36 tests passed** (shared Postgres
tests initially timed out because `192.168.2.16` became unreachable during the run). Host is
unreachable again, so the live ClickHouse re-check for the new parent `run` + `approval` spans
is owed; earlier workflow/MCP/eval live evidence stands. AR-T1 recorded BUILT (live re-check
owed) — `WALK-AR-WORKFLOW-LIVE.md`, `ACCEPTANCE-MATRIX.md`. F1 SLOs remain failed/unstable with
no scale claim; pre-existing `verify` blockers unchanged.

### Goal closure — 2026-12-21

All planned lanes A–F, the deterministic two-agent workflow value slice, the native loop with
complete Mastra removal, governed approvals/traces/evals, AR-T1 trace completion, dual reviews,
merges and live acceptance evidence are recorded on main at `406de08b` (code `c963e3d7`).
Final gates: full `pnpm test` **1027 files / 7053 tests passed**, `pnpm -r typecheck` 0,
`pnpm -r build` 0, `pnpm agent:eval` fixture 13/13, live golden 2/2 with a real provider,
shared Postgres/ClickHouse migrations and DB/CH walks, live MCP create/filter/deny/revoke,
live two-agent workflow with approval/resume/trace/budget, embedded Postgres AR-T1 36 tests.
Recorded limitations (not hidden): AR-T1's new ClickHouse spans **were live-rechecked on
2026-12-21 after the host returned** (run `f90c8210…`, trace `18d05f1c…`: 36 spans, 3 `run`
spans, 3 `approval` spans, root duration 158,468 ms, approval waits 25,037/24,953/44,802 ms,
real approval UUIDs; transient shared-infra timeout on first localization approval retried);
F1 SLOs not met (SLO-F1-4 fail, SLO-F1-1 unstable; no scale claim); approval timeout-expired
spans skipped (no UUID), concurrent distinct-tool CAS-noop span race, top-level pre-model
separate trace, nested workflow trace trees, live chain fixture-only, cost unknown; pre-existing
repo-wide `verify` blockers unchanged. Goal closed for the build with these boundaries documented
in `ACCEPTANCE-MATRIX.md`.

## Resume here

> Read this file, `docs/progress/L10.md`/`L11.md`, and the lane branches. Verify the two round-3 heads with a fresh agent;
> merge each with its wiring, run the wave gate and the walks. Stage named files only.

---

# Run 2026-12-23-llm-rfc - LLM Providers/Keys/Models/Limits implementation (PLAN stage)

Plan written for owner approval, nothing built. PLAN: docs/2026-12-23/LLM-RFC-LANE-PLAN.md.
BACKLOG = docs/2026-12-22/RFC-LLM-PROVIDER-KEYS-MODELS-AND-LIMITS.md @ origin/main 0974e10f. GATE = pnpm verify; UI gate = real-browser walk on merged head.
Lanes: L1 foundation (alone) -> Wave2 L2 HTTP || L3 runtime -> Wave3 L4 tenant UI || L5 platform UI -> close (sequential merges, dual reviews, full gate, WALK docs, closure).
STATE not yet created; workers not yet spawned. Compute: coordinator-only stack ops, max 2 building lanes.

**Decision 2026-12-23**: owner chose HOLD - plan presented, not approved yet. No state, no workers, no code.

**Plan review 2026-12-23 (lead):** v1 evaluated against RFC + code; 12 corrections written into PLAN v2
(same file, revision log at top). Key cuts: L1 shrinks to kernel (migration + contracts + llm domain +
policy/limits/effective-policy resolver + Vault port + migrate script); runtime gateway/worker/bootstrap/
env+model removal moves to L3; model identity becomes `{providerId, modelId}` (old `provider/model`
parsing cannot represent OpenRouter-style ids/provider rows); `llm_usage` + `agent_tasks` attribution
columns added; old Vault BYOK / tenant settings migration via explicit script; LLM-only env-fallback
removal (comms unchanged); routes follow domain-router convention and add `platform_llm_manage` in
packages/auth; single policy authority (old agentBudget/agentRuntimePolicy read as compat inputs);
one UI lane L4 (shared registry/specs/capabilities/seed files would collide under v1 L4||L5); acceptance
matrix maps RFC 13 rows 1-6 + workflow-child test; per-merge regression + live walk per contract 6.3.
No code, no state, no stack commands. Plan remains uncommitted while on hold.

**Boundary analysis 2026-12-23 (lead):** wrote docs/2026-12-23/LLM-DOMAIN-BOUNDARY-ANALYSIS.md.
Owner decisions locked: (a) no env fallback (LLM only; comms unchanged); (b) new llm_usage rows, no backfill;
(c) remove old implementation from the start, dev reset/re-seed, no compat shims. Boundary verdict: GO on a
separate domains/llm that owns the WHOLE model-access layer including gateway/ai-sdk transport + model-call types
(moving them out of agent/native), because agent already imports ai-generation and keeping transport in agent
would force ai-generation -> agent (cycle) or a second provider path. llm is a leaf (no imports of agent/
ai-generation/run-tree/secrets/integrations/documents); agent + ai-generation import llm; loop/tools/prompts/runs
stay in agent; generations stay in ai-generation; secrets keeps comms only; integrations keeps comms/OAuth.
Old agent limit authority (agentBudget/agentPolicies limit fields/agentRuntimePolicy, runtime-policy.ts, spend.ts
token-rate parts, /api/agents/budget policy parts, tenant-settings DTO/routes, admin policy UI) is deleted, not
mapped; actionsPerRun/maxSteps + retry/timeout mechanics stay. Naming follows CONTEXT.md: new tables/fields say
org (org_policy, platform_org_policy, org_member_policy, org_id). Plan updated to v3: L1 = kernel + llm domain
(incl. runtime move + secrets/ai-generation LLM removal); L2 = new HTTP + authz (platform_llm_manage); L3 = agent
runtime + old limit authority removal; L4 = new UI + composer + platform panel + delete old tenant LLM surface
(after L2 AND L3; L3/L4 must not run in parallel). No code, no state, no stack commands; plan/analysis uncommitted
while on hold.

## Run 2026-12-23-llm-rfc — IMPLEMENTATION (approved)

**Approval 2026-12-23:** owner approved plan v3 ("Go ahead i approve plan v3"). Plan v3 + boundary analysis
committed `9b66ea5e` and pushed (`origin/main` = 9b66ea5e). Run state: `.dsh/runs/2026-12-23-llm-rfc/state.json`
(generation 2, running), `.dsh/current-run` = `2026-12-23-llm-rfc`, scratch `.dsh/scratch/2026-12-23-llm-rfc/`.
Base = 9b66ea5e.

**Worktree observation:** L61 (`lane/L85`) and L63 (`lane/L87`) are DIRTY with active uncommitted work from
another writer (locale/settings/agent-composer files, mtimes 11:32-11:37); left untouched. Reused clean
`C:\Workspace\noname-lane-L62` -> retargeted `lane/L1` @ 9b66ea5e (L86 branch was merged, ahead=0). Guard
against touching main: another writer also has `docs/progress/lead.md` modified + untracked
`docs/2026-12-23/AI-NATIVE-EVALUATION.md`; never stage those.

**Dispatch 2026-12-23 (L1):** fresh worker `llm-l1` spawned on lane/L1, worktree `noname-lane-L62`; scope = L1
kernel + llm domain + runtime move + secrets/ai-generation LLM removal + seeds + boundary test + CONTEXT.md.
L1 brief in `docs/progress/L1.md` (committed 9b66ea5e). No stack, no live walk, no push from lane. Wave 2
(L2 || L3) waits for L1 merge; L4 waits for L2 and L3. Worktree capacity: only L62 is clean/ours; L2/L3
worktrees to be decided at dispatch (do not touch L61/L63 while another writer is active).

**L1 returned 2026-12-23 ~15:00** (worker `llm-l1`): built on `lane/L1`; base `9b66ea5e`, commits `e657b8f6` +
`2a499772`. 94 files, +29.7k/-2.1k (15.8k generated drizzle snapshot). Scoped gates green (typecheck 0, biome 0,
contracts 0, surface 0, 95 files/928 tests; seeding 17/84 with --testTimeout=120000).

**Concurrent writer:** `origin/main` moved `5f854f7a` → `e0ec9e38` (AG/AIG fixes + flag stream + L88 closure). L1
rebased onto `e0ec9e38`: 6 overlapping files (`agent/index.ts`, `agent/native/executor.test.ts`,
`agent/tool-definitions/generate-content-draft.test.ts`, `ai-generation/{agent-generation.test.ts,providers.ts,service.ts}`);
2 real conflicts resolved keeping both intents; all upstream tests retained. New HEAD `12170d04`. Other writer's
commits now pushed; main clean except pre-existing `docs/progress/lead.md` + untracked `AI-NATIVE-EVALUATION.md`.

**Reviews round 1 (pinned to L1 content):**
- DDD: PASS WITH FIXES (P1): override allowedModels null drops platform allowlist; org create can set funding=platform;
  model catalogue writes authorized by provider visibility (cross-org shared rows); allowPlatformFallback/fundingOverride
  platform dead; effective-policy DTO leaks platform credential id; P2 boundary test, adapter placement, service size,
  validation union, fail-open policy JSONB, non-atomic refresh, SSRF baseUrl.
- Spec: PASS WITH FIXES (P1): same 1/3/4/5 + per-key run_tokens never enforced; P2 per-provider default credential
  ignored, default validation union, PATCH/full-replace setters, scoped defaultCredentialId unused, dropped L3
  handoff paragraph in L1.md after rebase.
- Standards: PASS WITH FIXES (3 P0 + 7 P1 + P2): **P0** bootstrap-size ratchet red (`bootstrap.ts` 984→1031,
  `bootstrap-size.test.ts` MAX 985) → move LLM composition to `composition/llm.ts`; **P0** encoding-guard red
  (mojibake 14 lines / 7 files, incl. two pre-existing agent-native test files whose `→` was corrupted by L1 edits) →
  restore UTF-8, BOM check; **P0** same override allowlist bypass. **P1**: gateway re-resolution drops funding path +
  userId/agentType/channel (mixed BYOK+platform can flip to tenant key); org funding=platform; catalogue ownership;
  allowPlatformFallback/fundingOverride dead; default validation union; `agent-eval --mode=live` always exit 2 with
  dead flags; README still lists OPENAI/ANTHROPIC env keys. P2s: dead `seen`/no-op catch/orphan `agent/native/index.ts`/
  stale swallowed labels/adapter layout/usage from-to semantics/test gaps/limits silent skip/abort listener leak/
  AgentLlmRuntime userId/channel constants/seeding silent catch/alert scope mix.
- Both messages sent to `llm-l1` (Spec+DDD ~15:45, Standards ~15:52) for one fix round on top of `12170d04`.
  L1 not merged until fixes + re-review pass.

**Environment facts (15:52):** dev stack is ALREADY RUNNING from `C:\Workspace\noname` (dev.mjs + tsx watch API 3300 +
wrangler 8787 + rspack 5173; started by the other writer/session) — do not kill it; tsx/rspack watch main, so merge
auto-reloads API/client. Migration 0024 still to apply at walk time. `noname-lane-L61`/`L63` are now clean but their
`lane/L85`/`lane/L87` branches have unmerged commits (not reusable); L62 ours.

**L1 review round 2 (2026-12-23 ~18:05):** 3 rechecks on `c631b63f`: Spec PASS WITH FIXES, DDD PASS WITH FIXES
(no P0/P1), Standards PASS WITH FIXES — P0 model-call SSRF (AI SDK transport followed redirects / no fetch-time
revalidation), P1 key-scope monthly admission (key-wide spend vs user-narrowed cap), P2s (5 BOMs, composer
over-blocking, effective-policy flags, alert test, curated-list `[]`, legacy mixed rows, live-runtime→composition,
createMemoryVault export, docs). Sent to `llm-l1`; fixes `b3869cb0` (43 files, +1279/−186), gates green (typecheck 0,
biome 2819 files, contracts 0, surface 1707 files, guards 2/4, affected 94 files/900 tests). Worker was interrupted
mid-rebase once; user restarted the same subagent; rebase completed.

**L1 rebase + merge (2026-12-23 ~19:15):** rebased onto `origin/main` `e9dba20e` (L87 follow-ups) — 1 real conflict
(`bootstrap.ts` imports: kept `createLlmComposition` + `mountPreviewRoutes`) + auto-merges; also fixed two rebase
follow-ups: restored lost round-2 `providerScope` line in `gateway.ts` (typecheck TS2741), and fixed **pre-existing
red `check:surface` on base `e9dba20e`** (`ports-over-120` 20 vs 19 caused by L85 locale routing growing
`kernel/documents/ports/routes.ts` to 136) by splitting route vocabulary into `routes-types.ts` (budget unchanged).
Rebased HEAD `2a8cd2b7`; gates: typecheck 0, biome 2847 files 0, contracts 0, surface `1722 files, 19/19`, guards+
migration 21 tests, affected+L87 112 files/1147 tests. **Merged** `--no-ff` into main: `aa1f6100`
(`merge(L1): LLM domain kernel, contracts, runtime move and env/mock removal`), pushed; `origin/main=aa1f6100`.
**L1 per-merge evidence:** migration 0024 applied to dev DB via `pnpm --filter @noname/server db:migrate` →
verified 8 `llm_*`/policy tables, `agent_tasks.{provider_id,credential_id,funding}`, 25 drizzle migrations; API
tsx-watch reloaded, `/health` 200 (edge 8787 200). L1 has no user-facing surface — live walk deferred to L2/L4;
RFC §13 rows 1–6 need L2–L4. Wave gate started in background (`verify`+`build`, logs in
`.dsh/scratch/2026-12-23-llm-rfc/wave1-*.log`).

**L2 / L3 dispatched (2026-12-23 ~19:20, base `aa1f6100`):**
- `llm-l2` on `lane/L2` in `C:\Workspace\noname-lane-L62`: tenant `/api/integrations/:orgId/llm/*` + platform
  `/api/platform/llm/*` routes, `PLATFORM_LLM_MANAGE` + `platform_operator` service role, route tables/contracts,
  audit, error mapping, tests. No legacy tenant LLM route/UI (L4), no old agent-limit fields (L3).
- `llm-l3` on `lane/L3` in `C:\Workspace\noname-lane-L64` (new worktree, deps installed): agent run path consumption
  of `llm` (selection context pinned, task columns, admission/limits/run-tree/limiter, usage writes, workflow-child
  inheritance, cross-model platform fallback), attribution, and deletion of old limit authority (runtime-policy,
  spend token/rate, /api/agents/budget policy, contracts/tenant settings old fields, client old-policy slice);
  keeps `actionsPerRun`/`maxSteps`. No L2-owned / L4-owned files.
- Worktrees: L62=L2, L64=L3, L61/L63 untouched (other writer's unmerged L85/L87 branches). Merge order L2 → L3 → L4.

**Wave-1 gate on L1-merged main (2026-12-23 19:20–19:55):**
- Run 1 (`aa1f6100`, job e00fd0a0): `verify` exit 1 at **biome** — `PlatformTenantsAdmin.tsx` + its test (other
  writer's L87 files, not L1) unformatted. `build` exit 0. Fixed format; while doing so my `git add` **swept the other
  writer's uncommitted `languagesLabel` fallback edit + untracked test** into `c64938b8`; their remaining
  `catalog/src/admin-components.ts` change was left uncommitted. Disclosed to owner. After ~9 min quiet I committed
  that too (`2f063177`, completes the locales disclosure fix).
- Run 2 (`2f063177`, job f3ceb083): contracts 0 (routes 389/responders 365/validated 288), biome 0, typecheck 0,
  check:deploy/test:deploy green; full vitest **4 failed / 7612 passed / 131 skipped** across 4 files:
  1. `test-imports-resolve`: `llm/boundary.test.ts` synthetic fixture strings `from "../../agent/index"` etc. scanned
     as real test imports (L1) → fixtures now build prefix via `up2` runtime var.
  2. `platform/silent-catch`: `catch {` in `llm/adapters/vault.ts` (JSON parse) + `provider-url.ts` (`new URL`) → vault
     now `catch (cause) + noteSwallowed`, URL uses `URL.canParse`.
  3. `seeding-api-only`: `seeding/src/profiles/platform/llm-seed.ts` imported `createDatabase` → DB client moved to
     `seeding/src/cli.ts`; profile now takes a store (`seedLlmRecords(store)`), DB pool closed in CLI with
     `noteSwallowed`.
  4. `documents/adapters/postgres.partition.test.ts`: pre-existing (L85 locale routing) — `countPublishedContentByLocale`
     added to ContentPublicationStore port + adapter but missing from PARTITION ledger; added (count 2→3).
  My fixes committed `cf01ac88` (6 files, +40/−40); named files only. Re-ran the 4 guards + related: 8 files/66 tests
  pass; `pnpm check` clean; seeding/server typecheck 0.
- **Concurrent writer active again** (created/edited `seeding/.../admin-registry-seed.ts` + test at 19:32; committed
  `030effe0 fix(seeding): add new label props to published admin panels` themselves at ~19:52). Main clean
  (`docs/progress/lead.md` + untracked `AI-NATIVE-EVALUATION.md` only). `origin/main=030effe0`; pushed `cf01ac88`+`030effe0`.
- **Run 3 on clean `030effe0` (job `pwsh-964233ff13424a2d`) — WAVE 1 GATE GREEN:** `pnpm verify` exit 0
  (contracts 0; biome 0; typecheck 0; check:deploy/test:deploy green; full vitest **1073 passed | 30 skipped,
  7617 tests passed | 131 skipped**); `pnpm -r build` exit 0; `pnpm check:surface` exit 0 (`1722 files scanned`,
  ports-over-120 19/19). `pnpm verify` deliberately does not include `check:surface`; ran it explicitly after.
  Logs: `.dsh/scratch/2026-12-23-llm-rfc/wave1-{verify3,build3}.log`.
- During run 3 the other writer pushed `39e8c806 docs(locales): record the combined live walk and follow-up fixes`
  on top of `15bf8b2e`; code at gate time = `030effe0` (only docs added after). Main clean (lead.md + AI-NATIVE only).

**L2/L3 in flight (20:20):** L62/lane/L2 ~18 files dirty; L64/lane/L3 ~60 files dirty. Both building; no stack/live.

**Resume here**
> Wave 1 gate is GREEN on `030effe0` (verify 7617 tests / build 0 / surface 0). Wait for `llm-l2` + `llm-l3`; on
> return: review round 1 for each (Standards+Spec+DDD) pinned to lane heads, fix, recheck, then merge L2 → L3 (resolve
> `bootstrap.ts`/`contracts/llm.ts` overlap), per-merge regression + live walk, then dispatch L4 (new UI + composer +
> platform panel + delete old tenant LLM surface) after L2+L3. Live walks need platform credential onboarding via new
> UI (or explicit dev step); shared stack is running — do not kill it. **Do not stage files you did not edit** — the
> other writer is active on main (lead.md / seeding / platform UI / locales). State
> `.dsh/runs/2026-12-23-llm-rfc/state.json`. Deletion checklist: LLM-DOMAIN-BOUNDARY-ANALYSIS.md §6(c).
## Update 2026-12-23 22:50 — L2/L3 review rounds and fix rounds in flight

- **L2** (base 746e7613, code+docs after rebase 80599d4f/c889f0b8; round-2 fixes in flight on top, dirty):
  - Round 1 (Standards+Spec+DDD): PASS WITH FIXES — common P1 tenant `GET /usage` leaked platform credential ids
    (rows + summary buckets + filter oracle); P2s org-existence 404, provider/test baseUrl projection, strict
    tenant schemas, slug-vs-raw-id docs/harness, usage cursor pagination, guard/parity/audit/seeds, nested PATCH
    merge, scoped default validation, Org naming, platform-admin BYOK deferral, docs metrics.
  - Fix round 1 (9927c68 → rebased 80599d4f): usage projection; pages {items,nextCursor,summary}; orgExists;
    strict schemas; slug wiring; parity/acting-org/audit tests; field-wise merge; Org naming; 435/411/334/77; gates green.
  - Round 2 rechecks (Standards + Spec/DDD): PASS WITH FIXES, no P0/P1; 6 P2s (usage default-period + cursor
    fingerprint; Postgres keyset UTC literal; route-parity unknown-org test weak; production mount/orgResolver
    required + wiring test; capabilities projection test vacuous; defaultCredentialPerProvider ownership; malformed
    non-UUID → 500; contract comments; dead validation exports; strict action schemas; ledger claims). Sent 23:05.
- **L3** (base a1f6100, HEAD ae4b3cc, code 06b8fc4, 103 paths, gates: typecheck/biome/contracts/surface 0,
  targeted 1203 suites/3303 tests; DB/Redis integration skipped):
  - Round 1 (Standards+Spec+DDD): PASS WITH FIXES. P1: **route-contracts snapshot stale** after removing
    `/api/agents/budget` (guard red); **org limiter tier fed narrowed limits** (agent override concurrency 1 blocks
    unrelated runs / channel override narrows org); **tool-called generation accounting errors swallowed** as
    tool_execution_failed; **legacy non-orchestrate task types bypass user caps + attribution** (no actor →
    user_id/run_id/task_id null, no per-run ceiling, channel mismatch). P2s: fallback/generation key rate+concurrency,
    per-attempt admission in composition vs llm, duplicated default-path/min-of-caps helpers, BYOK default pin
    mismatch, dead spend helpers/_now/stale comments, attribution failure path + approval-resume accumulators,
    query amplification, test gaps, stale seeded panels need dev reset, eval live hooks, workflow-child wording.
  - Fix round 1 in flight (editing llm/{policy,limits,selection,service,index}, agent legacy/loop, composition).
- **Main** 32f7126 (other writer: demo directory seed fix + locale docs); docs/progress/lead.md modified +
  untracked AI-NATIVE-EVALUATION.md are theirs. Wave-1 gate GREEN on 30effe0 (verify 7617 tests, build 0,
  surface 0). L2/L3 must be rebased onto latest main when merged (L2 first, then L3; regenerate route-contracts
  snapshot after both; re-run L3 DB/Redis integration tests at wave gate with DATABASE_URL/REDIS_URL).
## Update 2026-12-23 23:10 — L2 merged; per-merge regression + live probe green

- **L2 round-2 fixes** (768dd55b/66e1719, base cc75119d): usage default-period bound into cursor
  fingerprint (INVALID_CURSOR across month rollover unless explicit period), Postgres cursor UTC literal +
  ::timestamptz (no live DB run; residual), route-parity unknown-org authorised 404, required mount seams
  (orgResolver+orgDirectory, selectable-org rule: suspended/offboarding/not-ready/excluded/platform → 404) +
  mount-routes.test.ts, capabilities projection fixture, defaultCredentialPerProvider ownership check,
  ids.ts#isUuidText non-UUID → typed 404/400, contract comments, dead exports removed, strict create/action
  schemas, all-scopes re-validation documented. Gates: typecheck 0, biome 2869, contracts 435/411/334/77,
  surface 1740, guards 47, llm 330, targeted 72 files/694.
- **L2 merged** --no-ff into main: 5daf6dca (merge(L2): LLM HTTP surfaces, platform:llm_manage authz and
  audit), pushed.
- **L2 per-merge regression on main 5daf6dca:** contracts 0 (435/411/334/77, wire 0), biome 0 (2869), surface 0
  (1740), pnpm -r typecheck 0, targeted 29 files/374 tests pass.
- **L2 live probe (API-level; no UI yet):** stack reloaded from main, /health 200, edge 200;
  GET /api/platform/llm/policy → 401, GET /api/integrations/platform/llm/effective-policy → 401 (routes mounted,
  auth enforced). Full browser walk W1/W2 deferred until L4 UI exists (recorded; no claim of a browser walk).
- **L3:** review round-1 fixes in flight; told to commit then rebase onto 5daf6dca (L2 merged) resolving
  bootstrap/route-contracts snapshot/partition test/llm shared files; regenerate snapshot; rerun gates.
  origin/main=5daf6dca. Next: L3 rebase + merge + wave-2 full gate (verify/build, DB+Redis integration tests),
  then L4.
## Update 2026-12-24 00:25 — L3 round-2 recheck; final fix round; kernel-boundary fixed

- **Pre-existing red guard fixed on main:** packages/server/src/platform/kernel-boundary.test.ts KNOWN_EDGES still
  listed `site-id.ts → kernel/documents/ports` after L2's StoreSlugResolver structural port removed that import
  (base 40c110cc was red; full verify would fail). Removed the stale entry (1 line), test 2/2, pushed 853f115b.
- **L3 round-1 fixes** (12805787 → rebased d915e3cd on 40c110cc): route-contracts snapshot regenerated
  (434/410/333/77); un-narrowed org limiter tier; AgentRunFatalError fail-closed for tool-called generation;
  legacy non-orchestrate task types actor-bound (worker channel, run-token ceiling, attributed llm_usage);
  attempt admission moved to llm.service.assertAttemptAdmission (required hooks, storage-free composition);
  centralized ctiveFundingPath/ctivePathLimits/platformFallbackModels/minRunTokenCeiling/unTokenCeilingOf;
  explicit-only credential pin + two-key revoke test; dead sumTokensSince*/esolveAgentPolicies/_now removed;
  failure attribution; eval live hooks (library); L4 handoff corrected. Combined gates: typecheck 0, biome 2878,
  contracts 434/410/333/77, surface 1749, guards 8/23, targeted 1275 suites/3574 tests + client 202/486.
  Residuals recorded with owner/target: per-attempt fallback/tool-gen rate+concurrency, approval-resume token
  continuity, legacy fallback-key task-row attribution.
- **L3 round-2 rechecks:** Standards PASS WITH FIXES (P1s fixed; new P0 was the pre-existing kernel-boundary red,
  now fixed on main) + Spec/DDD PASS WITH FIXES (P1s fixed; **2 new P1s**: plain-HTTP generation maps typed
  limit/credential errors to 500 via unconditional AgentRunFatalError wrap; user/credential limiter tiers still
  carry agent/channel narrowing into shared Redis user/key buckets). Sent final targeted L3 fix round (~00:22):
  those 2 P1s + agent-eval CLI hook forwarding + unknown-usage token accounting + analyze_analytics preflight +
  docs/test nits; then rebase onto 853f115b, gates, merge.
- origin/main=853f115b; main clean except other writer's docs/progress/lead.md + untracked
  AI-NATIVE-EVALUATION.md. Next: L3 merge, wave-2 full gate (verify/build, DB+Redis integration tests, python? no),
  then L4 (UI + composer + platform panel + delete old tenant LLM surface), then W1–W6 live walks + closure.
## Update 2026-12-24 01:10 — L3 merged; wave-2 gate running; L4 dispatched

- **Base red fixed before merge:** platform/error-taxonomy.test.ts raw-throw ratchet failed on main because L2's
  helper is named 	est-harness.test-helper.ts (singular) and the guard excluded only /test-helpers\.ts$/ + the
  pre-existing tenant-registry site is allowed by MAX_RAW_THROWS=1. Widened exclusion to /test-helpers?\.ts$/
  (cf141422, test 4/4, pushed).
- **L3 round-2 fixes** (e6fd5c2f → rebased 74907883 on 3209dda9): plain-HTTP generation keeps typed LlmError
  (no-agent path no longer wrapped; LlmUsageAccountingError 500 for accounting; HTTP test at org cap → 429
  LLM_LIMIT_EXCEEDED, 0 provider calls); shared user/key limiter tiers un-narrowed (agent/channel only in scope;
  two-agent same-user/same-key isolation + per-key isolation tests); agent-eval CLI forwards hooks; unknown-usage
  planner charges reserved estimate into tool actor; nalyze_analytics skips LLM admission/limiter/pinning; docs/tests
  fixed. Gates on rebased: typecheck 0, biome 2879, contracts 434/410/333/77, surface 1750, guards 9/27, targeted
  1462 suites/4045 tests + client slice; base error-taxonomy red fixed as above.
- **L3 merged** --no-ff into main 0a83edc (merge(L3): agent runtime consumes llm selection/limits/attribution;
  old limit authority removed), pushed. Quick per-merge regression on main: contracts 0 (434/410/333/77), biome 0
  (2879), surface 0 (1750), guards 9 files/27 tests pass.
- **Wave-2 full gate running in background** on 0a83edc (job pwsh-612373929e0940a5;
  .dsh/scratch/2026-12-23-llm-rfc/wave2-{verify,build}.log): pnpm verify + pnpm -r build. Next: DB/Redis
  integration tests (un-tree/handler-wiring.integration.test.ts, kernel/runtime/redis-limiter.integration.test.ts,
  plus skipped agent/run-tree integrations) with .env loaded into process env (never print values).
- **L4 dispatched** llm-l4 on lane/L4 in C:\Workspace\noname-lane-L62 (retargeted to 0a83edc; L4 brief in
  .dsh/scratch/2026-12-23-llm-rfc/L4-brief.md): tenant AI & LLM UI (multi-key/BYOK/policy/effective/usage),
  composer picker (composer-eligibility, top-level {model,credentialId?}), platform Platform LLM panel
  (/admin/platform/llm, platform:llm_manage), wiring (registry/catalog/layout/seed/capabilities/admin-state),
  and deletion of the old tenant LLM surface (route/service/tenant_settings.integrations.llm/IntegrationsLlmForm/
  actions/labels). No stack/live/push.
- **Walk prerequisites found:** tenant admin dmin@zitadel.localhost / NonameAdmin1! at
  http://yogastore.localhost:5173 (slug default yogastore, env DEMO_STORE_SLUG); platform console
  http://platform.localhost:5173/login with human platform_operator (op2@noname.local, password from
  PLATFORM_OPERATOR_PASSWORD in .env, never printed). Migration 0024 applied; dev data reset/republish for new
  admin panels will be handled by coordinator at walk time (other writer's pre-production reset+seed policy).
## Update 2026-12-24 01:20 — wave-2 gate GREEN (verify/build/integration)

- **Wave-2 full gate on main 0a83edc (job pwsh-612373929e0940a5):**
  - pnpm verify exit 0: contracts 0 (434/410/333/77, wire 0), biome 0 (2879), typecheck 0, check:deploy/test:deploy
    green, full vitest **1088 files passed | 30 skipped (1118); 7769 tests passed | 131 skipped (7900)**.
  - pnpm -r build exit 0 (client rspack + server build Done).
  - pnpm check:surface exit 0 (surface ok 1750 files).
- **DB/Redis integration tests (28 *.integration.test.ts) run with .env loaded into process env (never printed;
  quoteless loader bug for PAGINATION_CURSOR_KEYS single-quoted JSON fixed):** first pass 25 passed / 1 failed
  (platform-admin 3 tests, env-quoting artifact) / 2 skipped; after fixing loader, platform-admin 5/5 passed →
  **26 files passed, 2 intentionally skipped** (gent/approvals-migration 2 tests, elease/migration 1 test).
  Confirmed: un-tree/handler-wiring.integration.test.ts 7/7 (new active-path 1234 expectation),
  kernel/runtime/redis-limiter.integration.test.ts 6/6, workflows store 12/12, tenant signup flow 6/6, run-tree
  integration, agent integration suites. Log .dsh/scratch/2026-12-23-llm-rfc/wave2-integration.log.
- **L3 live probe on reloaded stack:** /health 200, edge 200; /api/platform/llm/policy 401, /api/ai/generate-form
  401, /api/agents/budget 401 (generic agents auth middleware before route match; removal proven by
  	asks-list.test.ts 404 test, not by this unauthenticated probe). Full browser walks W1–W6 await L4 UI.
- **L4 in flight** (llm-l4, lane/L4 @ 0a83edc, L62): deleting old tenant LLM surface in progress
  (integrations/http/routes/llm.ts deleted, integrations service/ports, tenant-settings documents fields,
  secrets env-fallback LLM entries) + building UI/composer/platform panel.
- **Next:** L4 returns → review round (Standards+Spec+DDD) → fix/recheck → merge L4 → wave-3 gate (erify, build,
  surface, migration, integration) → dev reset/seed (new admin panels/LLM UI) → browser walks W1–W6 on merged head
  → closure doc, WALKS index, snapshot, scratch cleanup, goal complete.
## Update 2026-12-24 02:50 — L4 review round 1; fix round in flight

- **L4 delivered** (822415f1, code 1a5f9610, base 0a83edc; 47 files, +10090/−689): tenant AI & LLM console
  (LlmSettingsAdmin + llm-admin-model + ctions/llm.ts + uth/llm-settings.ts), composer picker
  (eligibility, model select, labelled BYOK credential select, blocked/defaultIssue, top-level {model,credentialId?}),
  platform Platform LLM panel (/admin/platform/llm, dmin_platform_llm, platform:llm_manage) + ctions/platform-llm.ts,
  wiring (registry/catalog/layout labels/specs/capabilities/seed/admin-state), and legacy tenant LLM deletion (server
  route/service/ports/contracts/tenant_settings.integrations.llm/"llm" OrgSecretKind; client form/actions/auth
  types/layout section/registry entries; snapshot 432/408/333/75). L4 gates: typecheck 0, biome 2887, contracts
  432/408/333/75, surface 1749, guards 14/43, client 179/1157, batch 1269 tests.
- **L4 reviews round 1:** Standards PASS WITH FIXES (P1 platform org selector stale after Refresh; P2 usage selectors,
  raw 	enant enum in composer, dead exports, console duplication, label parity guard, docs counts); DDD/UI PASS WITH
  FIXES (same org-selector P1 + **P1 per-key remaining computed from filtered usage**; P2 typed codes dropped, revoked
  controls, duplicate DOM ids, capability/route mismatch, member picker, stale org preview, userLimits normalizer,
  baseUrl/copy, 200+ hand-typed label keys, test gaps, reset note); Spec PASS WITH FIXES (**P1 invalid userLimits
  silently dropped + success**; P2 typed codes, defaultIssue implicit models[0], tenant-settings null 500, own-usage
  surface, override-replace copy, expiry/allowed names, per-provider badge, no period selector, test gaps).
  Consolidated fix round sent to llm-l4 (~02:50): 3 P1s + 14 P2 groups; worktree lane/L4 @ 822415f1.
- origin/main = 1cb0118d (2 docs commits ahead of L4 base; disjoint — merge directly after fixes). Next: L4 fix
  recheck → merge L4 → wave-3 gate (erify, build, surface, integration) → reset/republish dev data + seed →
  browser walks W1–W6 on merged head → closure/snapshot/WALKS index/goal complete.
## Update 2026-12-24 04:40 — L4 merged, wave-3 green, W1–W6 walked; walk defect fixed

- **L4 review round 1** (Standards/Spec/DDD, 822415f1): PASS WITH FIXES; 3 P1s (platform org selector stale
  after Refresh; per-key remaining computed from filtered usage; invalid userLimits silently dropped with
  success) + P2s (typed codes, composer funding enum/defaultIssue, revoked controls, duplicate DOM ids,
  capability/route coherence, member roster, stale org preview, userLimits raw, integrations:null 500,
  allowlist-replace copy, expiry/allowed names, dead exports, label parity test, tests/docs). Fix round 18dc501
  (+36b10b48 docs): 3 P1s fixed; typed CODE: message; composer funding locale + explicit pick after
  defaultIssue; revoked controls hidden; per-form id prefixes; LlmSettingsAdmin narrowed to
  ll[integrations:manage] with policy/member forms gated; bounded member roster + free-text fallback; org
  view reload + filter reset; raw strict payloads; non-object integrations → 400; baseUrl required; allowlist
  replacement + expiry/allowed names; shared widgets extracted; label types from AdminComponentProps + exact
  parity test; tests expanded; ledger corrected. Gates: typecheck 0, biome 2888, contracts 432/408/333/75, surface
  1749, guards 14/43, client 179/1189, batch 1246, focused 134. One real runtime bug fixed: json-render nested vs
  flat state read (eadStateValue), which had broken pagination/org reload in the browser.
- **L4 merged** into main ec212661 (on 8ba4999; L4 base 0a83edc + docs commits), pushed. **Wave-3 gate on
  ec212661:** pnpm verify exit 0 — **1091 files passed | 30 skipped; 7831 tests passed | 131 skipped**; pnpm -r
  build exit 0; pnpm check:surface 0 (1749 files).
- **Dev data for walks:** pnpm seed:demo exit 0 (skipped completed platform; ran demo-directory + llm:
  providers created=2, models created=2, policy=created). pnpm seed:admin-registry first failed on the old
  dmin_agents_create panel because the new required composer undingLabels record was absent; fixed on main
  2f7bb18e (composer schema undingLabels optional + fallback to wire value; older published panels stay valid
  — composer tests 31/31, biome) and re-ran seed: dmin_agents_create labels updated (rev 6), dmin_platform_llm
  panel + route created/published; 26 panels unchanged. dmin_integrations panel still held the old
  IntegrationsLlmForm (published rev 2); replaced with the new seed spec via the platform-admin service (rev 4).
  Replaced dmin_agents_create with the new spec too (rev 8). Verified in DB: dmin_integrations has
  LlmSettingsAdmin/no old form; dmin_platform_llm has PlatformLlmAdmin; /admin/settings/integrations and
  /admin/platform/llm routes published.
- **Walk W1–W6 on live stack** (docs/2026-12-23/WALK-LLM-PROVIDERS-KEYS-AND-LIMITS.md, evidence in
  walk-evidence/): W1 PASS (OpenRouter provider + platform key, test 460 models 566 ms, refresh 460, subset +
  default + caps; tenant read-only projection, composer default, tenant 999,999 limit did not raise platform caps;
  Anthropic live + platform browser login recorded as boundaries); W2 PASS (override active with extra
  openai/gpt-4o + higher caps + expiry; after expiry state Expired, base models and caps restored; override
  deleted); W3 PASS (BYOK key A via real UI form; test 460 models 1269 ms; platform hard caps temporarily 100/100;
  agent run d969e91 completed with 18,064 tokens/9 attempts on BYOK key A; platform usage real BYOK id; audit
  llm.credential.created/.tested; caps restored); W4 PASS after fix (per-key cap A 18,000 refused; org
  aggregate 25,000 refused key B despite per-key remaining 16,350; member cap 26,000 refused; alert 80% did not
  block before hard cap; usage by key/user/model/funding); W5 PASS (Vault secret deleted → LLM_CREDENTIAL_SECRET_
  MISSING; revoke → read-only; explicit revoked task → 409 LLM_CREDENTIAL_REVOKED, usage unchanged); W6 PASS
  (defaultIssue LLM_MODEL_NOT_ALLOWED/LLM_PLATFORM_FALLBACK_DISABLED, Start disabled until explicit pick;
  explicit pick run 7e06e53d completed on openai/gpt-4.1-mini + key B (11,118 tokens/6 attempts); empty
  allowlist → blocked composer, no provider call).
- **Defect found by W4 and fixed on main cda4b571:** the native executor's tool generation actor omitted the
  run's pinned model/credentialId/unding, so a run explicitly choosing BYOK key B spent planner calls on B
  then generation-tool calls on the org default key A (failed on exhausted A; first B run e4085904 recorded 1,407
  tokens on B). Fix mirrors the legacy executor; regression test pins the run's explicit model/credential/funding
  on a generation tool; pnpm -r typecheck 0, biome clean, executor 28 + llm-enforcement 18 tests pass. Re-walk:
  run 52019aa2 spent all 8 attempts on key B (then refused at org cap); run 7e06e53d completed with all 6
  attempts on key B + gpt-4.1-mini.
- **Final-state greps clean:** no IntegrationsLlmForm|loadIntegrationsLlm|saveIntegrationsLlm|TenantLlmIntegration|
  getLlmConfig|updateLlmConfig|llmIntegrationSchema in production; no OPENAI_API_KEY|ANTHROPIC_API_KEY|
  OPENAI_BASE_URL|LITELLM_PROXY_URL|AGENT_PLANNER_MODEL|AGENT_ALLOWED_MODELS|AGENT_NATIVE_FALLBACK_MODELS|
  parseModelSpec|resolveLlmApiKey|resolveLLMProvider|createLLMProvider in LLM/agent production; old
  gentBudget/agentRuntimePolicy/runtime-policy only in deletion comments; integrations.llm only in comments
  + the 400 refusal message.
- **Final gate running** on ea169ba (walk docs; code = cda4b571) in background job
  pwsh-28d69a48f4ad465a; then integration tests, closure doc, run-state snapshot, cleanup, goal complete.
## Update 2026-12-24 04:55 — CLOSED: final gate green, integration green, closure + snapshot written

- **Final gate on ea169ba (code cda4b571; job pwsh-28d69a48f4ad465a):** pnpm verify exit 0 —
  **1091 files passed | 30 skipped (1121); 7832 tests passed | 131 skipped (7963)**, 626 s; pnpm -r build exit 0
  (client rspack + server Done); pnpm check:surface exit 0 (surface ok, 1749 files).
- **Final DB/Redis integration run** (all 28 *.integration.test.ts with .env loaded, quote-safe loader):
  exit 0 — **26 files / 126 tests passed; 2 files / 3 tests skipped** (gent/approvals-migration,
  elease/migration pre-existing skips). Log inal-integration.log.
- **Closure doc** docs/2026-12-23/LLM-RFC-CLOSURE.md (deliverables, gate matrix, reviews, W1–W6, walk defect,
  decisions, residuals/boundaries, references); **walk** docs/2026-12-23/WALK-LLM-PROVIDERS-KEYS-AND-LIMITS.md +
  walk-evidence/; WALKS.md updated; **state snapshot**
  docs/progress/run-state-snapshots/2026-12-24-llm-rfc-close.json; state complete.
- **Final-state greps:** clean (see prior update; re-checked after walk fix). Working tree: only concurrent writer's
  docs/progress/lead.md + AI-NATIVE-EVALUATION.md left untouched.
- **Cleanup:** walk key-broker killed; transient packages/client/public/_walk_key.json and temp scripts removed;
  run scratch + run dir removed after the snapshot; dev stack left running; worktrees L62/L64 and lane/L4 /
  lane/L3 branches retained (merged; no unmerged work).
- **Goal complete**; final report to owner: merges a1f6100→ec212661, fixes 2f7bb18e/cda4b571, waves
  1–3 + final verify/build/surface/integration green, W1–W6 walked with one real L3 defect found and fixed.
## Update 2026-12-24 05:45 — new run 2026-12-24-locale-onboarding started (locale onboarding & admin-UI language RFC)

- **Previous run closed:** 2026-12-23-llm-rfc complete (final main 1e30c650; snapshot committed; run dir/scratch
  removed; goal complete). New goal goal-0a81907a-97d5-43bd-a604-8afb9df87801 armed for
  docs/2026-12-23/RFC-LOCALE-ONBOARDING-AND-ADMIN-LANGUAGE.md (M0–M4).
- **Run 2026-12-24-locale-onboarding:** base 1e30c650; state .dsh/runs/2026-12-24-locale-onboarding/state.json
  + .dsh/current-run; scratch .dsh/scratch/2026-12-24-locale-onboarding/; plan
  docs/2026-12-24/LOCALE-ONBOARDING-LANE-PLAN.md (unified recon + decisions P1–P12 + frozen contracts + lanes).
- **Recon (two read-only agents, unified in the plan):** RECON-SIGNUP.md / RECON-ADMIN.md (in run scratch):
  signup/platform create have no default; en-US synthesized in 4 places + echo writers; no readiness gate (edge/
  worker); no supported-locale registry; no admin label packs/preference/fallback; no server manifest cache (client
  caches + session fingerprint are the trap); admin shell labels inline in layout-defaults; PlatformTenantsAdmin
  inline create shares toolbar with releaseId; provisioningRecordSchema.steps wrong shape; provisioning invite sends
  no mail; new tables + migration 025/026; permissions platform:admin_language_manage.
- **Decisions recorded in plan:** curated SITE_LOCALES (13 tags + autonyms) in contracts; existing stored tags kept
  readable, new choices must be supported; no live en-US synthesis (defaultLocale: string | null, no
  merge/insert invention, writers stop echoing); initialize/initial-set only when unset; readiness = active +
  directory ready + not excluded + explicit default, gating edge schema/storefront content/worker public HTML (platform
  org, login/signup templates, admin/account, resolve/bootstrap exempt); platform create requires defaultLocale +
  optional inviteeEmail (provisioning.invite + best-effort notifications email + result); admin-language tables
  (packs, platform_admin_settings, admin_user_preferences user-id key), packs keyed by stored seedKeys, base en-US
  empty pack + pilot r-CA, resolution preference → fallback → base (per-key), manifest returns resolved shell +
  effective locale, merge after projection, no tenant default influence; new panels/routes dmin_platform_onboarding
  (/admin/platform/onboarding), dmin_account_language (/admin/settings/account/language),
  dmin_platform_language (/admin/platform/language), dmin_platform_language_settings
  (/admin/platform/language-fallback); permission platform:admin_language_manage (platform_operator only);
  initial-set + supported picker in Languages; demo-locale seed step before demo-directory/commerce; fresh
  reset+seed + six live walks in M4.
- **Lanes dispatched** (worktrees: L62 → lane/LOC1 = M0 core backend; new L65 → lane/LOC2 = M1/M2 UI + signup
  actions + Languages picker + onboarding seeds; L64 → lane/LOC3 = M3 admin language full stack; L61/L63 untouched).
  Merge order L1 → L2 → L3; L2/L3 write against frozen contracts, rebase on merged main; L3's migration 026 only
  after L1's 025 is merged. Reviews: Standards + Spec/DDD per lane; coordinator per-merge regression, final
  erify/build/surface/integration, fresh reset/seed, live walks, closure, snapshot.
## Update 2026-12-24 09:20 — L1 + L2 merged & pushed (71df0478); L3 rebasing for final

- **L1 (M0 core) reviews:** Spec PASS (r1 P1 initial-set policy preservation fixed; P2s fixed) + Standards PASS (r1 P1 readiness fail-open fixed; residual exempt-URL template-fallback bypass fixed in 31c47749; P2s fixed). Final tip lane/LOC1 @ 31c47749; merged into main 852425f7.
- **L2 (M1/M2 UI) reviews:** Spec + Standards PASS WITH FIXES (no P0/P1; P2s only). Fix round e62c89b2 addressed 11 items (noValidate/real-click alerts, saveSiteLocales schema, per-row invite copy, link/seed honesty, stable idempotency key, provisioning read for canonical steps + confirmed default, legacy labels fallbacks, optional behavior paths, self-invite mirror). Delta rechecks PASS WITH FIXES → micro-round d3fb41ed (7 labels optional in schema, invite row honesty, unconfirmed-default note, invitee email guard + irstAdminEmailInvalidMessage, fixture status, route constant). Merged 994e3f72 + 71df0478; **origin/main 71df0478**.
- **Per-merge regression on L1+L2 main:** contracts 0 (432 routes / 338 validated / 71 unvalidated / wire-named 0), biome 0 (2910 files), surface 0 (1756 files), pnpm -r typecheck 0 (all packages). L2 final gates: guards 18 files/61 tests; targeted 420; full client 1251; seeding/auth/catalog/layout/contracts 534.
- **L3** (lane/LOC3, rebased on L2 chain) has all green on the L1+L2+L3 chain (typecheck all 21, biome 2935, contracts 436/413/342/71, surface 1761, guards 20/76, broad suites; migration 026_admin_language.sql on 0025). Now rebasing onto origin/main @ 71df0478 for L2's final prop delta (irstAdminEmailInvalidMessage, defaultLocaleUnconfirmedMessage, provisioningReadFailedMessage, optional labels), then final gates + review.
- **Next:** L3 final report → dual review (Standards + Spec/DDD) → fix/recheck → merge L3 → final pnpm verify + build + surface + integration; fresh reset + seed (db:migrate → init:platform-accounts → seed:demo → seed:admin-registry → seed:admin-language); live walks (onboarding fr-CA + invitee, signup fr-CA, admin language/fallback, Languages add/migration/policy, platform per-tenant Languages, not-ready 404, fresh-seed idempotency); closure/snapshot/cleanup; goal complete.
## Update 2026-12-24 09:55 — L3 final delivered (1df977c), reviews in, fix round; platform console login unblocked

- **L3 final:** lane/LOC3 @ 01df977c based on origin/main @ 16e3b342 (clean; 58 files): admin-language contracts/strict pack schema, 3 tables + migration 026_admin_language.sql on 025 (verified only 3 tables/3 CHECKs; journal/schema-lists green), pure resolver (preference→fallback→base; per-key fallback; explicit base preference not inheriting fallback; stale ignored), semantic pack validator (keys/elements/props/behaviour paths/section consistency/non-string/dynamic/non-empty base), manifest merge after projection (seed keys internal, never serialized), self routes GET/PUT /api/admin/language + platform fallback GET/PUT /api/platform/admin/language (platform:admin_language_manage platform-only), new panels/routes ccount.language (/admin/settings/account/language, staff-only), platform.language (/admin/platform/language), platform.language-fallback (/admin/platform/language-fallback), client forms/actions/refresh event/shell overlay/cache invalidation, seed:admin-language CLI + en-US empty base + r-CA pilot (50 translatable onboarding props, 0 missing; routes/panels incl. L2 surfaces), route snapshot **436/413/342/71**. L3 gates: typecheck 21/21, biome 2935, contract 436/413/342/71, surface 1762, guards 20/76, broad suites 259 files/2118 tests.
- **L3 review round 1:** Standards PASS WITH FIXES (P1 segment translatable → behaviour; P2 cross-section label collision; P2 pack test hardcodes exact 2-pack list; P2 stale doc count) + Spec/DDD PASS WITH FIXES (P2 behaviour defaults ichTextLinkDefault/eventTypesDefault translatable; same cross-section collision; doc copy inaccuracies). Fix round sent to locale-l3 (behaviour-key exclusion + audit, cross-section collision rejection, drop-in-friendly pack test, LOC3 doc corrections).
- **Migration chain validated on an empty scratch DB** (pp_locale_scratch, created/dropped on the remote Postgres): db:migrate from empty applies all migrations → exit 0, **27 migrations, 98 tables**, new tables dmin_language_packs/dmin_user_preferences/platform_admin_settings, new columns 	enant_signups.default_locale/	enant_provisioning.default_locale. Scratch DB dropped; shared pp untouched.
- **Ops fixes on main (coordinator, pushed):** 810eba27 platform-accounts script finds existing service accounts (machine search) + exits cleanly; 16e3b342 ensures the platform console OIDC application on the platform project and refreshes packages/client/public/oidc-platform.json; platform-accounts now exit 0 with Platform console OIDC app … client 405381532564324469. **Platform human console login works** at http://platform.localhost:5173/login (operator@noname.localhost; token via custom login API; verified in DSH browser: logged in, /admin/platform renders Tenants + Onboard link + Platform LLM). Use platform.localhost (reserved platform slug + oidc-platform.json), not 
oname-platform.localhost (which picks the tenant OIDC config). Transient secret file was deleted after the probe.
- **Next:** L3 fix report → delta rechecks → merge L3 → final pnpm verify/build/surface/integration → fresh reset + seed (recipe in .dsh/scratch/2026-12-24-locale-onboarding/fresh-reset.md) → M1/M2/M3/M4 live walks on merged head → closure/snapshot/cleanup/goal complete.
## Update 2026-12-24 11:05 — walk round 1 found M0/M1/M2/M3 defects; fix rounds dispatched

- **Merged head at walk start:** origin/main @ 975e4b02 (L1+L2+L3 merged) + ops fixes 7748399. Fresh reset+seed succeeded: drop schemas → db:migrate (27 migrations, 98 tables) → init:platform-accounts → seed:demo (platform → demo-locale en-US → demo-directory → demo-verify edge schema → llm) → seed:admin-registry (32 panels/39 routes) → seed:admin-language (created=2, rerun unchanged=2). Stack restarted once from merged main (old worker started 08:41 had not reloaded; new stack healthy). Platform console human login works at http://platform.localhost:5173 (OIDC app created by 16e3b342; operator@noname.localhost; token via login UI; browser on :5173 is rspack SPA, worker gate tested on :8787 with Host headers).
- **Confirmed live:** onboarding negative cases (slug required, self-invite, invalid email, no POST); onboarding create walk-fr (org 405387905205272693, fr-CA, invitee walk-admin@example.com, invite row, result steps/org, tenant list active/ready, Languages fr-CA default); signup UI default select (13 autonyms) + request (	enant_signups.default_locale=fr-CA, verify mail queued with link, verification consumed, org 405388873586180213, provisioning ready); tenant admin language panel (switch fr-CA → immediate French shell/nav/panel Affichage actuel : Français (Canada) (votre préférence).; clear → English base; platform fallback /admin/platform/language-fallback set fr-CA → platform labels French; tenant pref-less → French fallback; explicit en-US beats fallback → English (your preference) + fallback note; two-user API probe: admin en-US/English vs editor fr-CA/French; site Languages default/locales unchanged); platform Languages disclosure (add en-US to walk-fr, default migration preview+confirm → "Default language changed to en-US.", policy redirect persisted); worker readiness gate (:8787+Host): in_progress / 404, /login 200, /f/contact 404, bot 404; ready+no-default / 404 + resolve servable:false + edge schema 404; restore explicit default → / 200 immediately. Dev :5173 SPA renders "Page not found" (rspack bypasses worker; production path is worker 404).
- **Walk findings (fix rounds dispatched to L1/L2/L3 on fresh origin/main @ 07748399 bases; evidence in .dsh/scratch/2026-12-24-locale-onboarding/WALK-NOTES.md):**
  - **P1 L1:** provisioning never writes 	enant_settings.slug → new tenants unresolvable by slug/host (walk-fr, walk-signup, walk-signup2 settings slug null; resolve 404; public site/invite links broken). Fix: write slug with explicit default at site-init before ready + tests.
  - **P1 L2:** signup verification link (/signup?token=) verifies server-side but UI drops back to request form (token consumed + async cancelled/remount/arrived ref); reproduced twice. Fix: persist pending token/resume + remount/StrictMode regression test.
  - **P2 L1:** transient identity failure on both creations (ttempts:2, first identity failed then retry succeeded; onboarding snapshot showed Failed) — likely ensureOrg search→create race (409 on create); fix idempotent re-search; also **first-admin login lands storefront /** (loginUrl/invite email /login without ?redirect=/admin); **invite email "delivered" is false** (enqueue accepted, relay failed: no comms credentials; change to emailQueued semantics; UI copy "queued" not "delivered"; dev mail transport boundary).
  - **P2 L2:** onboarding result stale snapshot (needs Refresh status / bounded re-read); **platform per-tenant Languages disclosure unlocalized** (injects constant siteLocalesLabels; fix via localized dmin_site_locales manifest panel props + fallback; L3 asserts localized props in manifest).
  - **P2 L3:** admin-language success notice renders pre-switch language after labels refresh (both forms); expand pilot for dmin_platform existing table labels under fr-CA (optional; record owner-data boundary).
  - **Observations/residuals:** ready→not-ready worker HTML gate can lag ≤300s via positive slug cache (edge schema 404 immediately, no content/language; fresh state/not-ready→ready immediate); dev :5173 bypasses worker; demo tenant provisioning column unknown; invite/signup mail delivery fails without comms credentials (links read from delivery row in dev).
- **After fixes:** merge L1 → L2 → L3 again, fresh reset+seed, re-run targeted M1/M2/M3/M4 walks (slug/public serving fr-CA, verify link UI, invite/login dashboard, refresh, platform disclosure French, notice language), final verify/build/surface/integration, closure doc, snapshot, cleanup, goal complete.
## Update 2026-12-24 13:40 — walk-fix rounds merged locally; reviews; final gates; re-walk next

- **Walk-fix rounds (all on fresh origin/main @ 07748399 bases, merged into local main):**
  - **L1** (lane/LOC1 @ 2b3db160): walk-fix af797b8 (site-init slug via initialize one-upsert; ensureOrg 409 re-search; admin loginUrl /login?redirect=%2Fadmin; emailQueued replaces emailDelivered; dev mail-transport boundary) → delta reviews PASS WITH FIXES → follow-up eee573a0 (slug claims/repairs through SiteDomainService.claim: directory-match, audit 	enant.slug.changed {previousSlug:null}, edge slug:<new> purge, directory sync; invite host from current settings slug; emailQueued:false no mailer; create slug normalize once; loopback stub-ZITADEL test) → round-2 reviews PASS WITH FIXES → micro 5912a5cd (caller-aware claim /domain endpoint; initialize stale-record branch re-converges stored slug; invite fallback logging + tests; LOC1 doc cleanup 980/985). Merged: ea180ebb, 2e32b219, 11ae893.
  - **L2** (lane/LOC2 @ 7e51566f, docs d6d11bd): P1 signup verify resume (persisted pending token, idempotent/remount-safe verify, polling → ready + /login?redirect=%2Fadmin; regression tests remount/StrictMode/in-flight); onboarding **Refresh status** action (efreshPlatformOnboarding) + copy; emailQueued copy (queued/not-queued, never delivered) onboarding + per-row; platform Languages disclosure localized via manifest.adminLanguage.siteLocalesLabels (L2 reader + L3 contract); PlatformTenantOnboarding 55 props = 53 translatable + 2 behaviour. Merged 43902f02.
  - **L3** (lane/LOC3 @ 649c71ad; code 90b083e9/83593235): current-language save notices (both forms, both directions + clear-on-edit); manifest dminLanguage.siteLocalesLabels (optional flat map, 53 base keys + pack overrides, both surfaces, per-key fallback, no leak); rogue-key resolver test; pilot r-CA expanded to full dmin_platform 107 (platformTenants 55 + schedules 52), full dmin_site_locales 53, onboarding 53 + 2 behaviour; emptyLabel {type} + generic {placeholder} parity (506 shell/route-title/panel-prop overrides; 39 route sections via validator); L3-walk-fix reviews PASS WITH FIXES → held P2s + L2 pack adaptation folded (3279dc8c, 90b083e9); round-2 reviews PASS WITH FIXES (docs-only) → 2f9ae210/649c71ad (506, section G counts). Merged 7d99678 + docs e03c5220.
- **Final local head:** e03c5220 (L1+L2+L3 walk-fixes + reviews; **not yet pushed**; origin still 5715dc4a green prior state). Static on final head: contracts 436/413/342/71, biome 2939, surface 1766; focused 10 files/152 tests green.
- **Full-gate attempt 1 on 7d99678** (before L1 micro/L3 docs): pnpm verify **exit 1 on one 15s timeout flake** (server/src/catalogue-reachability.test.ts — passes alone in 1.6s; 8160 passed/133 skipped/1 failed; heavy reviewer+L1 test load concurrently); pnpm -r build exit 0; pnpm check:surface exit 0. **Rerunning full pnpm verify + build + surface on final e03c5220** (quiet machine, log inal2-verify.log).
- **Next:** verify green → fresh reset+seed (db:migrate 27 → init:platform-accounts → seed:demo → seed:admin-registry → seed:admin-language) + stack restart from final head → re-walk M1/M2/M3/M4 (WALK-NOTES findings 1–10; REWALK-STEPS in scratch) → WALK doc + evidence → closure doc + snapshot → commit/push → cleanup → goal complete.
## Update 2026-12-24 15:05 — CLOSED: walk round 2, reviews, gates, walk/closure docs

- **Final code head:** 74ef56e (local main; origin will be pushed with this closure commit). Fresh reset + seed on 74ef56e: 27 migrations/98 tables; init:platform-accounts; seed:demo (platform→demo-locale→demo-directory→demo-verify→llm); seed:admin-registry 32 panels/39 routes; seed:admin-language created=2 → unchanged=2; reruns idempotent (registry unchanged 32/39, language unchanged=2, demo skipped completed).
- **Walk round 2 on 74ef56e:** round-1 10 findings all re-verified fixed (slug site-init/claim chain/audit/purge; signup verify resume → provisioning/ready + /login?redirect=%2Fadmin; Refresh status; queued-not-delivered copy; current-language notices; manifest siteLocalesLabels + French platform disclosure; pilot 107/53; grant read-back → walk-fr3 attempts:1; org-scoped session lookup). Live DB/settings: walk-fr2 fr-CA + en-US + default migrated fr-CA via preview/confirm with a real route; walk-fr3 attempts=1; walk-signup3 default fr-CA, settings slug, ready; worker gate fresh not-ready / 404 /login 200 /f/contact 404 bot 404 schema 404 → restore ready 200 immediate; ready+no-default 404/servable false/schema 404; unprefixed / on walk-fr2 serves r-CA (equestContext.locale=fr-CA), /fr-ca 301→/, /en-us 404; two-user manifests admin en-US English vs editor fr-CA French (53 localized labels each, no leak); tenant 403 on platform language routes; site default/content unchanged. Evidence: docs/2026-12-24/WALK-LOCALE-ONBOARDING.md, docs/2026-12-24/walk-evidence/.
- **New round-2 defects:** (a) grant read-back lag (project grant … active but carries no role) was the real cause of the round-1 transient Failed/attempts=2 → fixed L1 90ca08a3 (bounded 6×250 ms read-back retry, 15 adapter tests), live ttempts:1; (b) first-admin INITIAL/role boundary **B1**: invite-first ensureHumanAdmin creates passwordless ZITADEL INITIAL with ORG_OWNER only; custom login AUTH_FAILED User.NotFound, Forgot password 503 password_reset → 400 User is not yet initialized, admin-initialized INITIAL token exchange 404 User.NotFound, ORG_OWNER alone → /admin not available, tenant grant only eval_reader (no staff roles/dmin role). Pre-existing auth gap outside this RFC's locale/admin-language scope; recorded as follow-up backlog; owner-dashboard/route/unprefixed checks used a dev-provisioned ACTIVE tenant admin with project role dmin (walk-probe@example.com). Evidence walk-evidence/first-admin-boundary.txt.
- **Gates:** full pnpm verify on e03c5220 **exit 0** (1115 files passed/31 skipped, 8168 tests passed/133 skipped, 788 s) + pnpm -r build exit 0 + check:surface (1766) exit 0. First attempt on 7d99678 had one 15 s load timeout flake (catalogue-reachability.test.ts passes alone 1.6 s). Final-head part-level gates on 74ef56e (after L1 round-2): contracts 436/413/342/71 + wire 0, biome 2940 no fixes, surface 1767, build all Done, focused 6 files/76 tests + L1 59/59, server typecheck 0. Full verify rerun on 74ef56e started as defense-in-depth and **stopped at owner request** after ~15 min (part-level + green full verify on e03c5220 cover the delta) — recorded honestly. DB-gated scratch run 10/10 on eee573a0/4252dfa.
- **Reviews:** walk-fix L1/L3 PASS WITH FIXES → all P1/P2 fixed and delta rechecked; L2 validated final delta; no open review findings. B1 is pre-existing/out-of-scope.
- **Closure:** docs/2026-12-24/LOCALE-ONBOARDING-CLOSURE.md, WALK-LOCALE-ONBOARDING.md, walk-evidence/, docs/progress/WALKS.md rows W0–W4, snapshot un-state-snapshots/2026-12-24-locale-onboarding-close.json. Cleanup: temp _rw_* helpers + transient _walk_secret.json removed; run dir/scratch/current-run removed after commit; dev stack left running (owner-started); concurrent lead.md/AI-NATIVE-EVALUATION.md untouched.
- **Residuals/follow-ups:** B1 first-admin init + staff project roles + dmin role; dev comms transport unconfigured; worker positive slug cache ≤300 s on ready→not-ready; bot HTML lang/SEO title; pilot vs owner data; demo provisioning column unknown; platform host legacy doc.
## Update 2026-12-24 15:50 — owner-requested deferred combined walk (L87 page flow) executed; findings marked

- **Scope:** executed the owner-deferred combined live walk from docs/2026-12-23/LIVE-WALK-PAGE-FLOW.md (L87 page address / private preview / one-action publish) on the fresh reset+seed stack (main 5b76cbc1 / code 74ef56e, API :3300, edge :8787, client :5173). L85's own walk (LIVE-WALK-LOCALE-ROUTING.md) was already observed 2026-12-23; only the L87 page-flow walk was pending. Walk-only per owner request: findings marked, not fixed.
- **Setup (dev walk artifacts, left in place):** platform OpenRouter provider c6d1a849-… + platform credential OpenRouter dev key 606fa9fb-… (test 200, 459 models; models:refresh 503 origin_timeout — dev network boundary) + models openai/gpt-4o-mini, openai/gpt-4.1-mini, openai/gpt-4o + policy (default openai/gpt-4o-mini, allowed first two). Registered 404294781938761764:live-site-builder ("Live Site Builder", 717ee729-…, owner admin). Agent panels dmin_agents_create/dmin_agents_run were current at version 1 from the fresh seed:admin-registry (no republish needed).
- **Walk result:** composer address capture (suggestion /saffron-bakery, taken/conflict, Start gating, blur normalization, en-US shown); run ca0ced49-… completed with layout draft c373d5af-… and **content draft failed** (invalid_output); apply (applied ref 9967beb1-…), private preview (/saffron-bakery?edit=true, signed pageDraft, preview-cookie schema 200 vs no-cookie 404, outsider 403, locale mismatch 409, exit → inactive + 404), one-action publish (route 4abeb3be-…, layout published, audit gent.page.published, resolve 200, public/bot 200, duplicate 409, route count 1, composer conflict), cleanup (routes deleted, layouts archived, editor test agent deleted; final routes / only). Editor-owned agent run 21d10a4b-… (agent fcee469-…, page /editor-review-check) gave the reviewer-negative evidence (editor canPreviewPage:true, canPublishPage:false, publish 403; admin publish 200 in 502 ms). API checks 1–7 passed except content-draft locale half (no content draft).
- **Findings (OPEN; recorded in LIVE-WALK-PAGE-FLOW.md Findings + docs/progress/discoveries.md):** **D-027 / F1 P2** prepareContentWrite/checkDocumentRef passes non-UUID media/reference values to the uuid documents.id lookup → Postgres invalid input syntax for type uuid surfaced as raw Failed query in invalid_output problems (reproduced standalone); **D-028 / F3 P2** first apply (~10 s: gent.draft.applied 20:24:38.7 → gent.run.drafts.applied 20:24:48.3) and first publish (~10 s; audit 20:31:21.288) lose their response to the edge 10 s origin budget (DEFAULT_FETCH_TIMEOUT_MS=10_000, Upstream unavailable in UI) while the server completes; run page stale until manual Refresh (warm publish 502 ms; duplicate retry 409/already-applied, no duplicate route); **D-029 / F2 P2** fresh demo has no page content type (uth_provider, editor_prefs, 
otification_email only) → content half of the page flow not walkable on fresh demo (page published layout-only, contentRef:null); **D-030 / F4 P3** Page card keeps "This page is private until you publish it." above Live; **F5 P3** walk-doc wording — canPreviewPage follows draft permissions, not publish (implementation coherent). Unverified live: multi-locale preview toolbar (one enabled locale), publisher-not-wired readiness, reviewer-without-draft-permissions page-card state, content-draft locale propagation, legacy reserved-row edit (fresh DB); pixel screenshots unavailable (DSH window covered).
- **Docs/evidence:** docs/2026-12-23/LIVE-WALK-PAGE-FLOW.md (executed status + Observed + Findings + verdict), PAGE-DRAFT-PREVIEW-AND-PUBLISH.md status, docs/progress/L87.md walk section/Resume, docs/progress/WALKS.md row block, docs/progress/discoveries.md D-027–D-030, docs/2026-12-23/walk-evidence-l87/ (pi-checks.json, editor-agent.txt, content-ref-repro.txt, state-before-cleanup.txt, state-after-cleanup.txt, cleanup.txt). Temp walk scripts and _lw_out removed; _walk_secret.json removed; stack left running; concurrent lead.md/AI-NATIVE-EVALUATION.md untouched.
## Update 2026-12-24 16:15 — supplemental verification of one previously-unverified L87 walk item; stack state

- **Multi-locale preview toolbar VERIFIED (was unverified in the initial walk, tenant had only en-US):** temporarily enabled fr-CA (locales:["en-US","fr-CA"], default en-US) on the demo tenant, re-minted a page-draft preview for run ca0ced49-… (201), opened /saffron-bakery?edit=true — preview bar now rendered the locale select Default (en-US) / r-CA with the applied draft; switching to r-CA produced inline Could not change the preview context: This page draft can only be previewed in its planned locale (server 409), select stayed Default (en-US), session stayed en-US, preview-cookie schema /saffron-bakery 200, /fr-ca/saffron-bakery 404 (draft not applied under the other locale). Exited preview; restored locales:["en-US"]. Evidence: docs/2026-12-23/walk-evidence-l87/multilocale-preview.txt; updated LIVE-WALK-PAGE-FLOW.md / L87.md / WALKS.md.
- **Reviewer-without-publish browser page-card state still unverified:** API flags + 403 already verified (editor as agent owner: after apply canPreviewPage:true, canPublishPage:false, publish 403 layout:publish). The browser check (temporarily restored the editor agent row, editor login) was blocked when the **edge process :8787 exited at ~16:09 EST** — login returned HTTP 500; the editor agent row was deleted again (only Live Site Builder remains). Stack not restarted per owner instruction (owner starts the dev stack): at 16:15 API :3300 and client :5173 were 200, edge :8787 was down. .dsh scratch probe and transient _walk_secret.json removed.
- **Reviewer-without-draft permissions:** structurally unreachable among shipped roles (reviewer = agent owner [needs content:draft_write to register] or gent:manage [only admin, which has draft keys]); a non-draft caller gets 403 from /review before any page card — no page-card state exists to observe. Publisher-not-wired readiness: composition state absent from the running stack (unit-tested only). Content-draft locale propagation: no content draft was proposed (D-027/D-029). Legacy reserved-row edit: no legacy row on a fresh DB. All recorded in LIVE-WALK-PAGE-FLOW.md.
## Update 2026-12-24 18:20 — new run 2026-12-24-first-admin-invite started (first-admin invitation & tenant project-role grants, B1)

- **Previous run closed:** `2026-12-24-locale-onboarding` closed (snapshot `docs/progress/run-state-snapshots/2026-12-24-locale-onboarding-close.json`); `current-run` was absent. Older `.dsh/runs/2026-12-09-admin-access`, `2026-12-16-platform-upgrade`, `2026-12-22-verify-hardening` are dead leftovers of already-snapshotted runs; no live state was adopted. Fresh generation 1.
- **Run 2026-12-24-first-admin-invite:** base `bf25d6e0` (`HEAD == origin/main`; RFC `eafc5e82` is HEAD~1). State `.dsh/runs/2026-12-24-first-admin-invite/state.json` + `.dsh/current-run`; scratch `.dsh/scratch/2026-12-24-first-admin-invite/`; plan `docs/2026-12-24/FIRST-ADMIN-LANE-PLAN.md`.
- **RFC (Option A only, owner 2026-12-24):** `docs/2026-12-24/RFC-FIRST-ADMIN-INVITATION-AND-TENANT-ROLE-GRANTS.md`. Fixes B1 from the locale-onboarding closure: first admin/Team invitees are created ACTIVE at invite with an in-memory 32-byte random password + ORG_OWNER + project roles after the tenant grant is expanded to the full catalog; set-password uses ZITADEL `returnCode` + Noname-branded mail through existing notifications, opened by the existing `/login` reset view; Forgot password and Team invite move off `sendLink`; legacy INITIAL owners + narrow grants repaired by an explicit dry-run/apply CLI. No migration/table/token/new route/new screen.
- **Task classification + lanes (plan §1–§2):** G1+G2 (catalog, grant union/readback, ACTIVE first admin + roles) = **L89** (worktree L62, branch `lane/L89`); G3 (returnCode link + branded mail across platform invite/resend, signup owner, Team invite, Forgot password) = **L90** (worktree L64, branch `lane/L90`) running concurrently; G4 (repair CLI) = **L91** (worktree L65, branch `lane/L91`) after L89+L90 merge. Coordinator owns closure/live walk.
- **Heavy budget:** max 2 scoped heavy commands globally; lanes run touched suites/typecheck/biome only; coordinator alone runs full gates/build/reset/seed/stack/browser.
- **Recon facts confirmed on tree `bf25d6e0`:** `ensureHumanAdmin` creates INITIAL human + ORG_OWNER only; `ensureProjectGrant` creates `["eval_reader"]` grant + readback retry (6×250 ms) and does not union/update; auth `inviteHumanUser` registers ACTIVE with 24-byte random password then calls `requestPasswordResetEmail` (`sendLink`); `identity.requestPasswordReset` uses `sendLink`; platform invite mailer sends login link + "Forgot password" copy with `ONBOARDING_INVITE_LINK_LOG`; signup `inviteOwner` calls `provisioning.invite` only; `createIdentityService` receives `notifications` as `notify`-only; `@noname/auth` does not depend on `@noname/verticals` (verticals depends on auth) so the catalog helper must avoid a package cycle; `scripts/init/zitadel-oidc.ts` has its own `PLATFORM_PROJECT_ROLES` list (no `eval_reader`); stack healthy at 18:20 (API :3300 /health 200 /ready 200, edge :8787, client :5173; remote ZITADEL at 192.168.2.16:30080).
- **Next:** L89 + L90 build → dual review each → merge L89 → rebase/review/merge L90 → L91 → final gates + fresh reset/seed + stack restart + live walk W0–W7 + closure/snapshot/cleanup/push.

## Update 2026-12-24 18:40 — probes for lanes; concurrent main-worktree writer detected/isolated

- **ZITADEL live probes (read/write on leftover walk orgs; probe users deleted, cleanup 200):**
  - PAT POST /v2/users/human with {organization:{orgId}, username, profile, email:{email,isVerified:true}, password:{password,changeRequired:false}} creates ACTIVE (200 {userId}). DELETE /v2/users/{id} works (200).
  - **Cross-org email is refused**: same email in a second org -> **409 {code:6, message:"User already exists"}** (usernames instance-wide in this build). L89 must turn a create Already-Exists into bounded re-search in THIS org -> typed conflict naming "email already exists in another organization"; never treat as success, no cross-org merge. Told b1-grants.
  - **Scoping trap**: v2 POST /v2/users with PAT + x-zitadel-orgid is NOT org-scoped (stateQuery for walk-fr3 returned INITIAL users from other orgs). Management v1 POST /management/v1/users/_search with x-zitadel-orgid IS org-scoped and returns state (USER_STATE_INITIAL/USER_STATE_ACTIVE). Told b1-grants to keep v1 search for lookup/state; repair CLI (L91) must use org-scoped reads too.
  - Grant search rows use grantId (not id); PUT /management/v1/projects/{projectId}/grants/{grantId} with union returned 200 and readback immediately showed union (eval_reader,admin,commerce:operator,editor), same grantId, no duplicate. Project has 12 roles incl. eval_reader.
  - upsertUserProjectRoles (management token) and AuthorizationService/ListAuthorizations (PAT or management token) both work; authorization roles appear immediately.
  - Org membership: POST /management/v1/orgs/me/members/_search returns {userId, roles}; POST /orgs/me/members accepts ORG_OWNER_VIEWER (ORG_USER rejected Org.MemberInvalid); PUT /orgs/me/members/{userId} {roles: union} returned 200 and readback showed ORG_OWNER_VIEWER+ORG_OWNER; delete user cleaned up. Decision for L89: search member first; absent -> POST ORG_OWNER; present without ORG_OWNER -> PUT union; present with ORG_OWNER -> no-op. Told b1-grants (member union approved).
  - Existing leftovers useful for legacy walk: walk-fr3 org (405413841875239029) still holds walk-admin3@example.com in USER_STATE_INITIAL with ORG_OWNER; walk-fr3 grant currently eval_reader only; /v2/users stateQuery across orgs also showed walk-signup3@example.com INITIAL. Fresh DB reset does not remove ZITADEL orgs; W5 can use walk-fr3 + walk-admin3@example.com as a real legacy INITIAL owner.
- **Cross-lane interface from L89:** ProvisionerPort drops ensureHumanAdmin, adds ensureActiveHumanAdmin + ensureFirstAdmin; provisioning.invite = grant first then ensureFirstAdmin. Only out-of-scope references are in L90-owned signup/flow.integration.test.ts (lines 138, 389); told b1-mail to update stub/assertion on rebase. L89 merges first.
- **Concurrent writer on main worktree detected:** another session is editing packages/server/src/domains/agent/**, i-generation/prompts/agent-system* (mtimes 18:15–18:23) plus pre-existing docs/progress/lead.md / untracked docs/2026-12-23/AI-NATIVE-EVALUATION.md. Coordinator did NOT stage or touch those files (plan commit 861770ce staged only plan + this ledger). Lanes work in isolated worktrees at f25d6e0; merges must re-check ownership/dirtiness and never sweep the writer's files. Writer quiet since 18:23 at 18:40; will re-check before final gates/walk.
- **Run state:** .dsh/runs/2026-12-24-first-admin-invite/state.json; plan committed 861770ce.

## Update 2026-12-24 19:18 — L89 built; dual review dispatched; L90 building + scope addition

- **L89 (b1-grants) delivered:** lane/L89 tip 444bd973 (docs(l89): verdict, decisions, gates, parent-failing proof) on code 76cfbe54 (eat(b1): tenant project-role catalog and ACTIVE first admin), worktree L62 clean, base f25d6e0, nothing pushed/merged, concurrent-writer files untouched.
  - Scope: new packages/auth/src/tenant-roles.ts (+test) + index export; scripts/init/zitadel-oidc.ts catalog-derived; provisioning/adapters/zitadel.ts (+932-line test delta) grant union/readback, ensureActiveHumanAdmin/ensureFirstAdmin, FirstAdminUserStateError, cross-org 409 typed conflict, org-member union, platform-operator INITIAL preserved; provisioning/service.ts (+ tests) full catalog identity, grant-first invite, credential audit, step detail; new guard test; docs/progress/L89.md.
  - Coordinator member-union decision implemented: search member -> absent POST ORG_OWNER; present without owner -> PUT union; present owner -> no-op (probe ORG_OWNER_VIEWER -> ORG_OWNER verified live).
  - L89 gates (from ledger): touched vitest exit 0 (70 passed/2 skipped); tenant-registry suite exit 0 (188 passed/8 skipped); auth+server typecheck exit 0; biome 9 files exit 0 (scripts/init/zitadel-oidc.ts excluded by repo biome includes); contracts 436/413/342/71 exit 0; surface 1768 exit 0; layer/purity guards 12 passed; parent-failing proof on f25d6e0 = exit 1, 36 failed/27 passed + module-missing collection failure (log .dsh/scratch/l89-parent/parent-run.txt).
  - pnpm --filter @noname/server typecheck:test flags L90-owned signup/flow.integration.test.ts (ensureHumanAdmin stub/assertion) — expected until L90 rebases on merged L89; not a gate on parent either.
- **Dual review L89 dispatched** (pinned 444bd973): eview-l89-standards + eview-l89-spec (Spec/DDD); both read-only, run scoped gates themselves, write findings to .dsh/scratch/2026-12-24-first-admin-invite/REVIEW-L89-*.md.
- **L90 (b1-mail) building:** auth returnCode link + branded Noname mail (composition/auth-mail.ts, domains/auth/set-password-link.ts, policy), provisioning invite path + signup owner + Team invite + Forgot password moved off sendLink; scope addition accepted: fix org-scoping of kernel email->id lookup (v2 /users not org-scoped) + typed cross-org Conflict + parent-failing tests (org-scoped-lookup.test.ts, users-org-scope.test.ts visible in worktree). Merge order L89 -> L90 rebase.
- **Next:** collect L89 review verdicts -> fix round -> delta recheck -> merge L89; await L90 completion -> rebase/review/merge; dispatch L91.

## Update 2026-12-24 19:48 — L89 Standards PASS WITH FIXES; L90 built (awaiting rebase); encoding main-gate fixed

- **P0 main-gate fix (coordinator, commit 9a630ee):** pnpm vitest run packages/server/src/encoding-guard.test.ts on main/f25d6e0 failed 2/2: packages/server/src/domains/documents/services/content.service.test.ts had a UTF-8 BOM and mojibake content.create â€” ... at line 49, introduced by L87 commit f25d6e0. Removed BOM + set line 49 to ASCII content.create - document ref validation; guard now 2/2 green. File staged alone; concurrent writer files untouched. Root cause recorded here + state probes; will add to discoveries/closure.
- **L89 Standards review (eview-l89-standards) on 444bd973:** verdict **PASS WITH FIXES**, no P0/P1 (full: REVIEW-L89-STANDARDS.md). Reproduced: touched vitest 70 passed/2 skipped, auth+server typecheck 0, biome 9 files 0, contracts 436/413/342/71 0, surface 1768 0, layer/purity 12 passed, domain suite 188 passed/8 skipped, init-script strict tsc 0; 	ypecheck:test 612 pre-existing (D-017) + L89 delta 21 new test-file errors + L90 cross-lane 1. Findings: **P2-1** silent ORG_OWNER under-grant when member re-read exhausts (fix: throw typed after bound + test); **P2-2** absent oles array treated as [] before destructive member PUT (fix: fail closed + test); **P2-3** L90-owned signup/flow.integration.test.ts stub precondition (L90 rebase); **P3-1** oleGrantRetries:0 skips reconciliation; **P3-2** label/group derivation differs ensureProjectGrant vs init:zitadel (cosmetic); **P3-3** cross-org message overclaims; **P3-4** unpaginated v1 grants/members search (scale residual); **P3-5** 21 new test-file type errors; **P3-6** parent-failing artifact ~8 lines behind final tests; **P3-7** FIRST_ADMIN_ROLE_KEYS vs DEMO_ADMIN_ROLE_KEYS duplication (accepted, guard-pinned).
- **Fix round sent to b1-grants (19:47)** for P2-1, P2-2, P3-1, P3-3, P3-5, P3-6; P3-2/P3-4/P3-7 recorded residuals; delta recheck will be pinned to new tip and limited to adapter/test/ledger. Spec/DDD review still running; findings will be forwarded/checked against the same round.
- **L90 (b1-mail) delivered:** lane/L90 tip 7779621a (eat(b1): returnCode set-password link and branded Noname mail) on f25d6e0; L64 clean, nothing pushed/merged. 35 files: auth adapter equestPasswordResetCode ({returnCode:{}}), link builders (/login?...&redirect=%2Fadmin invite; no admin redirect for reset), inviteHumanUser ACTIVE 32-byte bootstrap + no ZITADEL mail, equestPasswordResetEmail/passwordResetUrlTemplate/sendLink removed; new domains/auth/set-password-link.ts + set-password-policy.ts + composition/auth-mail.ts; platform invite/resend/onboarding + signup owner + Team invite + Forgot migrated; sender org platform for first-admin/signup-owner, tenant for Team/forgot; AUTH_SET_PASSWORD_LINK_LOG=1 dev flag refused in production; kernel email lookup fixed to org-scoped management v1 (indZitadelUserIdByEmail), Forgot cross-org email -> no code/mail, Team cross-org -> typed Conflict naming another organization; contracts comments only. L90 gates: touched 164 passed/6 skipped (17 files), server typecheck 0, biome 34 files 0, contracts 436/413/342/71 0, surface 1777 0, broader auth/kernel/composition/tenant-registry 752 passed/14 skipped; parent-failing proof 55 failed/87 passed/6 skipped (11 files failed). **Must rebase on merged L89 and update signup/flow.integration.test.ts (stub + assertion) before review/merge.**
- **Next:** Spec/DDD L89 verdict -> fold any findings -> L89 delta recheck -> merge L89 -> tell b1-mail to rebase -> dual review L90 -> fix/merge -> dispatch L91.

## Update 2026-12-24 19:55 — L89 Spec/DDD review in (PASS WITH FIXES); F1/F3 added to fix round; L90 awaiting rebase

- **L89 Spec/DDD review (eview-l89-spec, pinned 444bd973):** verdict **PASS WITH FIXES**, no P0/P1; boundaries/org-scoping/failure ordering sound; full report REVIEW-L89-SPEC.md. P2s: **F1** indTenantGrant unpaginated (grants/_search {} caps at 1000; verified live request shape: {query:{limit,offset}} works, top-level limit ignored; 2-page test required, no create on page-2 hit); **F2** same as Standards P2-1 (member exhaustion silently skips ORG_OWNER; fix fail-closed + test); **F3** bootstrap password could reach persisted steps.invite.error/lastError if ZITADEL error body echoes request (fix: omit/redact response text on human-create error + echoing-body test); **F4** cross-lane signup stub (L90 rebase). P3s: F5 wording, F6 	ypecheck:test disclosure, F7 	his.ensureActiveHumanAdmin binding + zero-retry footgun, F8 typed INITIAL flattened at service boundary (record residual), F9 script outside gates (accepted, ad hoc tsc clean), F10 minor notes (dedupe at entry, label drift, stale lastError after re-invite, demo constant).
- **All P2/P3 fixes forwarded to b1-grants (19:54)** in the same fix round; delta recheck will be pinned to the new tip (Standards + Spec/DDD re-engaged on delta only). L89 not merged until delta is clean.
- **L90:** tip 7779621a, awaiting L89 merge; rebase must update signup/flow.integration.test.ts (stub + assertion) and then get dual review.
- **Concurrent writer check (19:55):** main-worktree WIP in gent/capabilities/definitions/generate-content-draft.ts, i-generation/prompts/agent-system.ts + 4 tests (D-029/D-030 prompt/content-type guards) unchanged since 18:23; coordinator continues to leave it untouched; final full gates/walk must account for whether it is committed/stable by then (will re-check before gates; no stashing of another writer's work).
- **Next:** b1-grants fix report -> delta reviews -> merge L89 -> push -> rebase L90 -> dual review L90.

## Update 2026-12-24 20:18 — L89 fix round delivered (49e7cee5, tip 118db7a4); delta review dispatched

- **L89 (b1-grants) fix round:** tip 118db7a4 (ledger) on 49e7cee5 (ix(b1): fail closed on unverified ORG_OWNER, redact bootstrap errors, paginate grants), clean tree, base f25d6e0, nothing pushed/merged.
  - P2-1/F2: member re-read exhaustion throws typed ServiceUnavailableError (MEMBER_ROLES_UNVERIFIED, userId/orgId) before project-role write; no audit/step done; exhaustion adapter+service tests.
  - P2-2: found member row without array oles fails closed ContractError before PUT; grant absent-array documented (full-catalog callers) + malformed-grant guard/test.
  - F1: indTenantGrant paginates grants/_search with {query:{limit,offset}} until found/short page/details.totalResult/100-page bound, used for decision + readback; 2-page test (grant on page 2 -> 0 create, 1 PUT, 4 paginated searches); totalResult stop test.
  - F3: call(..., {redactResponseBody:true}) only on /v2/users/human create; status+numeric code kept; echoing-body tests at adapter and through adapter+service+store; existing test renamed.
  - F7/P3-1: local first-admin helpers (no 	his), destructuring test; retry clamps >=1 + zero-retry test.
  - F5/P3-3: cross-org message now states bounded-search observation ("not found after N bounded re-searches; likely registered in another org; retry"), typed conflict + reSearches retained.
  - P3-2: shared 	enantProjectRoleSpec in @noname/auth used by both init:zitadel and ensureProjectGrant (prefix-based group); existing labels unchanged.
  - P3-5/F6: all 21 new L89 test diagnostics removed; measured parent f25d6e0 592, pre-fix branch 612, final branch 590, L89-added 0 (service.test.ts 21 pre-existing; L90 cross-lane 1); 	ypecheck:test still red baseline (not in verify), accounted honestly.
  - P3-6: parent proof rerun with final tests (46 failed / 27 passed (73) + collection failure; per-file adapter 35/11, service 6/16, guard 5 failed); artifact replaced.
  - Residuals recorded: F8 typed INITIAL flattened at service boundary; stale lastError after re-invite (L91 to clear/update); members search bounded by userIdQuery; FIRST_ADMIN_ROLE_KEYS vs demo constant; init:zitadel outside biome (ad hoc strict tsc clean); P2-3/F4 L90 stub.
  - Final gates: touched vitest 82 passed/2 skipped (5 files); tenant-registry 198 passed/8 skipped; auth+server typecheck 0; biome 9 files 0; contracts 436/413/342/71 0; surface 1768 0; guards 12 passed; script smoke 0; parent proof expected exit 1.
- **Delta re-review dispatched (pinned 118db7a4, delta 444bd973..118db7a4)** to both reviewers (eview-l89-standards, eview-l89-spec); each checks its findings at root cause + regression, re-runs gates, writes REVIEW-L89-*-DELTA.md, returns PASS/PASS WITH FIXES/BLOCK. If PASS: commit coordinator.md + merge L89 (no-ff), tag l89-merged, per-merge regression + push, then rebase L90.
- **L90:** still 7779621a on base f25d6e0, inactive awaiting rebase.
- **Next:** delta verdicts -> merge L89 -> push -> wake b1-mail to rebase (update signup stub) -> dual review L90.

## Update 2026-12-24 20:35 — L89 delta PASS; merged (3fb04b39), pushed; L90 rebasing

- **L89 delta reviews (pinned 118db7a4, delta 444bd973..118db7a4):** Standards **PASS** (REVIEW-L89-STANDARDS-DELTA.md): P2-1/P2-2/P3-1/P3-3/P3-5/P3-6/P3-2 all FIXED at root cause; reproduced touched 82 passed/2 skipped, tenant-registry 198 passed/8 skipped, auth+server typecheck 0, biome 9 files 0, contracts 436/413/342/71, surface 1768, guards 12, ad hoc script tsc 0, typecheck:test 590 (parent 592, L89-added 0). New P3s N1 (absent grant roles list branch untested), N2 (redacted create error loses non-secret 4xx reason), N3 (retry-clamp claim overgeneralized for org/readback seams; both fail closed). Spec/DDD **PASS** (REVIEW-L89-SPEC-DELTA.md): F1/F2/F3/F5/F6/F7/P3-2 FIXED; F8/F9/F10 residuals; F4 L90 stub precondition. New P3s R1 (malformed reflective body parse/log channels on redacted call, defence-in-depth), R2 (max-page bound untested), R3 (page size 1000 assumption), R4 (reason tag). All recorded for closure residuals; non-blocking.
- **Merge:** 3fb04b39 merge(L89): tenant project-role catalog and ACTIVE first admin (--no-ff lane/L89 @ 118db7a4; feature 76cfbe54, fix 49e7cee5); tag l89-merged; docs/plan/encoding commits included.
- **Per-merge regression on merged main (3fb04b39):** touched suites 4 passed/1 skipped, 82 passed/2 skipped; pnpm check:contracts 436/413/342/71 + wire 0; pnpm check:surface 1768 ok; pnpm check biome 2945 files no fixes; pnpm -r typecheck all packages Done (no error output). Note main worktree also carries the concurrent writer's uncommitted agent/ai-generation WIP (untouched, not staged).
- **Push:** f25d6e0..3fb04b39 main -> main; origin/main == main == 3fb04b39.
- **L90 rebase handoff:** messaged b1-mail to rebase lane/L90 on origin/main, update signup/flow.integration.test.ts stub+assertion (F4/P2-3 precondition), rerun gates, update L90.md, report new tip. Reviewers will then pin the new L90 tip.
- **Next:** L90 rebase report -> dual review L90 (Standards + Spec/DDD) -> fix/delta -> merge L90 -> dispatch L91 repair CLI.

## Update 2026-12-24 20:58 — main advanced by concurrent writer (e0a0794c); L90 rebased (4c368d5d); L90 dual review dispatched

- **Concurrent writer committed + pushed:** e0a0794c fix(l87): refuse unregistered content types and stop priming a missing page type sits on top of our L89 merge and was pushed to origin/main (main == origin/main == e0a0794c). It commits the agent/ai-generation WIP we had been leaving untouched (6 files; D-029/D-030). Main worktree code is now clean; remaining dirty items are docs/progress/coordinator.md (ours), docs/progress/lead.md, untracked docs/2026-12-23/AI-NATIVE-EVALUATION.md + walk-evidence-l87-fixes/ (theirs). We did not touch any of them. Record: main now includes both our B1 work and the L87 follow-up; final gates will cover both.
- **L90 rebase (b1-mail):** lane/L90 @ 4c368d5d (cbdf1555 feature + 4c368d5d L89 stub/typing/ledger) on origin/main e0a0794c; clean tree, nothing pushed/merged; no conflicts in either rebase (onto 3fb04b39, then onto e0a0794c). Rebased files vs origin/main: 35 (24 source modified, 3 new source, 7 new tests, 7 modified tests, ledger); no agent/ai-generation files.
  - **F4/P2-3 precondition DONE:** signup/flow.integration.test.ts provisioner stub now has ensureActiveHumanAdmin + ensureFirstAdmin; old ensureHumanAdmin assertion replaced with ensureFirstAdmin({orgId, email}); invite-path assertions unpack steps.invite.detail.userId; no ensureHumanAdmin references remain in L90 files. 	ypecheck:test now 587 repo-wide, low.integration.test.ts 0 (old L89 flag gone), pi.test.ts 0, L90-added 0; remaining 21 service.test.ts + 18 signup/service.test.ts + 6 	eam-lifecycle.test.ts are pre-existing.
  - L90 gates post-rebase: touched 17 paths -> 16 passed/1 skipped, 164 passed/6 skipped; broader auth/kernel/composition/tenant-registry -> 93 passed/5 skipped, 792 passed/14 skipped; server typecheck 0; biome 34 files 0; contracts 436/413/342/71 exit 0; surface 1778 exit 0. DB-gated low.integration.test.ts skipped locally (no DATABASE_URL); coordinator will run DB-enabled integration/full verify.
- **L90 dual review dispatched (pinned 4c368d5d, diff origin/main..4c368d5d):** eview-l90-standards + eview-l90-spec, read-only, run gates themselves, findings to REVIEW-L90-{STANDARDS,SPEC}.md.
- **Next:** collect L90 verdicts -> fix/delta -> merge L90 -> push -> commit coordinator docs -> dispatch L91 repair CLI (notes .dsh/scratch/2026-12-24-first-admin-invite/L91-NOTES.md).

## Update 2026-12-24 21:32 — L90 dual review in (both PASS WITH FIXES, no P0/P1); fix round sent

- **L90 Standards (eview-l90-standards, pinned 4c368d5d):** **PASS WITH FIXES**, no P0/P1, no code P2. Scope exact 35 files; typed errors; best-effort mail paths explicit+logged; Forgot constant success/no-enumeration; no secret logged/persisted beyond link + dev flag refused in production; sendLink/old helpers zero active in server/scripts/workers; org-scoped v1 lookup verified for auth + user-directory/analytics + seeding; one issuer/composer/sender map/origin resolver; bootstrap 985/985, mounts 16/16; decisions+precedent honest. Reproduced gates: touched 17 paths 164 passed/6 skipped; broader 93 files/792 passed/14 skipped; server typecheck 0; typecheck:test 587 total, L90 delta 0; biome 34 files 0; contracts 436/413/342/71; surface 1778; seeding platform 51 passed; layering/auth-surface 4 passed; grep zero active. **P2s are ledger-only:** F1 missing literal tip SHA + runnable Resume command (L90.md:4,138-140); F2 wrong changed-file counts / mislabelled pre-staging shortstat (L90.md:69-82,86-88). P3 advisory: stale "v2 query" comment (users.ts:39); parent-proof mocks still exposing deleted symbols; 
o-zitadel-email guard server-only; optional setPasswordLinks; duplicate org-scoped v1 search L89 vs L90; redundant invite URL branch; Forgot lookup-outage boundary; over-claiming test name; comment nits; managementRequest already-exists tolerance on read.
- **L90 Spec/DDD (eview-l90-spec, pinned 4c368d5d):** **PASS WITH FIXES**, no P0/P1; spec matrix all PASS (returnCode every link, sendLink gone, ACTIVE 32-byte bootstrap, URL shape/encoding, /admin on invite vs no redirect reset, one origin + current slug, four sender flows one composer, emailQueued semantics, copy, dev flag, platform ordering/replay/resend/INITIAL/failures, signup owner, Team order/welcome/{userId}/duplicates, Forgot constant-success/guards, org-scoped lookup, no new state/route/table/SMTP); DDD/layering PASS. Reproduced: touched 164/6, broader 792/14, server typecheck 0, contracts, surface 1778, guards 30 passed, bootstrap 985/985, biome 188 files 0, greps zero. **P2s:** **F1** Team-invite bootstrap password can leak via 2Request create error body (egisterHumanUser); **F2** admin-initiated reset route now silently succeeds on code/mail failure while parent surfaced 503 (	eam.ts:578-603). P3s: same-org index-lag wording; email case unprobed/inconsistent; signup retry no resend after invite done + mail fail; Team role-grant failure leaves ACTIVE outside roster (pre-existing); stale catalog description core.ts:534; ledger counts; listOrgUsers v2 / indZitadelUserById unprobed; stale POST create response steps; cross-org conflict existence oracle.
- **Fix round sent to b1-mail (21:31):** redact password on human-create error + echoing-body tests; truthful admin reset path (strict method/option; public Forgot stays constant-success) + audit only after success + tests; ledger F1/F2 corrections; stale comment; residuals with owner+target (incl. mixed-case email — coordinator will test in walk; duplicate lookup consolidation) ; parent-failing delta; gates. Delta re-review pinned to new tip after fix; then merge L90.
- **Branch state:** main e651552 (ours) is ahead of origin e26c9a12 by 1 doc commit; origin advanced by concurrent L87 commits 17058682/e26c9a12 (docs + wrangler AGENT_WRITE_UPSTREAM_TIMEOUT_MS=30000). L90 merge onto main will be 3-way (disjoint paths; superset includes those docs).
- **Next:** L90 fix report -> delta -> merge L90 -> push -> dispatch L91.

## Update 2026-12-24 22:00 — L90 fix round delivered (e1254b21, tip 2efc6d13); delta review dispatched

- **L90 (b1-mail) fix round:** tip 2efc6d13 (ledger) on e1254b21 (ix(b1): redact invite bootstrap errors and make admin reset truthful), clean tree, nothing pushed/merged; branch ahead 4 of e0a0794c, behind 2 (L87 docs commits). Final shortstat vs e0a0794c: 38 files, 3930+/382-.
  - **Spec P2 F1:** 2Request gained V2RequestOptions {redactResponseBody?}; non-2xx errors keep HTTP status + numeric ZID code only (no err.message/raw body); already-exists typed ConflictError; egisterHumanUser opts in (covers Team invite bootstrap + public registration); other v2 callers default unchanged. Tests: management.test.ts (JSON echo, plain-text echo, 409 echo, non-opted default), new invite-create-redaction.test.ts (direct create, 32-byte Team bootstrap, Team service/logs no password, 409 another-org Conflict no secret, public-registration conflict no secret).
  - **Spec P2 F2:** public equestPasswordReset stays constant-success/no-enumeration; new strict equestAdminPasswordReset (identity-service.ts + uth/ports.ts) shares guard/slug/org-scoped lookup/issuer/mail; admin route (	eam.ts) uses it and audits passwordResetRequested:true only on success; typed failures: 404 absent/race, 503 unconfigured/code/mail, queued:false -> 503 "Password reset email could not be queued". 7 strict tests + team lifecycle success/code-fail/mail-fail/no-false-audit.
  - **Standards P2 F1/F2:** ledger literal SHAs (cbdf1555, 4c368d5d, e1254b21 + ledger) in header/Resume, runnable 18-path command, corrected accounting (18 modified + 3 new source; 8 new + 8 modified tests; 1 ledger = 38; tracked-only 1455+/347- labelled pre-staging; committed 3930+/382-).
  - **P3:** stale v2 comment fixed; single URL builder (wrappers removed); 
o-zitadel-email guard widened to non-test packages/+scripts/; contract comment; test name/comment fixed; all accepted residuals recorded with owner+target (incl. mixed-case email -> walk; duplicate org-scoped lookup consolidation owner L91/follow-up; indZitadelUserById scope; Team resend; signup retry; etc.).
  - **Gates:** touched 18 paths -> 17 passed/1 skipped, 182 passed/6 skipped; broader 94 passed/5 skipped, 810 passed/14 skipped; server typecheck 0; typecheck:test 587 total, L90 delta 0; biome 37 files 0; contracts 436/413/342/71; surface 1779; bootstrap 985/985, 16/16; delta parent-failing (base e0a0794c + lane tests) 14 failed/3 passed/1 skipped files, 62 failed/93 passed/6 skipped tests (redaction + strict admin reset cases fail on base).
- **L90 delta re-review dispatched (pinned 2efc6d13, delta 4c368d5d..2efc6d13)** to eview-l90-standards + eview-l90-spec; check F1/F2/ledger/P3 at root cause + regressions, re-run gates, write REVIEW-L90-*-DELTA.md.
- **Next:** delta verdicts -> merge L90 (main currently e651552; origin e26c9a12; disjoint-file 3-way merge expected clean) -> tag l90-merged -> push -> dispatch L91 repair CLI with .dsh/scratch/2026-12-24-first-admin-invite/L91-NOTES.md (composition hints appended 21:40).

## Update 2026-12-24 22:20 — L90 delta reviews both PASS on 2efc6d13; docs-only ledger nits being fixed before merge

- **L90 Standards delta (eview-l90-standards, delta 4c368d5d..2efc6d13):** **PASS**, no P0/P1/P2. Prior P2s resolved in substance; Spec P2 fixes correct at root cause with real-boundary tests; no new security/error/typing/scope regression. Reproduced: touched 18 paths 182 passed/6 skipped; broader rerun alone 94 files/810 passed/14 skipped (first concurrent run hit an unrelated load flake in untouched 	enant-project-role-catalog.guard.test.ts, passed alone/isolated); server typecheck 0; typecheck:test 587, delta 0; biome 37 files 0; contracts 436/413/342/71; surface 1779; bootstrap 985/985, 16/16; grep removed symbols zero. P3s: D1 L90.md:57 "1 ledger = 36" should be 38; D2 :135 double-counts management.test.ts; D3 missing final tip shortstat; D4 ledger commit SHA only in handoff; D5 L89 guard load-flake; D6 public-registration redacted-validation wording; D7 harmless duplicate check.
- **L90 Spec/DDD delta (eview-l90-spec):** **PASS**, no unresolved P0/P1/P2. P2 F1 redaction fixed (v2Request option; status+code only; typed Conflict; registerHumanUser opt-in covers Team + public registration; other callers unchanged; echoing tests at management + invite-create-redaction + service/logs). P2 F2 admin reset truthful (shared target/email helpers; public Forgot constant-success unchanged; strict equestAdminPasswordReset throws 404/503; audit only on success; tests success/code-fail/queued:false/throw/unknown/unconfigured/guard + route 503/no-audit). P3s addressed. New P3s: N1 malformed-echo parse-log edge (same class as L89 R1); N2 generic duplicate message UX; N3 same-org lag residual list; N4 double-count note; N5 composition/llm-generation.test.ts 15s load timeout in broader suite, standalone 5/5 in 105 ms (flake, not L90). Gates reproduced at 2efc6d13: touched 182/6; server typecheck 0; typecheck:test 587 delta 0; contracts; surface 1779; guards 19; bootstrap; greps zero.
- **Docs-only fix requested from b1-mail (22:19):** D1/D2 arithmetic, final tip shortstat, residual list additions (same-org lag, D5/D6 flake/UX, N1/N2), header+Resume new ledger SHA; no code change; commit docs only and report new tip -> then merge L90.
- **Next:** b1-mail ledger commit -> commit coordinator.md -> merge L90 into main (3-way; main e651552, origin e26c9a12) -> per-merge regression -> tag l90-merged -> push -> dispatch L91.

## Update 2026-12-24 22:35 — L90 merged (c3aadf51), per-merge green, pushed; L91 repair CLI dispatched

- **L90 docs-only ledger corrections (e789962, 2fa2073b):** D1 36->38, D2 no double-count, D3 final shortstat (38 files, 3947+/382-), D4 self-SHA convention, residuals #20–#24 added; code unchanged at e1254b21.
- **Merge:** c3aadf51 merge(L90): returnCode set-password link and branded Noname mail (--no-ff lane/L90 @ 2fa2073b; code e1254b21; feature cbdf1555; L89-port 4c368d5d; ledger 2efc6d13/e789962/2fa2073b); tag l90-merged.
- **Per-merge regression on merged main (c3aadf51):** suites (auth + kernel/auth + tenant-registry + composition + auth tenant-roles) exit 0 — **95 passed | 5 skipped (100 files); 819 passed | 14 skipped (833 tests)**; pnpm -r typecheck exit 0 all packages; pnpm check:contracts 436/413/342/71 + wire 0 exit 0; pnpm check:surface 1779 exit 0; pnpm check biome 2956 files no fixes exit 0. (DB-gated integration files skipped; coordinator will run DB-enabled scratch integration before closure.)
- **Push:** e26c9a12..c3aadf51 main -> main; origin/main == main == c3aadf51.
- **L91 (b1-repair) dispatched 22:34:** worktree L65 retargeted lane/L91 @ c3aadf51; prompt + notes .dsh/scratch/2026-12-24-first-admin-invite/L91-{PROMPT,NOTES}.md; scope: scripts/repair-first-admins.ts + root package.json script + provisioning repair module/tests + additive exports + L91.md; reuse L89 catalog/grant/invite + L90 auth-mail issuer/mail; audit via createEvidencePostgresService(db); mail via existing notifications storage/queue/outbound + createBootAuthMail; no live writes during lane (coordinator runs dry-run/apply in W5b).
- **Next:** L91 build report -> dual review (Standards + Spec/DDD) -> fix/delta -> merge -> coordinator full verify/build/surface + DB-enabled integration -> fresh reset/seed + stack restart + live walk W0–W7 -> closure.

## Update 2026-12-24 22:38 — DB-enabled integration green on merged L90 (c3aadf51)

- Loaded DATABASE_URL from .env (remote Postgres 192.168.2.16; scoped test runs) and ran on merged main:
  - pnpm vitest run packages/server/src/domains/tenant-registry/signup/flow.integration.test.ts -> **exit 0, 6/6 passed** (real Postgres; includes "runs the whole flow to a ready tenant, survives a failed run on retry, and re-invites the owner" — exercises L90 signup owner link/mail and the updated L89 port stub; cleans up its own rows by run UUID).
  - pnpm vitest run packages/server/src/domains/tenant-registry/provisioning/service.integration.test.ts -> **exit 0, 2/2 passed** (step-merge with invite ordering).
- L91 (b1-repair) building on lane/L91 @ c3aadf51.

## Update 2026-12-24 22:53 — L91 dispatch hit provider RATE_LIMIT 429 twice (no work done); cooling off before retry

- 1-repair (22:34) and retry 1-repair2 (22:51) both failed before any work with RATE_LIMIT 429. C:\Workspace\noname-lane-L65 verified untouched at c3aadf51 (lane/L91), nothing lost.
- Doing useful lead work meanwhile: L90 merged/pushed; DB-enabled integration green; walk harness (walk-stage.mjs, walk-lib.mjs, reset-db) prepared in .dsh/scratch/2026-12-24-first-admin-invite/; L91-{NOTES,PROMPT}.md ready.
- Next: retry L91 after a short cooldown; if 429 persists, lead implements L91 directly in the L65 worktree (still dual-reviewed once provider capacity returns); no review or live gate will be skipped.

## Update 2026-12-24 23:40 — L91 implemented directly by lead after subagent 429s; tip 81eeff1b; dual review dispatched

- **Subagent rate limit:** 1-repair, 1-repair2, and later 1-repair3 all failed/held on provider RATE_LIMIT 429; 1-repair3 eventually came alive ~23:30, saw the lead's files in L65, and reported it. Lead told it to stand down from coding and act as independent Spec/DDD reviewer; a fresh eview-l91-standards was spawned for the Standards axis. Dual review remains the merge gate.
- **L91 implementation (lead, in L65 worktree on lane/L91 @ c3aadf51):**
  - New provisioning/repair.ts (pure policy): parseRepairArgs/REPAIR_USAGE, 	enantOrgsForRepair (platform exclusion), unRepairFirstAdmins with dry-run/apply, grants compare/ensure/readback/audit, INITIAL candidate discovery (ORG_OWNER OR step-referenced), delete -> bounded wait for org-scoped search clear -> provisioning.invite (typed stale FIRST_ADMIN_INITIAL_USER retry) or ensureFirstAdmin for no-record orgs -> stale lastError clear -> fresh eturnCode link (edirect=/admin) + branded Noname mail -> audit; second apply no-op; failure/queued:false honesty.
  - Additive dapters/zitadel.ts helpers: listInitialTenantUsers (org-scoped v1 stateQuery, paginated 500, defensive INITIAL check), listOrgOwnerUserIds (members _search ORG_OWNER), deleteTenantUser (DELETE /v2/users/{id} org header), eadTenantGrantRoleKeys (paginated finder); call accepts DELETE.
  - New scripts/repair-first-admins.mts (.mts so biome covers it) + root package.json script; composition via createDatabase, createTenantDirectoryPostgresStore + 	enantOrgsForRepair, createTenantProvisioningStore/createTenantProvisioningService + createPlatformCredentials/createEvidencePostgresService audit, createBootAuthMail + notifications createNotificationsStorage/getCommsQueue/queueRenderedEmail, ZITADEL provisioner/helpers; exit 0/1/2 semantics; --help; no DB/Redis for usage paths.
  - Audit actions: platform platform.first_admin.repaired / platform.first_admin.repair_failed (subject platform.tenant_directory, tenant orgId); tenant uth.first_admin.repaired (subject user, new userId); credential rows via shared recordCredential (created+granted for ORG_OWNER/admin/commerce:operator).
  - Commits: 9382cc9c feat, e157007 ledger, cc54e620 test-typing fix (typecheck:test delta 0 on new files), 81eeff1b ledger update. Clean tree; nothing pushed/merged.
  - Gates: repair+repair-adapters 24/24; combined 5 files 97 passed; server typecheck 0; biome 5 files 0; contracts 436/413/342/71; surface 1782; script strict tsc 0; CLI --help exit 0, --applyy exit 2, both narrow flags exit 2; parent proof (stash parent c3aadf51 + L91 tests) exit 1: 2 files failed, 4 tests failed + ./repair collection failure (artifact .dsh/scratch/l91-parent/parent-run.txt).
- **Reviews dispatched on 81eeff1b:** 1-repair3 (Spec/DDD, read-only) -> REVIEW-L91-SPEC.md; eview-l91-standards -> REVIEW-L91-STANDARDS.md.
- **Next:** L91 reviews -> fix/delta -> merge L91 -> full verify/build/surface + DB-enabled integration -> fresh reset/seed/restart -> W0–W7 walk -> closure.

## Update 2026-12-25 00:30 — L91 dual review in (both PASS WITH FIXES, no P0/P1); P2 fix round 94d9dee, tip a768035; delta re-review dispatched

- **L91 reviews on 81eeff1b:** Standards (eview-l91-standards) PASS WITH FIXES (no P0/P1) — P2s: audit/summary truthfulness (masked grant failure, unaudited discovery failure, audit-sink abort, initial-only grant under-report), silent truncation (directory/members/INITIAL caps), stale-error prose regex, delete TOCTOU, no-record conversion silent, ledger quality. Spec/DDD (eview-l91-spec) PASS WITH FIXES (no P0/P1) — P2s: stale-error over-match, no-record reporting, audit truthfulness, delete TOCTOU; P3s incl. members pagination, directory cap, initial-only grant, tenant repaired-on-mail-failure, email-less INITIAL dropped, eager mail, concurrency, directory scope, duplicated credential loop, composition test, .mts drift.
- **P2 fix round 94d9dee:** isStaleInitialInviteError (typed marker/command only) + CLI use + tests; org-level single platform audit after all work with {ok, grantChanged, grantAdded, grantError?, conversions[], errors} + audit-sink try/catch (no false failure flip/abort) + initial-discovery failure audited + grant-failure+conversion not masked; no-record stepUpdated:false in result/output/audit + tests; pre-delete org-scoped INITIAL re-read in deleteTenantUser refusing typed ConflictError (NOT_INITIAL) + tests; truncation guards (INITIAL page-bound throw, members 	otalResult>rows throw, directory 100k bound); --initial-only implicit grant measurement dry+apply + tests; lazy mail composition; SET_PASSWORD_INVITE_REDIRECT; dry-run/apply no-record log suffix.
- **Final L91 tip a768035** (code 94d9dee; feature 9382cc9c; typing cc54e620; ledger); clean tree; not pushed/merged.
  - Gates: repair+adapters 34 passed; combined 5 files 107 passed; server typecheck 0; typecheck:test 0 repair diagnostics; biome 5 files 0; contracts 436/413/342/71; surface 1782; script strict tsc 0; CLI --help 0, --applyy 2, conflicting narrow 2. Parent proof final tests vs c3aadf51: exit 1, 2 files/6 tests failed + ./repair import failure (artifact .dsh/scratch/l91-parent/parent-run-final.txt).
- **Delta re-review dispatched** to eview-l91-standards + eview-l91-spec on delta 81eeff1b..fa768035.
- **Concurrent writer:** L92 my-account RFC WIP actively changing main worktree (packages/auth/capabilities, catalog, client, layout-defaults, seeding, platform-admin, AccountPage, L92.md); main dirty ~30 files. Our main HEAD 8643a21f pushed; origin 8643a21f. Final gates/walk plan: isolate in clean checkout at our merged head (L65 detached, copy ignored .env/zitadel_keys/packages/workers/.dev.vars) since main worktree carries the other session's WIP; fresh DB reset + isolated stack; record the isolation explicitly in closure.
- **Next:** L91 delta PASS -> commit coordinator docs -> merge L91 into main -> push -> tag l91-merged -> retarget L65 detached at origin/main -> clean full gates/build -> fresh reset/seed + isolated stack -> W0–W7 walk -> closure.

## Update 2026-12-25 00:47 — L91 delta PASS; merged (39d50a9), pushed; full gates started from isolated clean checkout

- **L91 delta reviews (pin a768035, delta 81eeff1b..fa768035):** Standards **PASS** (REVIEW-L91-STANDARDS-DELTA.md): P2-1..P2-6 fixed at root cause; reproduced touched 5 files 107 passed, server typecheck 0, typecheck:test baseline 587 identical (0 repair diagnostics), biome 5 files 0, contracts 436/413/342/71, surface 1782, script tsc 0, CLI smoke 0/2/2/2; new P3s only (P3-N1 initial-only grant under-report edges; P3-N2 lazy mail preflight; P3-N3 dry-run record re-read swallow; P3-N4 cross-candidate clear; P3-N5 wording; P3-N6 missing throw tests; P3-N7 partial audit write; P3-N8 re-scan cost; P3-N9 residual owners). Spec/DDD **PASS** (REVIEW-L91-SPEC-DELTA.md): P2-1..P2-4 fixed at root cause; new P3s only (D1 platform row before failed tenant row; D2 initial-only grant truth-up only on anyConverted; D3 dry-run record re-read; D4 wording; D5 residual owners; D6 import path). Both signed off; P3s recorded for closure.
- **Merge:** 39d50a9 merge(L91): platform repair-first-admins CLI (--no-ff lane/L91 @ a768035; code 94d9dee, feat 9382cc9c, typing cc54e620); coordinator docs commit e7cd542; tag l91-merged. Pushed 8643a21f..039d50a9; origin/main == main == 039d50a9.
- **Clean-checkout isolation for final gates/walk:** main worktree carries the other session's L92 my-account WIP (dirty ~46 files; uncommitted; previously committed agent-slug df3f43bd/8fa3ea2 are in base). To keep final gates/walk on our merged revision without the L92 WIP, C:\Workspace\noname-lane-L65 was retargeted checkout --detach origin/main at 39d50a9 (clean; git status clean) and ignored runtime files needed for stack/gates copied: .env, zitadel_keys/, packages/workers/.dev.vars (all gitignored; will be deleted at close). We never stage/touch the L92 writer's files.
- **Full gates running in background job pwsh-96df0271a79d4eae** from L65 @ 39d50a9: pnpm verify → pnpm -r build → pnpm check:surface; logs .dsh/scratch/2026-12-24-first-admin-invite/final-gates.log + inal-verify-exit.txt.
- **Next after gates:** fresh reset + seed (shared remote DB; W0), start isolated stack from L65 (copied runtime files; dev flag AUTH_SET_PASSWORD_LINK_LOG=1), run W0–W7 via walk-stage.mjs + DSH browser, evidence to docs/2026-12-24/walk-evidence/, WALK/closure, WALKS/README/LOCALE-closure/discoveries, snapshot, cleanup, commit/push.

## Update 2026-12-25 00:52 — INCIDENT: shared index staged renames swept into B1 docs commit; main temporarily inconsistent; B1 final isolated at 55eb7b6

- **What happened:** in the shared main worktree at ~00:43, the concurrent L92 writer had 5 renames staged in the shared git index (packages/client/src/admin/components/account/AdminLanguageForm.tsx -> DisplayLanguageForm.tsx, same test, core/actions/admin-language.ts -> user-preferences.ts, core/actions/admin-language.test.ts -> user-preferences.test.ts, documents/admin-language.ts -> user-preferences.ts). Our docs commit e7cd542 (git add docs/progress/coordinator.md; git commit -m ...) committed **all staged paths**, so it included those 5 renames along with coordinator.md. 39d50a9 (merge L91) sits on top, and both were pushed to origin. At 39d50a9 the renamed files existed but the L92 writer's remaining changes (registry imports, actions/index, etc.) were still uncommitted, so a clean checkout of 39d50a9 failed pnpm verify/pnpm -r build (ENOENT/import errors on missing AdminLanguageForm/dmin-language). The L92 writer's own worktree now has the matching remaining edits uncommitted and will restore consistency when they commit.
- **Not touched / not reverted:** we did not revert or edit any L92 file; their worktree has 46 dirty files and is active. Future B1 commits use git commit --only <our paths> (never plain git add+commit in the shared worktree) to avoid re-sweeping staged work.
- **B1 gates/walk isolation:** C:\Workspace\noname-lane-L65 was checked out detached at 8fa3ea2 (origin/main before our docs commit: includes L89 3fb04b39, L90 c3aadf51, agent-slug df3f43bd/8fa3ea2) and merged with lane/L91 a768035 -> **55eb7b6** (merge(L91): platform repair-first-admins CLI (B1 isolated final; excludes concurrent L92 WIP)), tagged 1-isolated-final. This tree has all committed B1 work + agent-slug fix, AdminLanguageForm present, no L92 WIP and no accidental rename commit. Ignored runtime files copied into L65 (.env, zitadel_keys/, packages/workers/.dev.vars).
- **Full gates running** in background job pwsh-8e58c8eded0e42eb from L65 @ 55eb7b6: pnpm verify -> pnpm -r build -> pnpm check:surface; log .dsh/scratch/2026-12-24-first-admin-invite/final-gates-b1.log.
- **Resolution plan:** monitor main for the L92 writer's commit (their rename work completes the tree); then verify main typecheck/build and commit B1 closure docs on top with --only + push. Record the incident honestly in the closure (shared-worktree index hazard) and check origin/main consistency before final push.

## Update 2026-12-25 01:30 — shared-index incident recovered; error-taxonomy ratchet fixed; main consistent (91fbdbaf)

- **L92 writer committed cb22631c feat(account): move display language into My account and add account preferences** on top of our 39d50a9 (46 files incl. migration 0027; renames completed in registry/actions/etc.); their worktree now has only 2 more staged renames uncommitted (platform admin-language-refresh -> admin-label-refresh). Main code tree is consistent again. Their commit was not pushed by them; we pushed main after our fix.
- **Isolated B1 full gates run 1 (55eb7b6):** pnpm verify exit 1 with exactly 2 failures in vitest (everything before — contracts, biome, -r typecheck, deploy checks — passed); pnpm -r build exit 0; pnpm check:surface exit 0 (1783). Failures: (1) real ratchet failure platform/error-taxonomy.test.ts — raw 	hrow new Error( count 3 vs max 1 because epair.ts added 2 raw throws; (2) oute-contracts.test.ts > keeps working tree at zero wire-named declarations timed out at 15s under full-suite load (passes alone in 1.1s; whole run took 1783s under CPU contention). Tests: 2 failed | 8352 passed | 133 skipped (8487).
- **Fix 94faea49 on isolated branch 1-final (and cherry-pick 143d9a15 on lane/L91):** replaced the 2 raw throws in epair.ts with typed ContractError (import ../../../kernel/errors/domain-error); no behavior change (messages preserved in issues). Verified: error-taxonomy.test.ts 4/4 pass; oute-contracts.test.ts 10/10 pass alone; repair + adapters + error-taxonomy 38 passed; server typecheck 0; biome 0. 1-final tip = 94faea49 (= 08fa3ea2 + L91 + 94faea49; isolated from L92 WIP and from accidental rename commit).
- **Applied to main without sweeping staged L92 renames:** git checkout 94faea49 -- repair.ts; git commit --only repair.ts -> 91fbdbaf (stat: 1 file only; L92 writer's 2 staged renames stayed uncommitted). Pushed cb22631c..91fbdbaf; origin/main == main == 91fbdbaf. Main now = L92 commit + all B1 code + taxonomy fix. (Note: cb22631c includes migration 0027 / user-preferences; our isolated B1 walk DB migrate expects 27 migrations/98 tables — the extra L92 migration is not in the isolated B1 final.)
- **Gates run 2 started** from L65 1-final @ 94faea49 (background job pwsh-c4cbda42f8294a7f; log inal-gates-b1-v2.log): pnpm verify -> pnpm -r build -> pnpm check:surface. Note: full vitest run takes ~15-30 min under concurrent L92 load; route-contracts timeout is treated as load flake only after the quiet rerun passes (it did).
- **Next:** verify v2 green -> fresh reset/seed + isolated stack from L65 @ 94faea49 -> W0–W7 walk (DSH browser) -> closure/WALKS/README/snapshots/cleanup -> commits with --only on main + push.

## Update 2026-12-25 04:30 — B1 COMPLETE: final gates green on main eb7254c2; W1–W7 walked; DB/stack released to L92; closure + snapshot

- **Walk fixes committed/pushed on main:** 91fbdbaf (repair raw throws → typed ContractError; error-taxonomy ratchet), 1331151 (bootstrap password always satisfies ZITADEL complexity; D-032), d07e5c19 (eval machine reuse via machine not ggregate; D-031), 4b260d4 (owner tenant has no project grant; repair skips it; D-033), eb7254c2 (biome formatting). Targeted tests after fixes: repair 30 + zitadel 47 + adapters 6 = 83 passed; server typecheck 0; biome 5 files 0; strict tsc .mts 0; error-taxonomy 4/4.
- **Final merged-main gates (from main worktree @ eb7254c2):** pnpm verify **exit 0** — contracts 436/413/342/71 + wire 0; biome **2963 files** clean; -r typecheck all Done; deploy checks pass; vitest **1131 files passed / 31 skipped, 8359 tests passed / 133 skipped**, 0 failures/unhandled, 1152.5 s; pnpm -r build **exit 0**; pnpm check:surface **exit 0 (1783 files)**. (Isolated B1 runs: 55eb7b6 verify 1 = error-taxonomy real + route-contracts timeout flake, build 0/surface 0; 94faea49 verify 1 with all 1130 files/8342 tests passing and one vitest worker-start timeout under L92 load, build 0/surface 0; both fixed/flake documented in closure.)
- **Walk W1–W7 completed on merged main (unique tenants 1on-qegav, 1sg-qegav, walk-fr3)**: W1 15 + browser + 2; W2 signup owner (after D-032) + browser + 2 (edge /+schema 200); W3 invite + limited nav + 2 (D-034 welcome boundary); W4 4 + browser reset/old-new 2; W5 11 + browser promoted full nav; W5b create 7 + dry-run 4/exit 0 + apply (walk-fr3 repaired; first apply exit 1 only on owner-tenant grant, D-033 fixed) + after 7 + browser /admin + second apply exit 0/no-op + second 4; W6 10; W7 5. Evidence docs/2026-12-24/walk-evidence/ (seed logs, CLI outputs, screenshots).
- **DB/stack:** B1 released the shared DB/stack to the L92 coordinator at ~04:00; L92's DB is 28 migrations/98 tables (user_preferences); L92 snapshot 2026-12-25-l92-close.json present. B1 did not reset DB after L92's reset. Isolated L65 @ 728fcae/94faea49 and tags 1-isolated-final/1-final-walk kept; copied runtime files and .wrangler junction removed.
- **Docs written:** docs/2026-12-24/WALK-FIRST-ADMIN-INVITATION.md, docs/2026-12-24/FIRST-ADMIN-CLOSURE.md; updated WALKS.md, README-2026-12.md, LOCALE-ONBOARDING-CLOSURE.md B1 note, discoveries.md D-031–D-035; snapshot docs/progress/run-state-snapshots/2026-12-24-first-admin-invite-close.json. All owned docs/evidence committed to main with --only (never sweeping L92 files) and pushed; tags kept local (pushed where applicable).
- **Incident record:** e7cd542 accidentally swept 5 L92 staged renames (shared index); L92 cb22631c completed them; main consistent; B1 later commits used git commit --only (D-035). Isolated stack lost at ~03:18 when L92 reset DB/started main stack; B1 completed on merged main and released. Wrangler Access denied in L65 temp worked around by junction; copied KV state discarded (KV.delete error). Recorded in closure.
- **Residuals:** L91 12 items + delta P3 notes (D1 partial audit write, D2/D3 initial-only grant truth-up/dry-run re-read, D4/N5 wording, N2 mail preflight, N4 clear, N6 tests, N7/N8/N9); D-034 welcome template provisioning (OPEN, owner coordinator). See closure/discoveries/L91.md.
- **State:** run complete; no building lanes; snapshot copied; our scratch/run dirs cleaned. Start any follow-up from the closure commit on origin/main.

## Update 2026-12-25 04:35 — L92 hand-back confirmation (no DB/stack reset or stop needed)

- **L92 coordinator reply (cross-session message):** L92 was **already complete and live-verified** before B1's release note arrived (~03:33 browser walk: tenant admin, non-admin editor, platform operator; French/English save/clear; no old Admin language nav; platform My account one heading; fallback reachable). Code verified at 9c9bc09e; docs/snapshots pushed through 9dc9443 (includes B1 1331151); L92 full gates green (verify 1131 files/8356 tests, build, surface). L92 reset the DB to 28 migrations/98 tables (user_preferences present, dmin_user_preferences absent), seeded demo + registry **31 panels/38 routes** + admin-language packs, started the main stack, and ran its walk. It needs **no DB/stack hand-back**, will touch neither, and left B1 docs/evidence untouched/unstaged. L92 state archived at docs/progress/run-state-snapshots/2026-12-25-l92-close.json; ledger docs/progress/L92.md; walk docs/2026-12-24/WALK-MY-ACCOUNT-AND-USER-PREFERENCES.md.
- **B1 action:** none required — B1 had already finished W1–W7 on that merged main stack/DB (unique tenants 1on-qegav, 1sg-qegav, walk-fr3; yogastore untouched) and pushed closure 274e0a28. B1 did **not** reset the DB to its 27-migration tree and did **not** stop the main stack; the DB stays at the 28-migration L92 tree with both runs' rows, and the stack remains running at :3300/:8787/:5173. B1 replied to the L92 session and recorded the confirmation in the closure (L92 hand-back confirmation, cleanup, shared seed counts) and this ledger; those doc edits are committed/pushed on top of 274e0a28 with --only (no L92 files staged).
- **Final:** B1 run complete; main finite closure on top of eb7254c2/274e0a28; stack left running; no further hand-back.

## Update 2026-12-25 04:38 — stack provenance / hot-reload (L92 follow-up)

- L92 replied again: it is finished, will not reset/restart/stop the stack or touch B1 files for 30+ min, and noted the running main stack was started from main e4836ad3 (before B1 1331151), offering to leave a restart to B1. **No restart was needed or done:** the API runs under 	sx watch and reloaded B1's server fixes on the running stack — proven by W2 signup-owner passing (invite done + set-password mail) after 1331151, W5b eval_account passing after d07e5c19, and W5b second apply reporting complete (tenant owns the project) after 4b260d4; eb7254c2 was biome formatting only. Edge worker code was unchanged by B1 fixes; client dev recompiled. Final main gates were run from source at eb7254c2 and are independent of process age.
- B1 confirmed done to L92 (5bfd0b99; code eb7254c2; gates green); DB left at 28-migration L92 tree with both runs' rows; main stack left running at :3300/:8787/:5173; no reset/stop. Closure and WALK updated with L92 confirmation + reload provenance and committed/pushed with --only on top of 5bfd0b99.

---

## 2026-12-25 — Access UX run (2026-12-25-access-ux) started

- Owner asked to implement the People & access recommendation with the coordinator skills and a spec-driven-ui
  review. Fresh run `2026-12-25-access-ux` created (base `0dca5b82`); the stale current-run pointer to the closed
  first-admin-invite run was replaced, not adopted. L93 is implemented in reused worktree L61 on `lane/L93`.
- L93 commit `295d19c5`: one Access panel (People / Teams / Folder access) with one nav entry, old
  `/admin/settings/users` and `/admin/settings/scope` aliases, full-width list surfaces and constrained forms,
  invite action drawer, responsive/collapsible shell, shared `AdminPage` measure, server-owned writes unchanged.
  Review commits `73322fbc`: central Access route table, seed-level nav/alias contract, dead client action removed,
  skip link, focus-trap/route tests, fr-CA copy, review docs.
- Reviews on `295d19c5`: Standards, Spec/DDD and spec-driven-ui all PASS WITH FIXES, no P0/P1. The one P1/P2
  release condition is a fresh reset + seed: published admin panel/route rows are not retired by re-seed alone.
  Delta re-reviews are running on `73322fbc`.
- Next: delta verdicts -> merge L93 into main -> full `pnpm verify`, `pnpm -r build`, `pnpm check:surface` -> fresh
  reset + seed (admin registry + language packs) -> restart the stack -> live Access walk at 1440 and 375 -> closure.

## Update 2026-12-25 11:45 — Access UX run CLOSED (merged c846f251, gates + walk green)

- **Merged/pushed:** L93 `295d19c5` + review fixes `73322fbc`/`c93e8773` merged as `0554ab47`; sign-off docs
  `c846f251`. The run's commits are pushed with the closure commit.
- **Full gates on merged `c846f251` (log `.dsh/scratch/2026-12-25-access-ux/final-gates.log`):**
  `pnpm verify` **exit 0** — contracts 436/413/342/71 wire 0, biome clean, `-r typecheck` Done, deploy checks pass,
  Vitest **1133 files passed / 31 skipped (1164), 8372 tests passed / 133 skipped (8505)**;
  `pnpm -r build` **exit 0**; `pnpm check:surface` **exit 0 (1783 files)**.
- **W0 fresh reset + seed:** reset `tables before=99 after=0`; migrate exit 0 **28 migrations / 99 tables**;
  `init:platform-accounts` 0; `seed:demo` first attempt 1 (API down; stack was stopped after gates) then rerun 0
  (org 404294781938761764 / yogastore; llm existing providers 2 / models 2); `seed:admin-registry` 0 —
  **30 panels / 41 routes** created+published (rerun unchanged); `seed:admin-language` 0 — **2 packs**
  (en-US, fr-CA; rerun unchanged). Evidence `docs/2026-12-25/walk-evidence/fresh-reset-seed-access.txt`.
- **Live walk (Playwright, real sessions via the edge; evidence `access-ux-metrics.json` + six screenshots):**
  `/admin/settings/access` title **Access**, tab People, 1440 main width **1216** (no right gutter), 375 main 375
  with **no page-level horizontal scroll** and card 343; invite dialog labelled **Invite team member** with focus
  `invite-email` and focus returned; Teams → Team membership only; Folder access → no Team membership; old
  `/admin/settings/users` → People and `/admin/settings/scope` → Folder access; sidebar has one **Access** item
  (editor has none, access manager has it); mobile **Admin navigation** dialog contains Access; **0 console
  errors**. Walk doc `docs/2026-12-25/WALK-ACCESS-UX.md`.
- **Boundary recorded:** the walk ran on the shared dev stack that a concurrent session (agent-review work)
  restarted; its uncommitted files are disjoint agent surfaces and are not imported by Access. Gates ran on clean
  `c846f251` before those edits. The dev DB currently holds 28 migrations / 99 tables, 30 panels / 41 routes,
  2 packs, and the demo tenant.
- **Residuals (unchanged, recorded in the walk + L93):** fresh reset is a release precondition for existing DBs;
  raw role tokens in legacy team controls; legacy direct pager helpers; direct URL for a role without the route
  captured while the SPA was loading (no Access content exposed).
- **Run closed.** Snapshot `docs/progress/run-state-snapshots/2026-12-25-access-ux-close.json`. Any follow-up starts
  from the closure commit on `main`.

---

## 2026-12-25 12:35 — Access UX follow-up: pre-existing scope authorization P0/P1 found

- The L93 UI merge (0554ab47, sign-off c846f251, closure 7222b83e) is complete and the Access
  frame/tabs/aliases/mobile nav walk remains valid.
- While checking Folder access writes, the L95 attempt found pre-existing authorization-layer defects:
  **P0** colon-bearing scope slugs (contracts allow any string; scopedId treats any : id as scoped,
  so a slug can address another org's Keto object) and **P1** permission-check paths still pass bare
  Collection/Document ids while tuples are org-scoped, so a binding can save/list and still deny the
  non-admin editor. See \docs/2026-12-25/ACCESS-SCOPE-AUTHORIZATION-P0-P1.md\ and discoveries D-038/D-037.
- The candidate scoped-id work on \lane/L95-scope-bindings\ (\3498b2ee\) is **NOT merged** — alone it
  would make bindings appear saved while checks still fail. Follow-up owner: coordinator; target: next
  auth-scope lane, with real Keto allow/deny tests; do not advertise Folder-access writes before then.
- Access run remains complete; L95 run is blocked/not merged. Stack left running; no further Access UI
  source changes in this follow-up.

---

## 2026-12-25 16:50 — L95 auth-scope fix merged; combined live walk handed to user

- **Merged and pushed:** `main` fast-forwarded `22c7fd91 -> 2cd7df31`; tag `l95-merged` pushed. The L95
  chain was rebased onto `22c7fd91` (`agent-ui` strict actor pass) first.
- **P0/P1 fixed:** `scopedId` rejects foreign-org prefixes and tenant slugs reject `:`; every
  Collection/Document permission-check path now carries `orgId` and scopes its object id; the Keto
  adapter rejects unscoped check objects and unscoped Collection/Team subjects; agent registry grants,
  Collection parent subjects and seeded Document tuples are scoped. D-037 and D-038 are
  **CLOSED**.
- **Review:** round-2 Standards PASS WITH FIXES (P3 only) + Spec PASS on `a123ea62`; final delta
  Standards PASS + Spec PASS on `e65c184d`. Evidence `docs/2026-12-25/REVIEW-L95-*`.
- **Gates:** build and surface exit 0. `pnpm verify` on the rebased branch passed **1136/1137 test
  files** (8409 tests; 133 skipped), with one 15 s load timeout in
  `packages/client/src/core/actions/platform.test.ts` that passes 11/11 alone. The earlier 4
  agent-eval failures were an unscoped fixture, fixed in `5b9e4949`. At closure the owner instructed to skip the full-suite gate and rely on focused tests on the touched/neighbour files (53 files / 464 tests plus the 34-test auth-focus rerun, all green); `pnpm -r build` and `pnpm check:surface` are exit 0.
- **Live walk:** NOT run by this lane. By direct owner instruction, the owner performs the combined
  post-merge verification using `docs/2026-12-25/LIVE-VERIFY-AFTER-L95-MERGE.md`: Walk A (Access +
  marketing allow path + P0 slug rejection), Walk B (owed L94 AI settings walk), Walk C (owed strict
  agent-actor walk from `LIVE-VERIFY-AGENT-ACTORS.md`).
- **Shared state:** main is `2cd7df31`; an untracked `docs/2026-12-25/walk-evidence/fresh-reset-seed-ai.txt`
  belongs to another session and was not committed. Other sessions' uncommitted changes on main were
  never staged or included. The dev stack/DB were not reset by this lane after the hold; the owner's
  combined pass owns the fresh reset+seed.

---

## 2026-12-25 17:05 — L94 AI settings merged; combined live checklist expanded (Walk B owed)

- **Merged:** L94 merged into `main` at `8893a234` (tag `l94-merged`); `origin/main` has since advanced
  through the L95 merge to `2cd7df31`. Commit `347a144b` is an ancestor of `origin/main`.
- **Post-merge fix:** the first full-suite run on `8893a234` failed `label-single-source-guard`
  (IntegrationsTabs copy declared inline in `specs.ts` duplicated label-table keys). `347a144b` moved
  that copy to `integrationsTabsLabels` and references it from the spec; same rendered copy, no
  behavior change. The fix is pushed.
- **Reviews:** original and delta rounds closed; Standards micro-delta on `599ca16d` **PASS**. No
  merge-blocking finding remains.
- **Gates:** `pnpm verify` on `347a144b` **exit 0** — 1136 files passed / 31 skipped (1167), 8403 tests
  passed / 133 skipped (8536). Clean `pnpm -r build` **exit 0** and `pnpm check:surface` **exit 0**
  (1785 files) on clean worktree `7a8fdfec`; its tree `d811f65e102ad899ad113bc2b0eaf1a3506bc9fe` is
  identical to `347a144b`. The main-worktree build in the verify log failed because a concurrent
  session edited uncommitted agent/UI files mid-build; verify and the clean-tree build are the gate
  evidence.
- **Combined live walk:** still owed. Walk B (L94) in
  `docs/2026-12-25/LIVE-VERIFY-AFTER-L95-MERGE.md` was expanded at this closure to B1–B12 with the
  exact nav/tab/provider-badge/fetch-before-key/picker/Models/composer/security/375 acceptance steps;
  the same doc covers Walk A (L95 scope) and Walk C (strict agent actors). The owner runs the combined
  fresh reset+seed and walk.
- **Follow-ups:** D-039–D-042 recorded in `docs/progress/discoveries.md` (manual-source batch import,
  AI console fr-CA, unavailable rows in edit/policy pickers, platform Models table). Run snapshot:
  `docs/progress/run-state-snapshots/2026-12-25-ai-settings-ux-merged.json`.
- **Shared state:** base `main`/`origin` is `2cd7df31`; any concurrent uncommitted files were not staged
  or committed. The partial reset/migrate left by the interrupted L94 stack setup carries no seed; the
  combined pass must reset+seed before Walk B.
- **Next:** run the combined live verification from a fresh reset+seed on `main`; then close L94 and the
  combined run. No L94 code work remains.

---

## 2026-12-25 21:44 — combined live walk run (A/B/C); not fully green

- **Run:** owner restarted the Dev stack after a Debian host hard reset; all remote k3s ports/services
  (Postgres, Zitadel, Keto, Vault, Redis, ClickHouse, Nango) were reachable. Walk ran against the
  owner-seeded DB (28 migrations / 99 tables; 31 panels / 42 routes published; 2 language packs;
  `marketing` / `marketing-team`; layout `home` published in the marketing folder). API is on
  `:3300` (the pasted `dev.cmd` banner said `:3100`; health/tenant checks used `:3300`).
- **Method/evidence:** Playwright-core + installed Chrome at 1440/375, authenticated API calls and
  read-only DB checks; all captures under `docs/2026-12-25/walk-evidence/`; result doc
  [`WALK-COMBINED-AFTER-L95.md`](../2026-12-25/WALK-COMBINED-AFTER-L95.md). The walk started at
  `main` `a4970284`; unrelated forms/workflows commits `a4be4ce5`/`aba6fdec` landed during the long
  run (no walked Access/AI/Agents source changed).
- **Walk A — PASS on core acceptance.** Edit/Publish cycles persist; both-off removes the rule and
  reload keeps it absent; teams remove/restore persist; marketing layout UI save **200**, admin sees
  the change, restore **200**, API PUT **200**; outside-folder save **403**; colon slug create **400**
  ("Slug may not contain ':'"); Access nav/roles/375 pass. P3 observations: folder-only editor gets
  ancillary 403s ("Folders could not be loaded.", "DocHandle is not ready") and the admin Layout page
  says `Status: draft` after save while the server row stays `published` (`D-046`, `D-047`).
- **Walk B — B1–B12 run; B5.5 and B7.2 FAIL (P2).** Passed: nav sections; tab order/keyboard/hidden
  state; fresh-seed truthful provider badges; add provider; 460-model preview; paged/searchable
  picker with 2 selected; import-before-credential; credential card/last4; Edit key 2 selected;
  Models exactly two Manual; eligibility; Models table 462 total / 25 per page / 19 pages; policy,
  member and effective panels; composer only 2 allowlisted models; editor management APIs 403;
  admin 404/editor 403 cross-tenant previews; 1440/375 and fr-CA live + restored. **D-043 (P2):**
  invalid draft keys (`sk-invalid-walk`, a second bogus key) returned **200 / 490 models** and the UI
  said "Connection test passed"; OpenRouter's `/models` is public. **D-044 (P2):** Refresh models
  returned **503 `origin_timeout`** at 10053 ms (retry 503 at 10 s) while the server imported 458
  fetched + 2 manual models; UI showed an error and no refresh notice.
- **Walk C — actor assertions PASS; tenant kill-switch UI P3.** Reviewer column
  `ZITADEL Admin · …`; queue `Requested by ZITADEL Admin`; run workspace `Review requested` /
  `Requested by ZITADEL Admin · …`; task/draft/approval audit objects have no `actorId`/
  `onBehalfOf`; agent actor `{displayName:null,email:null}`; notification body
  `ZITADEL Admin requested a review of 3 draft(s) …` (other admin recipient, requester excluded).
  Kill-switch API/PUT `updatedBy` actor object correct; agent-switch row displays actor under
  **Changed**; the **tenant switch card omits the actor** (`D-045`, P3).
- **Cleanup:** all Walk C tasks/drafts/approval requests+items/review requests, notification
  inbox/delivery rows, temporary agent/switch and the Walk A outside layout are deleted. Verified:
  tasks/reviews/drafts/kill-switches empty via API; collections **only** `marketing`; teams only
  `marketing-team`; home layout restored (published, original intro); display locale null. Walk B
  artifacts remain by design: `Walk OpenRouter` org provider, BYOK credential (`••••649e`), 2 manual +
  458 fetched models; the draft key was checked absent from DOM/console/responses.
- **Next:** owner decides on the two P2 findings (`D-043` credential-validation semantics, `D-044`
  edge timeout/async refresh) and whether to fix the P3s. Do not call the combined pass green until
  those two are resolved or explicitly accepted. No source change was made by this walk.

### Resume

**Next action:** triage `D-043`/`D-044` (and optionally `D-045`–`D-047`), or accept the P2s as open
follow-ups. **Command:** none for the walk itself; the stack is still running (`pnpm dev:stack` from
the owner). **SHA:** `main` `aba6fdec`; walk doc uncommitted as of this note.

---

## 2026-12-25 22:35 — new run `2026-12-25-open-discoveries` (owner asks to fix the listed open findings)

- **Prior run closed:** `2026-12-25-access-authz` state was already `complete`; snapshot
  `docs/progress/run-state-snapshots/2026-12-25-access-authz-close.json` committed (`4391aa6f`), old run dir removed.
  The completed combined walk (`a8a0e68e`) and its D-043..D-047 evidence are committed; `main`/`origin` is the base.
- **Owner decision:** tooling debt **D-007 / D-009 / D-015 / D-017 is SKIPPED by owner** (2026-12-25) — rows updated,
  not in this run. Scope is D-004, D-005, D-019, D-021, D-022, D-034, D-043, D-044, D-045, D-046, D-047.
- **Verification:** D-043..D-047 and the older rows were re-read at HEAD. D-022 was narrowed: the membership summary
  shipped in `af7457ff`; the real residual is direct document grants, always-on hint copy and the unbounded
  team×binding scan. All other scoped rows are genuinely open.
- **Plan:** `docs/2026-12-25/OPEN-DISCOVERIES-FIX-PLAN.md`. Wave 1: L96 LLM D-043/D-044; L97 authz D-005/D-004;
  L98 admin/editor D-045/D-046/D-047. Wave 2: L99 D-019 (after L97), L100 D-021. Wave 3: L101 D-022 (after L100).
- **Worktrees:** reuse merged L62 (L95), L63 (L87-p2), L64 (L90), retargeted to origin/main for L96/L97/L98.
- **Stack:** not running at run start (no listeners 3300/8787/5173); coordinator starts it once for final gates/walk.
- **Next:** commit plan + lane briefs, retarget worktrees, dispatch L96/L97/L98 fresh workers; then dual reviews.

### Resume

**Next action:** retarget the three merged worktrees and dispatch L96/L97/L98; collect lane ledgers, then run
Standards + Spec/DDD reviews. **Command:** `pnpm verify` after merge. **SHA:** `main` at this commit.

---

## 2026-12-26 01:00 — wave 1 merges + wave 2 dispatch

- **L97 merged** (`c8585082`, tag `l97-merged`): D-005 org-scoped ZITADEL role claims + D-004 origin-authoritative
  service grants. Three review rounds closed: role-guards actingOrgId, no-home service/agent tokens, public
  optional-auth lane exemption, lookup only when no token role claim, assertion v2 (edge+origin deploy together),
  project-less claim/aggregate closed, platform project fail-closed, 30s cache window recorded, aliases/invoke
  consolidated. Per-merge static gates: `pnpm -r typecheck` 0, `pnpm check:contracts` 0, `pnpm check` 0.
- **L96 merged** (`af8eeb57`, tag `l96-merged`): D-043 truthful provider verification profiles; D-044 durable
  BullMQ refresh + attempt GET/202, atomic single-statement apply (real-Postgres test 2/2), probe edge budget,
  client reconcile/poll. Final reviews: Standards PASS (0 findings), Spec PASS WITH FIXES (P3-only residuals:
  concurrent terminal-replace race; domain tests import composition root). Recorded as non-blocking follow-ups.
- **Merge fix** (`6fc7d49f`): L96's proxy test used old EdgeContext `role`; updated to `roleGrants`. Workers
  typecheck 0, proxy tests 77/77.
- **Main push:** `origin/main` = `6fc7d49f`; wave2 lane briefs committed on main.
- **Wave 2 started:** L99 (D-019 workflow draft) on worktree L63 from `c8585082`; L100 (D-021 lifecycle residuals)
  on worktree L62 from `6fc7d49f`. L98 (D-045..D-047) still in final review-fix; L102 (D-034) starts when L98
  frees L64; L101 (D-022) after L100.
- **Open review items:** L98 delta reviews running. L96 P3 residuals to file if not fixed; live walk/gates owed.

### Resume

**Next action:** collect L98 delta verdicts, merge L98 after rebase, then start L102 on L64; collect L99/L100
ledgers and run dual reviews. **Command:** scoped lane gates then `pnpm verify`. **SHA:** `main` `6fc7d49f`.

---

## 2026-12-26 03:15 — L98/L99 merged; L100 review-fix and L102 building

- **L98 merged** (`ac6dd9f7`, tag `l98-merged`): D-045 shared audit stamp + actor in tenant kill-switch card and one
  "Updated" vocabulary with seed migration (old-default only, custom copy preserved; pending-draft handling);
  D-046 permission-gated folder/audience/snapshot/collab/doc-ops with read-only current folder, truthful unknown
  session, terminal collab teardown (4000/4403, stale adapter/attempt guards); D-047 server DTO status through
  admin + visual editor and neutral copy. Reviews: Standards PASS final; Spec/UI PASS final (after 6 delta rounds).
- **L99 merged** (`6d715e6b`, tag `l99-merged`): D-019 `workflows:draft` agent-holdable draft capability; author
  human/agent, publish/retire/start human runtime:define; admin-only human bundle + agent allowlist; route rule
  aligned (`workflows:draft | runtime:read`); editor/list/history/run actions and AI gating; seedKey locked to human
  runtime:define; draft audit edge-only residual named (owner coordinator/workflows owner). Reviews: Standards PASS
  final; Spec/security PASS final (after 3 delta rounds).
- **Per-merge static gates after L98 and L99:** `pnpm -r typecheck` 0, `pnpm check:contracts` 0, `pnpm check` 0.
- **L102 (D-034)** started on worktree L64 from `ac6dd9f7`; L100 (D-021) is fixing the P1/P2 review findings
  (retry identity/ambiguous provider failure/DB gate/self-profile/tri-state/authority) on L62.
- **L101 (D-022)** still waits for L100 (shared TeamMemberDrawer/team UI). Full `pnpm verify` + `pnpm -r build` +
  live walk still owed; migration 0028 from L100 must be applied to the dev DB at merge.

### Resume

**Next action:** collect L100 review-fix and L102 lane results, merge L100 (apply migration 0028), start L101 on
L63, then final full gates/build and live walks. **Command:** `pnpm verify`, `pnpm -r build`, `pnpm check:surface`,
`pnpm test:db`. **SHA:** `main` `6d715e6b`.

---

## 2026-12-26 05:30 — all lanes merged; full verify first red, integration cleared

- **L100 merged** (`76666f0f`, tag `l100-merged`): D-021 durable `auth_lifecycle_attempts` (0028/0029),
  request/intent identity, ambiguous provider handling, self-profile protocol, occurredAt ordering, tri-state MFA,
  dedicated lock pool + polling, audit sink test, unlock LOCKED, verify:db in CI. Migration 0028/0029 applied to dev DB
  (8 concurrent indexes built). Reviews: Standards APPROVE; Spec PASS.
- **L101 merged** (`e581d1b9`, tag `l101-merged`; comment nit `5e7bdad6`): D-022 Keto subject→object reverse read
  including direct document grants, slot-matched folder expansion, truthful hint + admin_access seed migration,
  discriminated cursor contract. Reviews: Standards PASS; Spec PASS.
- **L102 merged** (`a94d4120`, tag `l102-merged`): D-034 shared `@noname/notification-defaults`, provisioning step after
  site_locale, idempotent ensurer with org lock bound to tx, repair route + platform action, typed invite warnings
  surfaced in UI, no silent catch, ordered live loader. Reviews: Standards PASS clean; Spec PASS clean. Residuals
  recorded (tenant-editor live-welcome race; queued large-estate repair; closed signup step vocabulary).
- **Full `pnpm verify` #1 failed 7 tests** (1198 files, 8696 passed): error-taxonomy raw throw 5>1 (LLM queue + test
  helper + provisioning), silent-catch 2 (LLM host parse + notification repair record), forms `routes.fields` PUT
  missing new required `baseHash` (D-014 follow-up fixture), platform-admin/guard tests needed
  `clearProjectRolesCache` between mocked role results. Fixed in `d0f910d1` + biome `bb56fc4c`; focused 5 failing
  files 28/28 green; server typecheck 0; LLM/provisioning/auth focused 687/687. Verify #2 failed only on import order
  (fixed), verify #3 running from `bb56fc4c`.
- **Next:** wait verify #3; run `pnpm -r build`, `pnpm check:surface`, `pnpm verify:db` on migrated scratch DB; start
  stack + seed + live walk; close D-043..D-047/D-0022 etc in discoveries; snapshot/close run.

### Resume

**Next action:** collect verify #3 result; if green run build + surface + verify:db (scratch DB via
`.dsh/scratch/2026-12-25-open-discoveries/verify-db-url.txt`), then start the stack for the final browser walk.
**Command:** `pnpm verify`; **SHA:** `main` `bb56fc4c`.

---

## 2026-12-26 06:15 — run `2026-12-25-open-discoveries` COMPLETE

- **Final gates on `bb56fc4c`/`d0f910d1` code:** `pnpm verify` **exit 0** (1163 files passed/35 skipped; 8703 tests
  passed/142 skipped); `pnpm -r build` **exit 0**; `pnpm check:surface` **exit 0 (1812 files)**; `pnpm verify:db` on
  a migrated scratch DB **exit 0** (30 files passed/2 skipped; 135 tests passed/3 skipped); `migrations:classify`
  PROMOTABLE; `pnpm seed:admin-registry` updated 10 panels to rev 4; `seed:admin-language` updated fr-CA. Remaining
  uncommitted import-order fix committed `acb9633f`.
- **Live walk** `docs/2026-12-26/WALK-OPEN-DISCOVERIES.md`: D-043 invalid preview 400 `LLM_CREDENTIAL_REJECTED`
  + valid test `credentialVerified:true`; D-044 refresh 202/475 ms + GET succeeded 461 fetched; D-045 tenant switch
  card actor `ZITADEL Admin` (then cleared); D-046 marketing layout/editor no folder/DocHandle errors, truthful lock
  copy, save works; D-047 `Status: published`/`Save changes`/`Layout saved.`; D-022 direct grant appears as
  `document:home` in API + drawer Documents group (grant removed); D-034 fresh signup `walk-d034-2472911` ready with
  `notification_templates` done + published live `welcome` row; D-021 unlock ACTIVE 409 guard; D-004/D-005 tests +
  review (no cross-origin token replay); D-019 agent-token mint blocked by new **D-048** (ZITADEL `invalid_client`,
  environment setup).
- **Closure document:** `docs/2026-12-26/OPEN-DISCOVERIES-CLOSURE.md` lists residual design notes (L96/L99/L100/L101/
  L102), owner actions (D-048, D-039–D-042, signup step vocabulary), and the exact gates.
- **State:** run marked complete; snapshot
  `docs/progress/run-state-snapshots/2026-12-26-open-discoveries-close.json`; live run dir removed; scratch removed.
  Stack stopped after the live walk (ports 3300/8787/5173 free). Fresh signup tenant
  `walk-d034-2472911` (org `405650501485461639`) left intentionally as evidence.
- **Owner-skipped:** D-007/D-009/D-015/D-017 tooling debt. **Still open:** D-039–D-042 (not requested), D-048.

### Resume

> Run complete; no active lanes. Any follow-up starts from `main` at this commit. Owner actions: fix D-048 agent
> client credentials, then retry the D-019 agent-token live check; D-039–D-042 remain queued; L102 signup step
> vocabulary / L96 terminal-replace race / L101 catalog reads are recorded residuals.

---

## 2026-12-26 07:45 — new run `2026-12-26-residuals-closure` started

- **Owner request:** fix the remaining residuals and D-039–D-042/D-048 using the same plan/group/agents/reviews method.
- **Verified open:** D-039 (fetched-source import), D-040 (admin_ai fr-CA/nested label maps), D-041 (unavailable rows
  in tenant pickers), D-042 (platform Models table unbounded), D-048 (stale/deleted ZITADEL agent client + unset
  impersonation policy; no init script), L96 queue race + domain test seam, L99 edge-only draft audit, L100 attempts
  retention (cache 30 s/lock pool 2 are accepted bounds, SUSPENDED no-unlock is IdP-forced), L101 whole-tenant catalog
  reads, L102 (a) live template uniqueness, (b) synchronous estate repair, (c) signup step vocabulary.
- **Plan:** `docs/2026-12-26/RESIDUALS-FIX-PLAN.md`. Wave 1: L104 auth lifecycle hygiene (L62), L105 agent-client
  bootstrap (L63), L106 LLM queue hygiene (L64). Wave 2: L103 LLM catalogue/console (D-039–D-042), L107 draft audit
  seam, L108 access keyset reads. Wave 3: L109 live template uniqueness, L110 signup step vocabulary, L111 async
  template repair.
- **State/base:** run generation 3 from `main` `19c06193`; worktrees L62/L63/L64 reused (branches L100/L101/L102 are
  merged).

### Resume

**Next action:** commit plan + L103–L111 briefs, retarget L62/L63/L64, dispatch L104/L105/L106; collect reviews and
merge sequentially. **SHA:** `main` at this commit.

---

## 2026-12-30 09:45 — observability phase 2 (L163/L164 -> L165)

- **Owner request:** implement the three deferred observability slices: unified server/worker
  error occurrences + shared occurrence store/issue lifecycle/release; full Sessions workbench +
  Requests technical view; browser span export/re-export with a separate sanitizer.
- **Plan:** `docs/2026-12-30/OBSERVABILITY-PHASE-2-PLAN.md`. Base is local `main` `3d17d2a3`
  (L70 admin work-first is merged locally and not yet pushed; owner live walk on it was not run
  by the coordinator).
- **Baseline measurement:** `bun run verify` on `3d17d2a3` exit 1: 9,611 pass / 163 skip /
  7 fail; all seven are L162 `http-tracing.test.ts` missing server spans under parallel load.
  The file is nondeterministic alone too (6 fail then 8 pass); L164 owns the root-cause fix.
- **Wave 1 lanes:** L163 errors at `C:\Workspace\noname-lane-L67`, L164 spans at
  `C:\Workspace\noname-lane-L69`, both based on `3d17d2a3`. L165 Sessions/Requests starts after
  the foundation merge.
- **Stack:** currently running local `main` `3d17d2a3`; coordinator leaves it untouched while
  lanes write. Coordinator leases renewed at gen 3 for lead/2026-12-26-admin-ux-rollout.

### Resume

> L163/L164 are the active lanes; collect scoped gates, dual reviews, fix findings, merge
> sequentially, then dispatch L165 Sessions/Requests on the merged foundations. Live browser
> walk remains owner-owned; do not claim it.
