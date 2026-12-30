# Target design: user-error to root-cause investigation

Status: owner-approved target design. The first merged wave is L161 + L162; see
"Implementation status" below for what is live and what is still queued.

## North star

When a visitor has a problem, an admin should be able to answer in one flow:

1. **Who was affected?** — user/session, how many people, how recently.
2. **What did they do and see?** — analytics events + replay.
3. **Which request failed or slowed down?** — browser/HTTP/DB/job/worker/external spans.
4. **Why is that the best explanation?** — cited evidence, not a guess.

The first entry point is an error issue or a user session, not a raw span table.

## Implementation status

**L161 (Errors read model + admin entry point) — merged at `70d7e9fa`; dual review passed:**

- Frontend error reports get a server-owned issue fingerprint at ingest, derived from type,
  normalized route, normalized message and the top application frame.
- `GET /api/analytics/errors` groups `frontend.error` rows by that fingerprint with a cursor page,
  report/session counts, first/last seen and route/message/type filters.
- `GET /api/analytics/errors/:issueId` returns the issue summary and its latest sanitized reports
  (including session and trace identifiers for conditional links).
- New spec-driven **Errors** admin panel: URL-owned range/search/type/issue state, a client-held
  cursor pager, issue detail, replay/trace links gated by their own permissions, and a nav/route seed
  (`admin_errors` at `/admin/settings/errors`).

**L162 (server/DB/queue trace foundation) — merged at `ea46fc46`; dual review passed:**

- Explicit HTTP instrumentation under Bun with W3C propagation, one server span per request,
  matched-route names, tenant/user/request attributes and query/token redaction.
- Sanitized postgres.js/Drizzle SQL spans and ClickHouse client spans; trace-level redaction
  removes bind values from attributes, exceptions and status messages across ancestor spans.
- All 14 BullMQ workers run through one traced factory; producers carry trace context (including
  `addBulk`), tenant jobs carry `org.id`, delayed/retry jobs start a linked root instead of stretching
  the producer, and publish plus worker spans exist.

The owner live-walk checklist for Errors is `docs/2026-12-29/OBSERVABILITY-ERRORS-WALK-LIST.md`;
the trace checklist is `docs/2026-12-29/OBSERVABILITY-TRACES-WALK-LIST.md`.

**Wave 1 verification (merged head `f0642309`, pushed to `origin/main`):**

- `bun run verify`: exit 0 — 9,597 pass / 163 skip / 0 fail across 1,297 files; contracts
  463 routes / 441 responders / 370 validated; lint 0 errors and 1 pre-existing warning; format
  clean; all package typechecks clean.
- `bun run build`: exit 0 (client, server, browser SDK and CLI; existing bundle-size and
  browser-SDK `import.meta` warnings only).
- The coordinator did **not** run a live browser walk; the owner runs the two checklists on a stack
  restarted from the merged head.

**Still open in later slices:**

- Server/worker error occurrences and one occurrence store for both browser and server errors.
- Mutable issue state (open/resolved/snoozed) and release filtering.
- URL-owned list cursor/page (the cursor currently lives in the client pager history, so a reload
  returns to page 1) and a cursor pager for the bounded occurrence preview (latest 50, max 200).
- Stored-report counts are intentionally "Reports", not raw exception counts: the SDK dedups within a
  tab and stores a cumulative per-report count, so summing that attribute would overcount.
- The full Sessions workbench (replay + analytics timeline side by side) and a unified
  investigation route.
- Browser span export/re-export (including a sanitizer for the separate browser provider),
  ioredis/AWS and Bun-native outbound-fetch spans.
- Grounded AI explanations.

## Final information architecture

Admin Observatory group:

- **Errors** — grouped issues, affected users/sessions, occurrences.
- **Sessions** — replay + event timeline + errors + related requests (replaces the
  standalone-replay-only mental model; existing replay remains inside it).
- **Analytics** — product events, trends, fallbacks/funnels.
- **Requests** — technical trace search. Existing Traces, renamed and moved to
  secondary/technical status; this is where a developer goes, not the admin's first stop.

Admin home gets a **Needs attention** section: new/open error issues affecting N sessions,
slow checkout requests, and failed background jobs.

## Final screens

### 1. Errors

```
Errors                                      [Search] [Open] [24h] [All routes] [All releases]

Issue                            Events  Sessions  First seen  Last seen  Release
Checkout payment failed            23        8      2h ago      3m ago   v2026.12.29-3
Cart recalculate 500               11        4      1d ago      4h ago   v2026.12.29-2
...
                                             [Previous] 1–25 [Next]
```

Filters: status, time, route/action, service, release, browser/device, user/session.
Search covers issue title, error type, message (redacted), route.

Errors are grouped by a deterministic fingerprint (service, error type, normalized message,
top in-app stack frame, route), not one row per raw error. A 401 is "Rejected", not "OK";
expected validation/auth 4xx do not create issues unless they become anomalous or are marked
unexpected. 5xx/unhandled exceptions always create issues.

### 2. Error issue detail

```
Checkout payment failed
Open · 23 occurrences · 8 sessions · first 2h ago · last 3m ago · POST /api/runtime/checkout
[ Explain issue ] [ Mark resolved ]

[ Overview ] [ Sessions (8) ] [ Occurrences ] [ Traces ] [ Replays ]

What happened
  The failure is in the server handler after the cart read. 8 sessions hit a 500;
  the DB insert into orders rejects the write. First seen after release X.

Evidence
  - failed DB write span (2 citations)
  - request trace (1 citation)
  - 3 affected sessions (list)
  - replay at error moment (3 links)

What is not known
  - No evidence from payment provider callback (not instrumented).
```

Every AI sentence links to an occurrence, span, event, or replay timestamp. "Mark resolved" is
an operator workflow action; no AI action is allowed.

### 3. Sessions — the central admin workbench

```
Jane Doe <jane@example.com> · session 8c4… · 6m 12s · Desktop Chrome
[ Watch replay ] [ Explain session ]   [ What happened ] [ Replay ] [ Errors (2) ] [ Requests (8) ]

┌──────────── replay player ───────────┬───────────── timeline ──────────────┐
│                                      │ 14:02:11 page_view  /checkout       │
│            (rrweb playback)          │ 14:02:13 add_to_cart                │
│                                      │ 14:02:21 checkout_open              │
│                                      │ 14:02:39 ERROR payment_failed        │
│                                      │           POST /checkout 2.4s 500    │
│                                      │ 14:02:39 trace 8c4… (failed DB write)│
└──────────────────────────────────────┴─────────────────────────────────────┘
```

- Timeline events mark errors, slow requests, and failures; errors jump the replay to that
  moment.
- Clicking a request opens a side drawer: route, status/outcome, duration, trace waterfall,
  related replay/events, AI explanation.
- Clicking an error opens the issue and occurrence; replay and request stay linked.
- Rows in the session list show person, start time, duration, errors, requests, and page count.
- Sessions and replay list use real pagination and filters in the URL.

### 4. Request trace detail (technical, but readable)

```
POST /api/runtime/checkout            500 · 2.4s · session Jane Doe  [Open replay] [Explain]
browser: checkout_open                  ████████████████████████████████████
  fetch POST /api/runtime/checkout        ███████████████████████████████
    server POST /api/runtime/checkout      ████████████████████████
      auth/session                         ██
      DB SELECT cart                        ███
      DB INSERT order                           ██████ ✕
      enqueue receipt                           █
linked worker send_receipt (after queue)        ┈┈┈┈████
```

Each bar is positioned by relative start time and sized by duration. Errors are marked in
red; the critical path is emphasized. Expanding a span shows safe attributes:
service, route, status, DB operation/table/rows affected, queue name, retry count. Raw
attributes sit behind a collapsed "Technical details" area. There is never a token, raw
query string, SQL bind value, request body, or auth header.

The Requests list is a real paginated page (e.g. 25/page): filters time, outcome, normalized
route, duration, trace ID; default newest/attention-first. No internal scroll region and no
silent 50-row cap.

### 5. AI explanation

Available in issue, session, and trace detail as "Explain this". Read-only.

Output shape:

- What happened (2–4 bullets)
- Who/what was affected
- Most likely cause, with confidence and exact evidence links
- What the evidence does not show
- Suggested next steps (optional)

Rules:

- The model gets only the minimum structured, permission-filtered, redacted facts: issue
  metadata, affected-session counts, timeline event types, sanitized error message/stack,
  span tree and sanitized attributes, replay markers — not raw DOM, video, request bodies, or
  secrets.
- Every factual claim links to a source ID. The model must say when data is missing (for example
  "no DB spans were collected").
- User-supplied text in URLs, error messages, breadcrumbs, and replay metadata is untrusted
  data, not instructions. Prompt-injection defenses are required.
- The model cannot resolve/snooze issues, send notifications, change flags, or act. It can
  only explain and suggest.
- AI is not the error detector. Deterministic issue grouping/thresholds produce "Needs
  attention"; the model explains it afterwards.
- If the model is unavailable, the screen still works with factual evidence and a clear
  "Explanation unavailable" state.

## Data architecture

```
Browser SDK
  analytics events, frontend errors, replay chunks
  OTel browser spans (one trace per user action; traceparent + session correlation)
        |
        v
Edge worker (authenticated org/user; trusted headers; redact)
        |
        v
API/workers (Hono HTTP spans; route templates; postgres.js spans; Redis/AWS;
             queue producer/consumer spans; server exceptions)
        |
        v
OTel Collector (redact/allowlist, sampling policy, tenant/session/user attributes)
        |---> ClickHouse: product observability read model
        |       observability_spans
        |       observability_trace_summaries
        |       analytics_events / error_occurrences
        |       replay session metadata
        |
        |---> Jaeger (optional raw engineering view; NOT an admin dependency)
        |
        v
Postgres: error_issues (status/group state), action/audit state
Replay chunks remain in object storage (R2), addressed by session/chunk metadata.

Admin read APIs (server-side joins; cursor pages; org/RBAC enforced)
  /api/observability/errors                    issue list
  /api/observability/errors/:id                issue overview/sessions/occurrences
  /api/observability/sessions/:id              session timeline + linked evidence
  /api/observability/requests                  paged/filtered trace summaries
  /api/observability/requests/:traceId         span tree
```

ClickHouse is the queryable read model for the admin UI because the product needs joins by
`org_id`, `session_id`, `trace_id`, `error_id`, filters, and cursor pagination. Jaeger remains
an engineering backend; it has no reliable offset/total and is not the app's join store.

### Canonical correlation keys

- `org.id` — server-derived from the authenticated edge context. Never trusted from browser.
- `session.id` — opaque browser-session identifier; sent with trace context, stored as
  correlation only, never authorization.
- `user.id` — server-derived verified actor ID on server spans and errors; resolve email/name
  at read time from the directory if the caller is allowed. Do not put email in spans.
- `trace.id`, `span.id`, `parent_span.id` — W3C trace context, 32/16 hex.
- `error.id`, `issue.id`, `occurrence.id` — error identity and grouping.
- `request.id` — existing request correlation.
- Optional `resource.type` / `resource.id` for order, cart, form submission, workflow run —
  only stable non-secret IDs needed for related-record links.
- `release` / `deployment.environment` / `service.version` — release comparison.

### Trace semantics

- **One trace = one user action/request chain**, not one tab/page instance. Page load, a
  submit, and a navigation each get their own trace; fetches caused by the same action share
  it. Background polling does not join a user action trace.
- When an action triggers multiple requests, the browser action span is the trace root and
  the fetches are children.
- Server keeps the trace parent for immediate work. For delayed/cron work, carry
  `session.id`/`org.id` and use a span link or a new root with causal link rather than
  stretching one trace across hours of idle queue time.
- The UI shows queue wait and linked worker spans clearly.
- Agent/workflow run traces (existing separate TraceStore) are linked as related evidence by
  run/trace ID; they are not forced into the same storage row.

### What each layer must emit

| Layer | Must emit | Must not emit |
|---|---|---|
| Browser | page load, fetch, action root, route/page key, trace/session IDs, masked UI errors | raw DOM, form input values, secrets |
| Edge/API | HTTP method, route template, status/outcome, org/user/request IDs, latency | query strings, auth headers, cookies, bodies |
| DB | DB system, operation (SELECT/INSERT/UPDATE/DELETE), table, rows affected, error type | SQL bind values, raw SQL text with PII |
| Queue | publish span, job name, queue name, attempt, worker process/consume span, retry count | job payload |
| Workers | route/step, org/user/session when present, linked causal span | payload content, secrets |
| Errors | fingerprint/group, stack, breadcrumbs (sanitized), route, release, trace/session link | tokens/PII in URLs or messages |

Instrumentation work:

- Use the existing OTel bootstrap, but add a collector pipeline that redacts and exports to
  the product read model. Jaeger can stay as an optional sink.
- Browser SDK: enable span export, create per-action trace context, send session correlation,
  and ensure fetch spans have proper parent/root structure. The current SDK exports no browser
  spans and reuses one tab trace ID.
- `postgres.js`/Drizzle: a shared query wrapper creates sanitized DB spans and error records.
  ClickHouse clients get the same treatment. Redis spans are verified rather than assumed.
- Queue workers: extract the propagated context and establish an active span; today only agent
  and tenant workers do. Every worker span must carry `org.id` (not a per-domain alias) so it is
  visible to the tenant.
- Error handling: server boundary exceptions become occurrences (issue fingerprint, stack,
  route, status, release); frontend errors already arrive and must be promoted to the same
  occurrence/issue model.
- Route naming: HTTP spans use route templates (`POST /api/runtime/cart/:id`), not raw URLs and
  not just the HTTP method.
- Outcome semantics: server errors = 5xx/unhandled exception; rejected = expected 4xx; slow =
  above route threshold; OK. Do not call 401 "Error" by default or "OK" ever.
- Privacy: URL query values, credentials, tokens, PII, SQL parameters, and error message
  tokens are scrubbed in the collector/read path. Retention is set per data type and shown in
  the UI. The raw Jaeger link is not available to tenant admins.

## Error/issue model

- **Occurrence:** one error event with errorId, issueId, orgId, userId, sessionId, traceId,
  spanId, timestamp, service, route, status/type, message, stack, breadcrumbs, release.
- **Issue:** a group keyed by a stable fingerprint. Stored in Postgres for status
  (open/resolved/snoozed) and first/last seen; counts/affected users/sessions queried from
  ClickHouse. No assignment/comments in the first version unless the owner asks.
- **Detection:** 5xx/unhandled exceptions create issues; frontend JS errors create issues.
  Repeated expected 4xx are reported as "Rejected" and only create an alert if they become a
  significant rate anomaly.
- **Needs attention:** new open issue, a spike over a defined window, or a large affected
  session count. No AI in the detection path.

## Read/API/RBAC boundaries

- Every read starts from the authenticated org; session/trace identifiers never grant access
  across tenants.
- Existing permissions remain authoritative: `analytics:view`, `session:replay`, `traces:view`.
  An investigation screen shows only tabs the caller can read; restricted tabs explain why
  rather than leaking counts or IDs.
- A support role, if wanted, is a read-only bundle of those permissions — not a bypass.
- AI calls use the caller's permission-filtered evidence only. No cross-tenant retrieval.
- All list endpoints use cursor pagination and bound cursors to query/org; filter state and
  page cursor are URL state. No infinite scroll.

## Implementation order

### Phase 0 — Decisions/contracts (before code)

Decide and record: canonical IDs and trace semantics, error fingerprint/outcome rules, privacy
allowlist/redaction and retention, sampling policy, permissions, issue statuses, and read
model ownership. Write the accepted attributes/schema contract and acceptance test scenarios.

### Phase 1 — Evidence quality (must land before UI promises)

1. Browser: per-action trace roots, export spans, session correlation, parent/child fix, sample
   policy.
2. Server/edge: route-template names, user/org/session attributes, release/environment.
3. DB: sanitized `postgres.js` and ClickHouse spans; verify Redis.
4. Queues: context extraction in every worker; `org.id` on all spans; link delayed work.
5. Errors: server exception occurrences; promote frontend errors; fingerprint/group.
6. Collector/storage: redaction, ClickHouse span/summary/occurrence tables, TTLs, issue state.
7. Read APIs: merged investigation queries, cursor pagination, permission filtering, redaction.

Exit: a synthetic failing checkout action produces one browser-root trace containing
browser fetch → server route → DB read → failed DB write → queue publish → worker step,
with a session, user, error occurrence, and issue; no secrets appear in stored attributes;
401 is "Rejected"; 5xx is an error; a 50+ row list pages deterministically.

### Phase 2 — Admin UX

1. **Errors** list/detail + Needs attention block.
2. **Sessions** workbench: replay, event timeline, error markers, linked requests, drawer.
3. **Requests** technical page: filters, cursor pager, time-bar waterfall, header summary,
   safe attributes, linked evidence.
4. Cross-links: Analytics row → trace/replay; trace → session/events; error → replay;
   session → errors/requests.
5. Remove raw Jaeger "Open in Jaeger" from tenant view; keep under platform/developer only.

Exit: from Needs attention, an admin reaches issue → affected session → replay at the error →
failing request trace in no more than three clicks; every list paginates; URL back/refresh
restores state; restricted permissions hide evidence properly.

### Phase 3 — AI explanation + hardening

1. Grounded explainer in issue/session/trace detail with citations and missing-evidence
   states.
2. Alert/attention thresholds for new issues/error spikes; no AI-driven actions.
3. Load/cost tests for span volume, query latency, TTL/retention, sampling.
4. Privacy/RBAC review; AI injection tests; live acceptance walk.

## Acceptance scenarios

- **Checkout failure:** admin sees a new issue affecting 8 sessions; opens it; replay shows the
  error moment; the request waterfall shows the failed `INSERT` span; AI explanation cites the
  failed span and 8 sessions.
- **Background failure:** receipt/webhook job fails; Requests shows the job's trace with queue
  wait, worker steps, DB/provider errors; linked to any session that triggered it.
- **Slow checkout:** filter route=checkout, duration>2s, release; pages show the trace; the
  critical path is visible; slow spans are flagged without treating a 401 reconnect as an error.
- **Privacy:** a URL with a token, an error message with a token, and binding params never
  appear in Responses, stored spans, or AI input; a user without replay permission cannot open
  replay.
- **Paginated lists:** 60+ errors/sessions/requests produce stable pages, no duplicates or gaps
  under live inserts, filters/page in URL.

## Non-goals / avoid

- Full Sentry/Datadog clone: no custom dashboards, arbitrary query language, issue assignment
  or team chat, auto-fix, or AI-triggered actions.
- No raw request/response bodies or SQL parameter capture; no email in span storage.
- No front-end-only joins over bare lists; read APIs must own pagination, joins, and redaction.
- No external observability vendor required; existing Jaeger, ClickHouse, R2, and browser SDK
  are the foundation. Jaeger remains optional for engineers.
- Do not let AI detect/decide; deterministic evidence wins.

## Final experience in one sentence

The admin opens **Needs attention**: "Checkout failed for 8 sessions" → sees the error issue →
opens a session → watches the replay at the error moment → opens the trace → sees the exact
failed DB write and queue step → asks AI for an explanation that cites the evidence.
