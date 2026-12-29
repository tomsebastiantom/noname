# WALK-L157 — Analytics overview and person journey

**Walk:** `W-20261229-008` / `WS-20261229-008` (row labelled `L146` in the queue; ledger is `L157` because main's L146 is the list-state machine)
**Date:** 2026-12-29
**Result:** **PASS — 38/38 checks, 0 failed; 0 page errors, 0 console errors, 0 5xx responses.**

## Revision and environment

- Analytics workspace merged to `main` at `8e451d24`; follow-up fix `c25cb73f` for analytics ingest identity (see below).
- Final passing run: `main` at `bd27448c` (includes `c25cb73f`); shared stack generation **34**, launcher started at `c623aadb` at 14:35:51 ET and healthy at 14:36:39 ET. The shared dev stack hot-reloads from the main worktree while other sessions continued committing; the passing run therefore exercised the tree containing `75f71f3a`→`c25cb73f` and the current main UI.
- `freshReset`: **false** (no schema/seed change in this slice; admin registry was reseeded earlier for the new required Analytics panel labels).
- Route: `http://yogastore.localhost:5173/admin/settings/analytics`.
- Browser: Playwright Chromium (fallback path). The SDK intentionally excludes automated browsers in `packages/browser-sdk/src/core/privacy.ts`; the walk therefore sets the SDK's explicit Playwright test marker (`window.playwright = true`) and a normal Chrome user agent, otherwise no telemetry would be recorded and identity/recording checks would prove nothing. No product code is changed for the walk.

## Acceptance walk

Setup: logged in at `/login` as `admin@zitadel.localhost` (demo admin), loaded the storefront home to produce a signed-in page view, then opened Analytics. The identity fix below is required for that page view to carry a verified actor.

| Check | Result / observed evidence |
|---|---|
| Login as demo admin | PASS → `http://yogastore.localhost:5173/` |
| Landing tab | `Overview & Events` is tab 1, `aria-selected=true`; tabs are `Overview & Events \| People & Journeys` |
| Default window | `Last 7 days` visible |
| Summary cards + chart | PASS; final pass observed `4,019` events, `91` sessions, `1` identified person; `Events over time` and `Top events` present |
| Source filter | selecting `frontend` adds `?source=frontend`; summary changed `4,019 → 2,261`; event rows show `frontend` |
| Clear filters | removes `source=frontend` from URL |
| Event-type filter | entering `page_view` + Apply adds `?type=page_view`; summary `185` events; stream shows `page_view` |
| Date range | selecting `24h` adds `?range=24h`; summary `1,724` in 24h vs `4,019` in 7d |
| Pagination | `Page 1 · 50 per page · newest first`; Next → page 2; Previous → page 1 |
| Event properties | `Properties` disclosure opens readable JSON payload (`web_vital` / `LCP` observed) |
| People tab | selected; `/api/analytics/people` returns `admin@zitadel.localhost` / `ZITADEL Admin` / `404321864576401444`; “Recent identified visitors” card rendered |
| Person journey | selecting the recent visitor calls `/api/analytics/sessions` → person card, `7` sessions, recording badges and plain unrecorded session rows; selected `8404fc98-f698-4b7a-8c27-c9831633c333` with **Recording** |
| Session timeline | selecting session loads `/api/analytics/events?order=asc` with **26 events**, oldest-first timestamps (`2026-12-29T19:43:09.615Z <= ...`) and timeline metadata |
| Direct session lookup | searching the session UUID calls sessions + oldest-first events independent of the window; exactly one session returned, 26 events |
| Replay handoff | `Open recording` href `/admin/settings/replay?session=8404fc98-f698-4b7a-8c27-c9831633c333`; clicking opens `/admin/settings/replay?session=...` |
| rrweb playback | `.rr-player` mounted with bounding box **700×656**; Replay detail showed `22 rrweb events` and its interaction timeline |
| Browser health | 0 page errors; 0 console errors; 0 responses ≥500 on the passing run |

Screenshots and machine-readable output: [`walk-evidence/`](walk-evidence/):
`analytics-overview.png`, `analytics-filter-source.png`, `analytics-filter-type.png`, `analytics-properties.png`, `analytics-people-recent.png`, `analytics-person-journey.png`, `analytics-session-recorded.png`, `analytics-replay.png`, `analytics-walk-results.json`.

Example replay URL from the pass: `http://yogastore.localhost:5173/admin/settings/replay?session=8404fc98-f698-4b7a-8c27-c9831633c333` (dev data; retention may remove it later).

## Defect found and fixed during the walk

The first People run had no identified visitors. ClickHouse showed `373 user_identified` events but **0 events with `meta.userId`**. The browser sent a valid bearer on `/api/analytics/track`, but `packages/workers/src/routes/route-manifest.ts` marked SDK ingest `public: true, optionalAuth: false`, so the edge never parsed it and signed `x-user-id: ""`; the server intentionally strips browser-supplied identity before ingestion. `packages/server/src/domains/analytics/browser-ingest.ts` expects the edge's verified actor.

**Fix (commit `c25cb73f`):** set `optionalAuth: true` for `/api/analytics/track`, `/api/analytics/error`, and `/api/analytics/replay`; a presented bearer is validated at the edge and the actor asserted to the origin, while anonymous callers still reach the public route with an empty actor. Tests added in `route-manifest.test.ts` and `proxy-identity.test.ts`: 125 pass / 0 fail across the four worker route test files. After the fix, live ClickHouse showed `withUserMeta: 6` and `/api/analytics/people` returned the admin with directory email/name, enabling the rest of the journey walk.

## Verification notes / honesty

- Independent dual Standards+Spec code review has **not** been done; the owner's earlier instruction was no agents, so this round has self-review only. One self-review finding (a duplicated `AnalyticsSummary` server shape) was fixed before the merge; tests and the live walk found the ingest identity defect above. Per the operating contract an independent review is still owed before this is treated as fully reviewed.
- Earlier walk attempts hit environment noise: stack restarts by another session, a transient Playwright response-body race, two momentary 502s during hot reload, and one `ERR_BLOB_OUT_OF_MEMORY`. The final clean rerun had none of these and is the evidence of record.
- No schema/migration change is in this slice; no Rancher or local infra fallback used. The shared stack was started once with `WRANGLER_REGISTRY_PATH` pointed at `.dsh/scratch/wrangler-registry` after Windows `EPERM` on Wrangler's user config registry; subsequent healthy runs were served by the shared stack and other sessions' restarts.
- The unrelated inactive-instance/flags issue mentioned by the owner was left to the other agent and is not part of this walk.
