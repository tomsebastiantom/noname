# lead-admin-url-state — shared URL state and app deep links

**State:** final gates done; ready to commit docs update and merge
**Branch / SHA:** `lane/L147-admin-url-state` @ `58cb2a0a` (includes main `396602f3`; final review commit follows)
**Wave:** owner-directed follow-up to admin UX rollout
**Owns:** `packages/client/src/platform/app-navigation.ts`, `app-url-state.ts`, and admin/public URL-state consumers
**Updated:** 2026-12-29T06:55:00Z

## Done

- Planned the shared URL-state layer and migrated replay, traces, platform tenants, content, agents,
  pages/routes, layout, workflow, access, public edit/preview and auth-adjacent URL readers.
- Added generic `useAppUrlState` / `useAppQueryParam` over the app location store, with tests for parsing,
  push/replace, unrelated-param/hash preservation, `popstate`, guard and normalization.
- Merged flags Slice A from `main` (`b03c85a1`) into this lane and migrated flags' filters to the shared
  layer; fixed stale-debounce revert in flags search.
- Added traces URL deep-link tests and platform tenant URL write/clear test.
- Merged the other lane's Slice B (`6f49d19a`, flags evaluation cache/targeted lookup) and the L146
  list-state sweep (`396602f3`) into the branch; resolved the flags-url and mock-adapter conflicts in
  favour of both changes. No conflict remains.

## In flight

- Commit the lane (feature + decision/walk/progress records), squash-merge the reviewed change set onto
  `main`, and record the merge SHA.

## Next

1. Commit this lane with the decision, walk and progress records.
2. Switch to `main`, squash-merge the lane (all gates below are on this tree), and record the merge SHA.
3. Release the L147 worktree reservation after the merge.

## Self-review (two axes; no sub-agents per owner instruction)

**Standards.** Final `bun run check:contracts`, `bun run lint` (3,128 files), and
`bun run format:check` (3,198 files) pass. `bun run verify` first exposed eight unformatted files
(Slice A files from `main` plus my latest test edit); `bun run format` fixed them, and the subsequent
contracts/lint/format gates pass. Findings fixed in review: trace copy read the old state id rather than
the URL id; a stale trace error could render under a different deep-linked id; flags' pending debounce
could overwrite an external URL q change (guarded and regression-tested); the agent composer's prompt
state now follows a different deep link; LoginForm stays a read-once auth boundary rather than a
partially reactive search state. Housekeeping: dead `getPathname`/`getAppSearch`/`useAppSearch` exports
removed after the flags migration. Boundary kept and documented: full-document auth/preview/external
navigations remain direct browser navigation; the content and agent-run serializers own their full
query shape, while flags/replay/traces/tenant use param-preserving `withAppQuery`.

**Spec.** The requested shared generic URL layer exists (one location store, typed generic hook and
query-param hook, pure query helpers) and every in-app URL state surface found in the client was moved
onto it: flags, replay, traces, platform tenant, content, agents, routes, layouts, workflows, access,
public edit/preview reads and auth path-building. Deep links that were read-only are now written for
traces and platform tenant; page/layout list rows use in-app navigation; flags canonical cleanup and
pagination-param removal remain; no URL state was added to public contracts or server routes. The
owner's no-live-walk instruction is honoured: walk checklist only, no claim of a walk. No sub-agents
were used. Unresolved findings: none in the code; the only full-suite failures are environment/test-host
artefacts recorded under Gates.

## Decisions

| Date | Decision | Options considered (incl. OSS precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-29 | URL-state architecture | (A) per-screen helpers/handlers; (B) add a search-param/router library; (C) shared location store + typed generic hook with domain parse/serialize. Precedent: Next.js `useSearchParams`/`router.replace`, React Router `useSearchParams`, TanStack Router validated search. | **C** | One implementation of history/popstate/preservation, no dependency, domain schemas stay owned by each screen. | Revert lane commits. |
| 2026-12-29 | Scope boundary | (A) make every URL read/write a hook; (B) migrate in-app state and leave full-document auth/preview/external redirects as document navigation. | **B** | Auth callbacks, OAuth, preview exit/reload and external form redirects are cross-document boundaries, not in-app state; their path/query building uses shared helpers. | Revert per migrated consumer. |
| 2026-12-29 | Navigation rules | (A) push every change; (B) replace for filters/canonical cleanup, push for selection/detail. | **B** | Matches browser expectations and existing replay/content behaviour; avoids history spam while keeping Back useful for selections. | Per-call `{replace}` option. |
| 2026-12-29 | Flags canonical URL | (A) keep URL after user filters only; (B) rewrite URL via generic hook on filter state change, dropping stray cursor/page. | **B** | Keeps shareable URLs clean and prevents cursor/page aliases; unrelated params still preserved. | Revert flags URL adapter. |

## Gates

| Gate | Command | Exit | Counts |
|---|---|---|---|
| Shared URL state tests | `bun --no-env-file test packages/client/src/platform/app-url-state.test.tsx --config vitest.config.ts` | 0 | 6 pass |
| Flags admin tests | `bun --no-env-file test packages/client/src/admin/components/flags/FeatureFlagsAdmin.test.tsx packages/client/src/admin/components/flags/flags-admin-parity.test.ts --config vitest.config.ts` | 0 | 27 pass |
| Traces + tenant tests | `bun --no-env-file test packages/client/src/admin/components/traces/TracesAdmin.test.tsx packages/client/src/admin/components/platform/PlatformTenantsAdmin.test.tsx --config vitest.config.ts` | 0 | 14 pass |
| Content URL tests | `bun --no-env-file test packages/client/src/admin/components/content/content-admin-url.test.ts packages/client/src/admin/components/content/ContentEntryAdmin.session.test.tsx packages/client/src/admin/components/content/content-entry-editor.test.tsx packages/client/src/admin/components/content/content-entry-list-pager.test.ts --config vitest.config.ts` | 0 | 18 pass |
| Public + migrated surfaces | `bun --no-env-file test packages/client/src/core/components/FormBlock.test.tsx packages/client/src/signup/SignupForm.test.tsx packages/client/src/auth/callback-page.test.tsx packages/client/src/platform/use-app-page-loader.test.ts packages/client/src/platform/use-app-page-loader.boot.test.tsx packages/client/src/platform/use-app-page-loader.not-found.test.tsx packages/client/src/platform/use-app-page-loader.order.test.tsx packages/client/src/admin/components/replay/SessionReplayAdmin.test.tsx packages/client/src/admin/components/platform/PlatformTenantsAdmin.test.tsx packages/client/src/admin/components/content/ContentEntryAdmin.session.test.tsx packages/client/src/admin/components/agents/agent-surfaces.test.tsx packages/client/src/admin/components/pages/PageEntryAdmin.test.tsx packages/client/src/admin/components/layout/LayoutEntryAdmin.test.tsx packages/client/src/admin/components/layout/LayoutEntryAdmin.detail.test.tsx --config vitest.config.ts` | 0 | 135 pass |
| Final affected tests | `bun --no-env-file test packages/client/src/platform/app-url-state.test.tsx packages/client/src/admin/components/flags/FeatureFlagsAdmin.test.tsx packages/client/src/admin/components/traces/TracesAdmin.test.tsx packages/client/src/admin/components/agents/agent-surfaces.test.tsx --config vitest.config.ts` | 0 | 73 pass (incl. new external-q debounce guard) |
| Contracts / lint / format | `bun run check:contracts`; `bun run lint`; `bun run format:check` | 0 | 0 wire-named leaks; 3,128 lint files clean; 3,198 formatted |
| Repo-wide typecheck | `bun run typecheck` | 0 | all packages; client 846 files clean |
| Final merged-tree gates | `bun run check:contracts`; `bun run lint`; `bun run format:check`; `bun run typecheck` | 0 | 0 wire-named leaks; 3,132 lint files clean; 3,202 formatted; typecheck exit 0 (on `58cb2a0a` + merge of Slice B/list-state) |
| Full verify (earlier tree) | `bun run verify` | 1 | **9,569 pass / 159 skip / 6 fail** across 1,272 files (413.98s). Five source-scan tests timed out under load; isolated rerun of all five = **13 pass / 0 fail**. The sixth (`scripts/dev-cli.test.mjs` "CLI rejects unknown…") asserts the checkout is on `main`; it ran from this feature-branch worktree and reported `worktree path … is on branch lane/L147-admin-url-state, not main`. Environment/tooling, not a product code failure. |
| Final full test pass (merged tree) | `bun --no-env-file test --timeout=60000 --parallel packages scripts` | 1 | **9,594 pass / 159 skip / 1 fail** across 1,275 files (216.70s); the only failure is the same branch-name-sensitive `scripts/dev-cli.test.mjs` CLI test. Log: `.dsh/final-tests-url-state.log`. |

## Evidence

- No live walk run per owner instruction; [WALK-ADMIN-URL-STATE.md](../2026-12-29/WALK-ADMIN-URL-STATE.md) created for the later combined pass.
- Architecture/decision record: [DECISION-ADMIN-URL-STATE.md](../2026-12-29/DECISION-ADMIN-URL-STATE.md).
- Full verify log: `.dsh/verify-url-state-2.log`; isolated timed-out test rerun: 13 pass / 0 fail.
- Latest main merged before final gates: `4633365f` (includes flags Slice A `b03c85a1`).
- Later main merges: `6f49d19a` (Slice B) and `396602f3` (list-state sweep). Post-merge targeted tests:
  **126 pass / 0 fail** across 10 files (shared URL state, flags, traces, replay, platform tenant, content,
  agents, pages, layouts). Flags server/client group: **172 pass / 1 fail** where the only failure was
  `evaluation-retention.test.ts` expecting env value 7 under parallel env mutation; isolated rerun of that
  file: **6 pass / 0 fail**. No code change was needed for either. Final contracts/lint/format/typecheck all
  exit 0 on `58cb2a0a` (with latest main `396602f3`).

## Blockers

- None. Live walk deferred by owner to a combined pass.

## Resume here

> On `lane/L147-admin-url-state`, commit the working tree, squash-merge to `main` after verifying the
> latest `main` has not advanced again, and record the pushed/merged SHA. Do not edit the other lane's
> `feat/flags-scale-ab` worktree (`C:\Workspace\noname`). Walk checklist is in
> `docs/2026-12-29/WALK-ADMIN-URL-STATE.md`; live walk stays pending by owner instruction.
