# Walk — Flags inactive display and archive safety

**Status:** PASSED (12/12 checks)
**Date:** 2026-12-29
**Commit under test:** `e15ef73a` (fix(flags): apply review findings and require deactivation before archive)
**Stack:** generation 34; the stack metadata reported `c623aadb`, while the local API/client dev processes were serving the working tree that included `e15ef73a` (verified by the new labels/buttons and API guards actually observed). Stack healthy at the start of the walk.
**Fresh reset:** false
**Admin registry seed:** refreshed `admin_flags` panel to revision 8 so the new flat labels (`notServingLabel`, `deactivateFlagLabel`, `deactivatingLabel`) were in the seeded layout document.
**Method:** Playwright headless Chrome fallback (the DSH sidebar desktop path was unavailable earlier in this session due to app-access timeout).

## Checks

| Check | Result | Evidence |
|---|---|---|
| Live API refuses archiving an active flag | PASS | `DELETE /api/flags/:id` → **409**, code `CONFLICT`, flag still `active` |
| Live API refuses `status=archived` through updateFlag | PASS | `PUT /api/flags/:id {status:"archived"}` → **400**, code `VALIDATION_ERROR`, flag still `active` |
| Active flag offers Deactivate and not Archive | PASS | Detail editor shows “Deactivate flag”; no “Archive flag” button |
| Deactivated flag is inactive and shows Not serving | PASS | After Deactivate: status badge Inactive, value badge “Not serving” (no “On”) |
| Inactive flag offers Activate and Archive | PASS | Both buttons present after deactivation |
| Archive succeeds only after deactivation | PASS | Confirming Archive shows “This flag is archived”; Deactivate is gone; Archive button gone |
| Archived flag offers Unarchive and no Archive | PASS | “Unarchive” present, Archive absent |
| Unarchive returns the flag to inactive, not active | PASS | After Unarchive: Inactive, Activate + Archive present, Deactivate absent |
| Seeded flag restored to active with its value | PASS | After Activate: API reports `{status:"active", defaultValue:true}` |
| No console errors | PASS | `consoleErrors: []` after excluding the two deliberate refusal probes |
| No unexpected API errors | PASS | `bad: []` after excluding the deliberate 409/400 probes |
| No unexpected 4xx mutations | PASS | Mutation log: refused 409 + refused 400, then successful PUT(active) / DELETE(archive) / POST(unarchive) / PUT(active) all 200 |

## Flow

Active `show_summer_sale` (default `true`) → click **Deactivate flag** → Inactive + “Not serving” + **Activate flag** + **Archive flag** → click **Archive flag** → confirm dialog → Archived notice + **Unarchive** → **Unarchive** → Inactive again → **Activate flag** → Active. The fixture was left active with its original default value.

## Screenshots

- [Active flag detail with Deactivate (no Archive)](walk-evidence/flags-active-deactivate.png)
- [Inactive flag showing Not serving](walk-evidence/flags-inactive-not-serving.png)
- [Archived flag showing Unarchive](walk-evidence/flags-archived.png)

## Limits

- The stack's recorded SHA was older than the commit under test because other lanes had restarted the stack; dev watch/HMR was serving the current worktree, and the new behavior was directly observed in the live UI/API. A fresh stack restart at the exact SHA was not performed.
- Screenshots were captured best-effort after one earlier timeout under machine load; the final run completed all functional checks and the images above were written.
