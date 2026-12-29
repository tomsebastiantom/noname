# Independent review — L157 Analytics overview and person journey

**Date:** 2026-12-29
**Axes:** Standards and Spec, two independent read-only subagents with fresh context (no working-tree edits, no tests run by reviewers).
**Pinned code scope:** `a57168a5..8e451d24` (Analytics workspace merge, 26 files) plus `c25cb73f` (analytics-ingest identity fix, 3 worker files). Concrete concurrent commits between them on main are outside this review.
**Spec source:** the owner-approved conversation written into `.dsh/scratch/L157-review-spec.md` (scratch, not committed).
**Resolution commit:** `792dfc0b` — `fix(analytics): address independent review findings`.
**Post-fix live walk:** **38/38 checks**, 0 page errors, 0 console errors, 0 5xx responses, on main `792dfc0b`, shared stack generation 35 started at `c86d5e62` (hot-reloaded).

## Standards

**Blocker:** None in code.

**Major**

1. **Permission affordance bypassed the documented three-state helper.** `AnalyticsEventsAdmin.tsx:198-199, 909` read `adminSession.permissions` directly and rendered nothing when `adminSession === null`, collapsing loading and failed/timed-out reads into hidden. `admin-access.ts:18-30` documents the three states; `permissionAccessState` at `:200` is the shared helper. Deny-safe today; a UX/semantics defect. **Fixed in `792dfc0b`**: uses `permissionAccessState(sessionLoading, session, PERMISSIONS.SESSION_REPLAY)` and renders loading, unavailable-with-retry, denied and allowed states; tests added.
2. **Hard documented-standard breach — verification evidence / round completeness.** Ledger at review pin recorded full suite not cleanly rerun on merged head and live walk pending; `AGENT-OPERATING-CONTRACT.md` §6.2–6.3, §8 require per-merge live walk/full gates and evidence; original commits had one-line bodies. Ledger was honest, but round unverified at that SHA; self-review deviation recorded. **Addressed in `792dfc0b` and this update**: independent review completed; detailed commit body; post-fix walk passed 38/38; full suite rerun result recorded in the ledger. Original merge commits' one-line bodies are historical and unchanged.

**Minor**

1. **Unused required prop `journeyTitle`** in catalog schema, labels and component type — no render reference; speculative. **Fixed in `792dfc0b`** (removed from all three).
2. **Event-filter field set declared in five places** (contracts, server port filters, route-local filter reader, client actions, client data) — adding a filter still needs shotgun edits. Judgement call; **recorded as a P2 cleanup**, not changed in this fix round.
3. **Session cursor types/helpers duplicated** between replay and analytics sessions in `analytics/pagination.ts` — judgement call; **recorded as a P2 cleanup**.
4. **Page-level person smuggled through every session row**; empty first page could drop it — **fixed in `792dfc0b`**: sessions pager carries `AnalyticsSession` only; person is page-level state with request-generation guard.
5. **Divergent Change in the 1042-line catalog component** (overview, recent people, journey/timeline, URL/history, permission gate). Judgement call; **recorded as a P2 refactor**; not split during a defect-fix round.

**Nit**

- Inline mount params `{...loadParams}` — **fixed in `792dfc0b`** (`mountParams` memoised).
- `fillTemplate` 11th copy — recorded P2; extracting a shared utility touches multiple unrelated files.
- Internal-event constant/comment drift (`session_replay.chunk` literal vs constant; WHERE-builder comment) — recorded P2.
- Stale names `AnalyticsEventsAdmin` / `analyticsEventsAdminLabels` now cover the workspace — historical naming; recorded P2 with the eventual split/rename.
- Redundant re-validation in `normalizeLoadParams` — recorded P2.

**No issue found:** worker `optionalAuth` direction for normal identity assertion; catalog/layout flat-prop alignment and required-label parity; no fetch in registered component and correct `useMountAction` mount load; contracts/naming (`orgId` only); server guards/trusted org; tests replacing removed assertions with expanded coverage.

## Spec

**Blocker:** None.

**Major**

1. **Replay action and "no recording" notice vanished when the selected session was not on the current sessions page.** `selectedSession` was derived only from `sessions.find(...)`; paging away or refreshing a shared URL with a later-page session left only the timeline. **Fixed in `792dfc0b`**: selected session is fetched directly by `sessionId` (independent of the event window) into `ADMIN_STATE.analytics.selectedSession`; the component uses that state, not list membership. Action test covers an empty sessions page with a non-null selected session; component tests cover access states.
2. **`hasRecording` counted only replay chunks inside the selected date window.** A session whose events were in the window but chunks just outside it appeared unrecorded, hiding Replay. **Fixed in `792dfc0b`**: session window query returns activity only; a second query counts `session_replay.chunk` rows for those session ids by org and whole stored lifetime, no date bounds. Adapter test asserts the chunk query has no `timestamp >=`/`<=` bounds.
3. **`optionalAuth` made a stale/expired bearer a 401 on public ingest, dropping SDK batches.** Browser SDK attaches the stored bearer to every batch; `sendWithRetry` retries once then loses it. **Fixed in `792dfc0b`**: new route-policy flag `anonymousOnInvalidCredential` set only on `/api/analytics/track`, `/error`, `/replay`. The edge validates a presented token; valid → signed identity, invalid → anonymous signed-empty identity, never forged roles. Other optional routes still 401 invalid credentials. Worker proxy/manifest tests added.

**Minor**

4. **Replay chunks and unload beacons did not present the bearer**; `/replay` policy was therefore inert for real SDK traffic. **Partially fixed in `792dfc0b`**: `createReplayModule` now receives SDK `getHeaders` and its fetch sends them; replay test asserts `Authorization`. **Residual:** unload `sendBeacon` cannot attach request headers (analytics final batch and replay unload beacons remain anonymous at unload); normal track/error batches and normal replay chunks are attributed. This is a transport limitation, recorded for a follow-up (e.g. keepalive fetch for small bodies / token-safe beacon path).
5. **Server page-level `person` was dropped when sessions page had no rows.** **Fixed in `792dfc0b`** via the page-level pager state above and an action test for `items: []` with non-null `person`.
6. **Directory lookup happened before date/cursor validation.** An unresolved email early-returned 200 and bypassed invalid window/cursor. **Fixed in `792dfc0b`**: date-range and page-request parsing now run before the directory lookup, and the cursor fingerprint includes the raw person-search value so resolution does not change the binding. Route test asserts invalid date + unknown email yields 400 without calling the directory. **Residual:** the shared identity resolver maps directory outages to `null`, so an IdP outage still looks like an empty result; distinguishing outage from unknown user needs an identity-resolver contract change (P2).
7. **Summary label "People" ambiguous.** **Fixed in `792dfc0b`**: now "Identified people".

**Verified requirements with no issue found:** Overview & Events default landing and first-class People & Journeys tab; URL-backed tab/range/type/source/search/session/page-size/chunk toggle; one filtered scope across summary/top events/stream; default chunk exclusion with explicit include; summary cards, comparison and buckets/top events; event row identity/page/source/properties; pagination context; recent identified visitors; person search by user id/email and untrusted client identity stripped; session list including unrecorded sessions; oldest-first timeline with keyset mirror; direct session UUID independent of window; Replay path and permission gate; tenancy/guards/strict schemas/response contracts; no unrequested funnels/cohorts/UTM/custom picker/new recorder.

## Resolution summary

- **Standards:** 0 Blockers, 1 code-Major fixed (permission affordance), 1 process-Major addressed (review + walk + full-suite rerun/ledger), 1 Minor fixed (`journeyTitle`), 1 Minor fixed (page-level person), 2 judgements recorded, mount-param nit fixed, remaining nits recorded.
- **Spec:** 0 Blockers, 3 Majors fixed; Minors: 2 fixed (replay fetch headers, validation order), 1 fixed (page person), 1 partially fixed with unload-beacon residual, Label nit fixed; directory-outage residual recorded.
- **Post-fix gates:** workspace typecheck exit 0; full lint / format check / contract census exit 0 each. Focused+guard tests 219 pass / 0 fail across 12 files; earlier focused subset 182/0.
- **Full suite at `792dfc0b`:** exit 1 — 9,452 pass / 160 skip / **4 fail, all 30-second timeouts with no assertion failure** (`client state stores are per mount`, `shipped source encoding`, `admin registry seed > finds seed records regardless…`, `trace-coverage-guard`). All four files reran **isolated: 23 pass / 0 fail** (`--timeout=180000`). No clean single-run full green is claimed under host contention; no known assertion regression. Production build after fixes: **exit 0**.
