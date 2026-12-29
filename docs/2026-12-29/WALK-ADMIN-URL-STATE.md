# Walk — admin and app URL state / deep links

**Status:** **OWED — DOCUMENT ONLY, NOT WALKED.** The owner will run this in a combined live pass later.

**Date:** 2026-12-29 (America/New_York). **Merged:** `main @ e1ff74df` (independent review follow-up fixes
on the same line of work; use current main when walking). **Scope:** shared location/URL-state layer and
the surfaces listed below.

**Setup:** run against the merged `main` SHA on a healthy stack in the DSH sidebar browser (or the owner's
combined walk session). This lane adds no schema or seed change; reset only if the combined wave requires it.
Use an org with flags, a replay session, a trace, one route, one layout and one workflow. Sign in with a
role that can open the flags and platform surfaces. Record URL, screenshot and result for each row.
`Evidence` stays blank until the walk actually runs.

| ID | Surface | Action | Expected | Result | Evidence |
|---|---|---|---|---|---|
| URL-01 | Flags `/admin/settings/flags` | Open with `?q=checkout&status=active&type=boolean&cursor=ignored&page=9` | Search/status/type restored; list starts at page 1; `cursor`/`page` removed from URL; unrelated params preserved |  |  |
| URL-02 | Flags | Type a query, wait for debounce; type another and press Enter | URL `q` updates after debounce; immediate Enter wins; no stale debounce value restores the old query |  |  |
| URL-03 | Flags | Change Status/Type, Clear, then Back/Forward | Each filter writes immediately; Clear removes only flag filters; history returns the prior filter view |  |  |
| URL-04 | Flags | Reload a filtered URL | Filters restore; the pager starts at page 1; controls hide on a single page |  |  |
| URL-05 | Replay `/admin/settings/replay` | Open a row, reload, then Back | Row selection is in `?session=`; reload plays the same session; Back clears the player |  |  |
| URL-06 | Traces `/admin/settings/traces` | Open with a valid `?traceId=`; click another row; clear/Back | Deep link loads the detail; row click writes `?traceId=`; Back hides the detail; a malformed id is ignored |  |  |
| URL-07 | Traces | Reload a deep-linked detail | Same trace detail loads; no duplicate/corrupt state in the header |  |  |
| URL-08 | Platform `/admin/platform` | Open Languages on a tenant, reload, then toggle it closed | `?tenant=<orgId>` is written and survives reload; closing removes it; Back behaves as expected |  |  |
| URL-09 | Agents `/admin/agents/runs/:runId?requestReview=1` | Open with a review hand-off, wait for success, then reload | Review request is made once; `requestReview=1` is removed after success; reload does not request again |  |  |
| URL-10 | Agents `/admin/agents/create?agentType=site_builder&prompt=...` | Open the URL and reload | Agent type and prompt deep link prefill correctly |  |  |
| URL-11 | Content `/admin/content?q=...&entry=page%3Ae1` | Open the deep link; close the editor; edit dirty then use Back/Forward and Cancel | Filters and editor are in the URL; reload keeps both; unsaved changes confirm and Cancel restores the editor URL and values |  |  |
| URL-12 | Routes `/admin/routes/:id`, layout `/admin/layout/:template?segment=...`, workflow `/admin/workflows/:id` | Click list rows and use direct URLs | Rows navigate in-app; deep links render the right detail; Back/Forward update the editor without a full reload |  |  |
| URL-13 | Public edit/preview | Open a storefront page with `?edit=true` and an admin preview URL with `?previewAudience=` | Edit mode and preview read from the URL; redirects preserve the path/query; no console errors |  |  |
| URL-14 | Flags, Replay, Traces or Platform | Append an unrelated query parameter (`?from=walk`) and navigate within the surface | Unrelated parameter survives writes; the URL has no leaked cursor/token in the address bar (content and agent hand-off URLs own their full query shape) |  |  |

**Follow-ups found during this walk:** record here; a failed row reopens the lane. The flags pagination at
1,000 flags remains the separate `feat/flags-scale-ab` lane's acceptance concern.
