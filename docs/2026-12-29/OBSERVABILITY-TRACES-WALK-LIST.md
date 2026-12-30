# Owner live-walk checklist — trace foundation (L162)

> Status: handoff checklist. The coordinator did **not** run this browser walk. Use a stack restarted
> from merged main. No new seed is needed for tracing itself; L161's Errors panel needs the admin
> registry/language seed (or a fresh reset+seed).

## Generate traffic

1. Sign in at `http://yogastore.localhost:5173` as `admin@zitadel.localhost` / `NonameAdmin1!`.
2. Visit several admin/storefront screens so they issue requests and SQL queries (for example:
   Dashboard, Orders, Errors, a storefront page).
3. For an analytics/worker trace, open a storefront page (it emits a `page_view` analytics event) and
   wait ~10 seconds for the batch job to run.

## Assertions

- [ ] **One server span per request:** `/admin/settings/traces` shows one row for a normal request;
      the same request does not produce duplicate rows under two trace IDs.
- [ ] **Readable operation names:** the Operation column shows a matched route such as
      `GET /api/analytics/errors` or `POST /api/runtime/cart/start`, not only `GET`/`POST`.
- [ ] **Trace detail attributes:** open a request trace; its tags include the route template,
      `org.id`, `request.id`, and the verified user id when signed in. The raw path/query is not
      present; in particular a request URL carrying a token never shows that token in tags.
      (Server spans only keep `http.route`; URL/path/query attributes are removed.)
- [ ] **SQL children:** a request that hits Postgres shows `SQL SELECT` / `SQL INSERT` / etc. child
      spans with operation + table; bind values never appear in attributes, exception messages, or
      status messages.
- [ ] **ClickHouse children:** a worker trace shows ClickHouse operation/table child spans without
      raw query text.
- [ ] **Queue publish + worker:** after the analytics event from step 3, find a trace containing
      `bullmq.publish` and `bullmq.process` spans. The worker span carries `org.id`; its child SQL or
      ClickHouse spans appear under it.
- [ ] **Delayed/retry behavior:** if you can trigger a notification delay or an agent-retry job,
      its trace starts a new root linked to the producer rather than extending the original request
      trace; `DelayedError` rescheduling is not shown as an ERROR span. (The automated worker tests
      cover these shapes; no live trigger is required for sign-off.)
- [ ] **Failures are visible:** a 5xx/unhandled request shows ERROR status, exception type/code and
      no raw bind values. Expected 4xx domain refusals remain non-error spans. (The existing Traces
      list still displays 4xx rows as OK; the Rejected/Outcome display is a later UI slice.)
- [ ] **No browser-span claim yet:** Jaeger has no `noname-browser` service yet; browser span
      export and re-export redaction are a later lane. Server traces may still carry the browser
      trace ID through `traceparent`.
- [ ] **Permissions:** `trace@zitadel.localhost` / `NonameTrace1!` can open Traces;
      `analyst@zitadel.localhost` / `NonameAnalyst1!` cannot read the trace API/panel (requires
      `traces:view`). `editor@zitadel.localhost` cannot either.
- [ ] **Errors link:** a new frontend error report with a trace id shows the Trace link on the
      Errors detail; it opens the server span for that and the report's message/stack/URL are
      sanitized (no token values).

## Automated evidence already covering the hard cases

- One HTTP server span with an incoming W3C trace under Bun; route/identity/request attributes.
- Token-in-path redaction (preview/report/notification capability paths) and query-token redaction.
- SQL/ClickHouse spans, `.values()`/transaction parenting, sanitized literals/binds, and trace-level
  bind redaction on BEGIN/SAVEPOINT, HTTP parent and worker parent spans.
- Queue carrier coverage per `.add`/`.addBulk`, all 14 workers routed through the traced factory,
  tenant job `org.id` shapes, delayed/retry root+link, `DelayedError` not a failure.
- `stopTracing` single-flight shutdown and tracing stopped after worker drain.
- Pre-existing residuals: ioredis/AWS auto-instrumentation and Bun-native outbound fetch spans are
  not claimed in this wave; browser re-export sanitizer is a later browser lane.
