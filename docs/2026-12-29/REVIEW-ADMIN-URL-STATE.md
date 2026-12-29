# Review — admin URL state (Standards + Spec)

**Date:** 2026-12-29 (America/New_York). **Reviewed commit:** `e1ff74df` (parent `396602f3`) on
`main`. **Reviewers:** two independent read-only sub-agents (`url-state-standards`,
`url-state-spec`) on the diff `git diff 396602f3 e1ff74df`; neither ran tests. The owner asked for
this independent review after the merge because the earlier review was a self-review.

**Outcome:** 16 findings (Standards 7, Spec 9), with one issue reported on both axes (duplicate trace
detail requests). All should-fix findings and the actionable judgement findings were fixed on a
follow-up branch from current `main`; the remaining judgement points are recorded as boundaries or
accepted behaviour below. No live walk was run; the owner-deferred checklist remains
[WALK-ADMIN-URL-STATE.md](WALK-ADMIN-URL-STATE.md).

## Standards

1. **S1 (should-fix) — duplicate trace-detail fetch.** `loadTracesAdmin` reset the list-owned
   `selectedTraceId`/detail spans while `TracesAdmin` derived the detail request from that same state;
   a deep-linked trace could be requested twice and flicker. Fixed: list refresh preserves the open
   detail; the URL is the only trigger; detail requests carry a token so a stale response cannot win.
2. **S2 (judgement) — preview/edit URL building still ad hoc.** The decision claimed full-document
   boundaries build their URLs with the shared helpers, but `previewTargetPath`,
   `editorUrlWithoutPreviewParams`, and the edit-mode exit used their own `URL` parsing. Fixed with
   `appLocationFromHref`/`withAppQuery`/`appLocationHref`.
3. **S3 (judgement) — coarse location subscription.** `useAppRoute` and `AuthBar` subscribed to the
   complete location, so query-only writes re-rendered the app shell. Fixed: `useAppPathname` is a
   pathname-string snapshot and the edit flag is a query-param hook; a regression test proves a
   query-only navigation does not re-render a pathname subscriber.
4. **S4 (judgement) — duplicated default normalizer.** `PlatformTenantsAdmin` reimplemented the
   hook's default tenant normalizer. Fixed: the default hook normalization is used.
5. **S5 (judgement) — stale status fields in the merged docs.** The decision claimed it was pending
   merge and the walk checklist had an unfilled merge SHA. Fixed in the records.
6. **S6 (judgement) — parent-failing cases not named.** The progress record listed pass counts but
   not the test cases expected to fail on the parent. Recorded below and in the progress ledger.
7. **S7 (judgement) — test-only helper export.** `appLocationFromHref` was exported only for tests.
   Fixed: production preview/URL builders now use it.

**Standards count:** 7 findings — 0 blocker, 1 should-fix, 6 judgement (all resolved or recorded).

## Spec

1. **A1 (should-fix) — preview target URL building.** The "no ad-hoc per-screen URL handling"
   requirement was not met by `editor/preview/preview-context.ts`. Fixed: shared pure helpers; the
   preview hook reads the current location through the shared location store.
2. **A2 (should-fix) — edit-mode exit.** `use-edit-page-orchestration.ts` hand-parsed the location
   to remove `edit`. Fixed with `withAppQuery`/`appLocationHref`.
3. **A3 (judgement) — auth/MFA destination query wrappers.** Post-login and MFA destinations still
   hand-built query strings. Fixed with a shared `appHref(path, query)` used by auth actions, session
   redirect, the page loader, the editor unauthorized redirect and the login reset navigation.
4. **A4 (judgement) — LoginForm query parsing.** `LoginForm` reads password-reset/MFA/signup fields
   once at mount. It now reads the location through the shared store; its domain params remain parsed
   by `viewFromSearch`. This read-once auth boundary is recorded in the decision.
5. **A5 (judgement) — agent-run hand-off URL duplicated.** The composer and run serializer each built
   the same run URL. Fixed with one `agentRunPath(runId, requestReview)` helper.
6. **B1 (judgement) — redirect return targets now preserve the hash.** This was an unrecorded
   consequence of using `appLocationHref` for return paths. Recorded in the decision; preserving the
   fragment is intended.
7. **C1 (should-fix) — account-security redirect validation.** `redirectPath.startsWith("/")`
   accepted protocol-relative `//evil.example`. Fixed with the existing `safeRedirect` helper for
   both the rendered continue link and the post-enrollment navigation; unit-tested.
8. **C2 (judgement) — beforeLeave contract wording.** The hook doc claimed the guard only runs for
   URL changes made outside the hook's setter. In practice `navigateApp` notifies through `popstate`
   for setter writes too; this matched the old content-screen behaviour. The doc is corrected.
9. **C3 (judgement) — trace deep-link reload duplicate/stale requests.** Same issue as S1; fixed and
   covered by action + component tests.

**Spec count:** 9 findings — 0 blocker, 3 should-fix, 6 judgement (all resolved or recorded).
**Worst Spec issue:** the platform-wide URL-handling invariant was incomplete for preview/edit and
auth destination building; account-security's redirect check also lacked protocol-relative
validation.

## Verification of the fixes

- Focused suite after fixes: **124 pass / 0 fail** across 13 files (shared URL state, traces action
  and component, preview, login form types, account security, agents, platform tenant, page loader,
  signup, auth callback, analytics).
- Final gates on the merged tree: contracts, lint (3,146 files), format (3,216 files) and full
  typecheck exit 0; full suite **9,647 pass / 160 skip / 1 fail** across 1,281 files. The sole
  failure is the branch-name-sensitive `scripts/dev-cli.test.mjs` CLI test running from the lane
  worktree, not a product test. Logs: `.dsh/review-fix-final-typecheck.log`,
  `.dsh/review-fix-final-tests.log`.
- New regression coverage: trace action list-refresh preservation and stale-detail token; trace
  component no-refetch on selection-state change; pathname subscription no re-render on query change;
  safeRedirect rejects `//`, absolute and scheme URLs.
- In-scope gap found while re-checking current `main`: `AnalyticsEventsAdmin` (added by the later
  L146 lane after `e1ff74df`) still parsed/wrote the URL itself. It was migrated to
  `useAppUrlState` in this follow-up; the L146 analytics tests remain green.

## Parent-failing cases (named per the operating contract)

- `packages/client/src/platform/app-url-state.test.tsx` — the shared-layer tests (new module; cannot
  import on the parent): round-trip/param-preservation, replace/push, `popstate`, blocked
  `beforeLeave`, query normalization, location subscription, pathname no-query-rerender.
- `packages/client/src/admin/components/traces/TracesAdmin.test.tsx` — writes `?traceId=` and loads
  once; malformed id ignored; stale error hidden; no reload on selection-state change. The parent
  `TracesAdmin` read the URL once and did not write it.
- `packages/client/src/admin/components/platform/PlatformTenantsAdmin.test.tsx` — writes and clears
  `?tenant=`. The parent kept the Languages disclosure in local state only.
- `packages/client/src/core/actions/traces.test.ts` — list refresh keeps the open detail; stale
  detail response ignored. Parent cleared the selection on list success and had no request token.
- `packages/client/src/admin/components/flags/FeatureFlagsAdmin.test.tsx` — an external URL `q`
  change survives a pending debounce. Parent could write the older debounced value back.

## Residual risk

- Full-document navigations remain direct browser navigation (OAuth, logout, post-login/MFA,
  preview exit/tab, external form redirects); only their URL construction is shared. `LoginForm`
  keeps a deliberate read-once auth parse.
- No live browser walk was run by owner instruction; the walk checklist is owed.
- `AnalyticsEventsAdmin` migration is covered by its existing tests and the shared hook tests, not by
  a live walk.
