# Owner live-walk checklist — observability phase 2 (L163–L165)

> Status: owner handoff checklist. The coordinator did **not** run this browser walk. Use a stack
> restarted by the lead service from merged `origin/main` `74b1cf8e` after the fresh reset+seed
> (lead-service `stack_reset` request). Old Replay/Traces routes are deliberately retired, not
> redirected; the new surfaces are **Sessions** and **Requests**.

## Setup

1. Confirm the lead-service stack is healthy at `origin/main` `74b1cf8e` (API `:3300`, edge
   `:8787`, client `:5173`). If it is not reset, run a fresh reset+seed through the lead service;
   the new schema/seed replaces `admin_replay`/`admin_traces` with `admin_sessions`/`admin_requests`.
2. Open `http://yogastore.localhost:5173`, sign in as `admin@zitadel.localhost` / `NonameAdmin1!`.
3. Admin Observability should list **Errors**, **Sessions**, **Analytics**, **Requests** — not the
   old standalone **Session replay** / **Traces** pages.

## Generate traffic

1. Open the storefront home in the same browser session. In DevTools Console run:

   ```js
   setTimeout(() => { throw new Error("P2 walk cart payment failed"); }, 0);
   setTimeout(() => { throw new Error("P2 walk cart payment failed 500"); }, 250);
   setTimeout(() => { throw new Error("P2 walk shipping calculation failed"); }, 500);
   ```

2. Wait 5–10 seconds for SDK batches and the analytics ingress queue. The two `cart payment`
   messages should be one issue (numeric suffix normalised) with two reports; `shipping` is a
   second issue. Reload a storefront/admin page or perform a UI action so the browser emits
   page-load/action/fetch spans and a product-event timeline.
3. For server/worker occurrences, trigger any reproducible 5xx or failed agent/workflow/notification
   job in your normal test flow. If you do not have a safe 5xx trigger, the server HTTP and worker
   boundary cases are covered by the automated route/worker tests; do not degrade shared infra just
   to force one.

## Assertions

### Navigation / seed replacement

- [ ] Observability shows **Errors**, **Sessions**, **Analytics**, **Requests**.
- [ ] `/admin/settings/sessions` and `/admin/settings/requests` load real admin panels with
      seeded English/fr-CA labels. `/admin/settings/replay` and `/admin/settings/traces` no longer
      serve the old working panels; old seeded nav/panel records were retired.
- [ ] Analytics replay links now land on Sessions; Errors replay/trace links land on
      Sessions/Requests. There is no raw tenant Jaeger link.

### Errors (unified occurrences, lifecycle, release)

- [ ] The two `cart payment` throws group as one issue with two reports; `shipping` is a separate
      issue. Reports/Sessions/First seen/Last seen/Release display, and the Release column shows
      the server-stamped release (dev fallback `dev`).
- [ ] Status, service, release, search and type filters are URL-owned; Clear filters resets them;
      reload/Back/Forward restores the same state. The list pages stably (no duplicates/gaps).
      (The API also accepts a `route` filter; the Errors panel does not expose a route control.)
- [ ] Issue detail shows the latest sanitized occurrences with message/stack, session and trace;
      the trace link works when permitted. Correlation IDs are hidden/null for a caller without
      the corresponding permission (server-side, not just CSS).
- [ ] Mark resolved → reload stays resolved. Mark snoozed → live snooze stays snoozed. Trigger a
      new occurrence in a resolved issue → it reopens. Resolve/reopen/snooze responses keep the
      selected time-window counts.
- [ ] Trigger a browser error with a URL token/email and a message containing `token=walk-secret`:
      API/UI show redacted values; raw query/token/email never appears.
- [ ] API proof (network response / issue detail): occurrence `source` is browser/server/worker
      correctly for the cases you triggered; the Errors UI report table does not render `source`.
      A ready/health probe does not create an empty-org issue.
- [ ] `analyst@zitadel.localhost` / `NonameAnalyst1!` can view Errors but sees no session/trace IDs
      or links and no restricted server fields; `trace@zitadel.localhost` / `NonameTrace1!` can
      open Requests but not Errors; `editor@zitadel.localhost` cannot read Errors.

### Sessions workbench

- [ ] Sessions list shows sessions from product events (including sessions without replay chunks),
      with first/last activity, duration, event/page/error/request counts and recording state only
      where permitted. Filters/range/search and server `previousCursor`/`nextCursor` live in the
      URL; reload/Back/Forward restores them; changing a filter resets the cursor.
- [ ] Open the session that threw the walk errors. Tabs include What happened / Replay / Errors /
      Requests / Retention. The timeline shows page_view/action events, the error markers and
      request markers in order; clicking an error jumps the replay to that moment when a recording
      exists; clicking a request navigates to the Requests page with that trace selected and shows
      the trace detail below the list.
- [ ] The Errors tab shows the session's occurrences, and the Requests tab lists traces involving
      the session (including server/worker children that have no session id of their own).
- [ ] Replay playback, missing-recording explanation, retention/privacy controls remain usable
      inside Sessions. `analyst` (no `session:replay`) does not receive replay payloads or trace IDs;
      `trace` viewer (no analytics/replay) gets no Sessions identity/replay data.
- [ ] Unknown session IDs on timeline/errors/requests return a clean not-found state, not an empty
      fabricated session.

### Requests technical view and browser spans

- [ ] Requests lists trace summaries with start time, outcome/status, route, duration, trace ID and
      span count; filters for time, outcome, route, duration and traceId/session are URL-owned with
      real previous/next cursor paging. No infinite scroll, no silent 50-row cap.
- [ ] Open a trace triggered by a UI action. The waterfall has a browser action/page-load root,
      fetch child(ren), server request, SQL/ClickHouse children and any queue/worker spans, with
      relative offsets/durations, error/rejected colouring and critical-path emphasis. Technical
      details show only allowlisted attributes.
- [ ] The same trace has consistent trace/span/parent IDs across browser → server → DB/queue and
      its session correlation is present on permitted spans. A cross-origin/presigned request
      (e.g. avatar/storage upload) does not receive `traceparent`/`x-session-id` and does not fail.
- [ ] No query string, URL userinfo, capability token, auth header/cookie, request body, SQL bind
      value, stack/message token or arbitrary event `meta` appears in Requests/Sessions API
      payloads or UI.
- [ ] A traces-only viewer (`trace@zitadel.localhost`) sees Requests/waterfall but not session/user
      correlation IDs; an admin/analyst with replay or analytics correlation sees the permitted
      session link. `editor` is denied.

### Known residuals / not claimed

- Auto outbound `node:http` CLIENT spans were lost when the flaky `HttpInstrumentation` was
  removed; no manual outbound HTTP spans are claimed (D-050).
- Browser action context is lifetime-scoped, not lineage-exact across arbitrary async boundaries
  (D-051); overlapping actions suppress a guessed parent instead of misparenting.
- SpanStore evicts at 5,000 trace identities and first non-empty `request.id` wins within a trace
  (D-052); session-filtered timeline/request aggregates were fixed.
- Accepted residuals are recorded as D-049–D-057 and D-059 in `docs/progress/discoveries.md`.
- No AI explainer (owner rescinded it); no slow-request latency policy was invented; Sessions `q`
  searches session/user/email, not directory display names; `analytics_events` MergeTree session
  counts may overcount retried writes; replay availability is window-agnostic and expired chunks
  remain attempted.

## Evidence to capture

For each failed assertion, capture the URL, the network response, the admin display, the role used
and the time window. A successful walk should record the stack SHA/generation and fresh-reset
result from the lead service status. Automated merge/wave evidence is in
`docs/2026-12-30/OBSERVABILITY-PHASE-2-PLAN.md` and the L163–L165 ledgers.
