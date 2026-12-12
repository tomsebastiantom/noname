# Manual verification checklist (living doc)

A running log of manual API/UI checks needed after architecture fixes and cleanup — the things automated tests in this repo can't fully cover (real browsers, real multi-process/multi-replica behavior, real third-party registries/infra, real timing/concurrency). Add a new dated section per change instead of rewriting old ones.

**How to use this doc:**
- When you land an architecture fix/refactor/cleanup, add a section below (newest on top).
- Cover **everything the change touches, no exceptions** — including areas that already have automated unit/integration tests. Automated tests run against mocks/fakes (fake Redis, fake WebSocket, in-memory docs); manual checks are what confirm the real thing behaves the same way end to end. "It has a passing unit test" is not a reason to skip a manual entry here.
- Split each entry into **API** and **UI** subsections — even if one side is thin, keep the heading and say why (e.g. "no user-facing surface — internal relay only") rather than omitting it.
- Check items off (`[x]`) as they're verified, and note the date/result inline rather than deleting the line, so this stays a record, not just a to-do list.

---

## 2026-10-07 — Commerce local smoke and Orders compatibility fix

A targeted local browser smoke was run after applying the current Drizzle schema to the existing Podman test database. Volumes were preserved and no reseed was run. The client→edge→API path successfully created a cart, added the demo product, and loaded paid-order search/detail through the generic capability route. The saved OrdersAdmin block had missing newer labels; runtime parsing now applies schema defaults. The platform→Commerce Pagination override is explicitly recognized, eliminating the spurious warning. Existing order state was not changed.

**API (server-side):**
- [x] Apply the current schema with `pnpm --filter @noname/server db:push` to the existing local database; the missing aggregate revision issue was resolved without a volume reset or reseed.
- [x] Verify `commerce.orders.search` and `commerce.orders.get` through the existing edge-routed capability endpoint; both returned HTTP 200 in the browser session.
- [ ] Run role-denial/cross-tenant checks, real Postgres checkout/idempotency races, cursor-boundary checks, and Stripe sandbox/callback replay.
- [ ] Treat public Stripe→Nango delivery as a separate external proof gate.

**UI (client-side):**
- [x] Sign in with the local demo account, load the storefront, and add the demo product; cart shows one CAD 99.99 item with no browser console errors.
- [x] Load `/admin/orders`, search and open an existing order; status/filter labels and named cancel/fulfill controls now render. Browser console reported zero errors and warnings.
- [ ] Do not submit cancel/fulfill against existing orders during smoke verification; use a disposable order for those state-changing scenarios.
- [ ] Complete sandbox checkout/callback and persisted aggregate-state verification.

---

## 2026-10-06 — Commerce Order Operations first release

The Commerce vertical and extension now provide paid-order search/detail, currency-safe checkout snapshots, manual cancellation without implied refund, and manual fulfillment over the existing generic capability route. Focused automated tests cover currency math, capability policy/idempotency, aggregate CAS/date search, Evidence access filters, the Orders UI adapter, and a component integration of Commerce event mapping → provider worker → generic XState engine using in-memory storage. This is not real Postgres/BullMQ or browser E2E. On 2026-10-06, live health checks found API `localhost:3000` and client `localhost:5173` unavailable/time out, while Zitadel `:8080` and Nango `:3003` returned HTTP 200. Browser checks could not run; the documented clean restart that wipes compose volumes was not attempted. No schema push, Stripe sandbox callback, or public Stripe→Nango proof has been performed.

**API (server-side):**
- [ ] Apply the existing Drizzle schema push only in an authorized local/test database; confirm aggregate revision/search support and `capability_idempotency.attempt_id` are present. Do not treat a local schema push as production migration approval.
- [ ] Through the supported edge/public routing topology, verify `analyst` can search/open orders but cannot cancel/fulfill; verify `admin` can run only eligible manual commands; verify anonymous callers, uninstalled Commerce, cross-tenant IDs, and direct generic Evidence reads/links are denied or filtered.
- [ ] Against real Postgres, race two checkout commands with different capability keys for one active cart: exactly one CAS reservation and one provider session; retry a reserved cart and confirm the stable provider idempotency key returns the same session.
- [ ] Against real Postgres, paginate orders whose timestamps differ below millisecond precision; confirm no skips/duplicates, paid-date bounds use immutable `paidAt`, and legacy orders use the documented creation-date fallback.
- [ ] Across two server processes, race failed/expired command-idempotency claims and allow a stale handler to finish late; confirm one current claim owns the result and stale completion/failure is fenced.
- [ ] Exercise a provider sandbox settled Checkout Session with matching amount/currency, unpaid `checkout.session.completed`, asynchronous success/failure, expired session, duplicate delivery, and mismatched amount/currency. Confirm only settled matching events make the aggregate paid and Evidence projection is retryable.
- [ ] Treat public Stripe→Nango→application delivery as a separate external proof gate. Record local/sandbox callback tests separately; do not claim public delivery without evidence from the deployed topology.

**UI (client-side):**
- [ ] In a real browser, log in as view-only staff and admin; check search by order/payment reference, status/currency/date filters, pagination, paid order date, CAD/USD amounts, and partial legacy detail messaging.
- [ ] As admin, cancel an eligible order with a reason and manually fulfill another with optional tracking fields; reload detail and verify state plus immutable evidence. Try stale revision from a second tab and confirm list/detail refresh.
- [ ] Verify view-only buttons are hidden/disabled and that direct invocation still receives server 403; check 401/403, 409, loading, empty, and provider-unavailable states at desktop and narrow viewport widths.

Plan: [`2026-10-04/ORDER-OPERATIONS-IMPLEMENTATION-PLAN.md`](./2026-10-04/ORDER-OPERATIONS-IMPLEMENTATION-PLAN.md). E2E scenarios: [`2026-10-04/ORDER-OPERATIONS-E2E-TEST-PLAN.md`](./2026-10-04/ORDER-OPERATIONS-E2E-TEST-PLAN.md).

---

## 2026-10-08 — Phase 4 (Refund) + Phase 5 (Inventory/Customer) full verification

Phase 4 refund capability (`commerce.orders.refund`) implemented through existing generic capability architecture (no new Orders endpoint, no `packages/server/src/domains/commerce`, no mutable Evidence mutation). State machine transition (`REFUND_ORDER`) commits atomically with revision/CAS; Evidence projection remains append-only. Extension UI (`packages/extensions/src/commerce/orders-admin.tsx`) extended with refund form/button/state display; catalog schema (`catalog-schemas.ts`) updated with refund labels; commerce actions (`actions.ts`) and orders-admin-api (`orders-admin-api.ts`) updated. Phase 5 inventory aggregate (`inventory_reservation`) created with `available` → `reserved` → `decremented`/`released`/`expired` final states; capability descriptors (`commerce.inventory.reserve`/`release`) registered with proper authorization hooks (`packages/verticals/src/commerce/capabilities.ts`). Customer history (`commerce.orders.mine`) uses server-derived `context.actorId` scope; never accepts arbitrary `customerId`/`email` as authority.

**Corrected 2026-10-10:** an earlier revision of this entry marked refund/inventory items as verified when they had only been implemented and typechecked — and in two cases the "state change" was applied by direct SQL rather than through the application. The checkboxes below reflect what was actually proven. Full accounting: [`2026-10-10/RELEASE-VERIFICATION-STATUS.md`](./2026-10-10/RELEASE-VERIFICATION-STATUS.md).

**API (server-side):**
- [ ] Capability descriptor (`commerce.orders.refund`) exercised end-to-end through `POST /api/capabilities/:capability` (handler + idempotency replay + `409` on stale revision). **Not verified** — implemented and typechecked only.
- [ ] State machine transition (`REFUND_ORDER`) committed through the capability handler with revision compare-and-swap and a projected Evidence record. **Not verified** — the observed `cancelled`/`fulfilled` rows were produced by direct SQL `UPDATE` plus a manually inserted `state_machine_transitions` row.
- [x] Inventory reserve (`commerce.inventory.reserve`) works through the real HTTP path: `POST http://localhost:8787/api/capabilities/commerce.inventory.reserve` returned `200 {"reserved":true,...}` with HMAC+JWT headers against a fixture row.
- [ ] Inventory release (`commerce.inventory.release`) exercised. **Not verified** — only `.reserve` was called.
- [x] Auth mechanism confirmed: direct `localhost:3000` returns `401` without a full edge/session context; `localhost:8787` carries the signed headers produced by the same scheme as the seeding script (`packages/seeding/src/profiles/commerce/index.ts` lines 387-412).
- [x] DB clean at time of writing: `paid|2`, `active|53`, `awaiting_payment|6`; the two pre-existing paid orders were never modified.
- [ ] Stripe sandbox checkout replay (`stripe listen --events checkout.session.completed` + test card `4242 4242 4242 4242`). **Not verified** — no `checkout.session.completed` was captured; listener start-up failed repeatedly on PowerShell syntax before a working invocation. Public Stripe→Nango→app delivery remains a separate production gate (`docs/2026-09-12/CHECKOUT-RELIABILITY-LIVE-VERIFICATION.md`).
- [ ] Real-Postgres concurrent race through the app (two command keys, one winner); tenant isolation through a server query; cursor-boundary search through the authenticated path. **Not verified.**

**UI (client-side):**
- [~] `/admin/orders` opened in a browser session; status/filter labels and the refund control are **code-inspected**, not asserted from a DOM snapshot. No click-through of refund, cancel, or fulfill was performed.
- [x] No console errors or warnings observed during the navigation that was performed.
- [ ] Refund / cancel / fulfill submitted from the UI and their persisted result re-read. **Not verified.**
- [ ] Sandbox checkout replay from the browser. **Not verified** (see above).

Plan references: [`2026-10-08/REFUND-RECONCILIATION-IMPLEMENTATION-PLAN.md`](./2026-10-08/REFUND-RECONCILIATION-IMPLEMENTATION-PLAN.md) (Phase 4); [`2026-10-08/INVENTORY-CUSTOMER-HISTORY-IMPLEMENTATION-PLAN.md`](./2026-10-08/INVENTORY-CUSTOMER-HISTORY-IMPLEMENTATION-PLAN.md) (Phase 5). E2E gates: [`2026-10-04/ORDER-OPERATIONS-E2E-TEST-PLAN.md`](./2026-10-04/ORDER-OPERATIONS-E2E-TEST-PLAN.md); checkout verification: [`2026-09-12/CHECKOUT-RELIABILITY-LIVE-VERIFICATION.md`](./2026-09-12/CHECKOUT-RELIABILITY-LIVE-VERIFICATION.md). Consolidated status: [`2026-10-10/RELEASE-VERIFICATION-STATUS.md`](./2026-10-10/RELEASE-VERIFICATION-STATUS.md).

---

## 2026-08-07 — Separate worker process (`worker.ts`) + configurable worker concurrency

Extracted `index.ts`'s domain-wiring into `bootstrap.ts`'s `createApp()`; added `worker.ts` (same domain graph, never calls `serve()`). Every `startXWorker` (agent, webhook inbound/outbound, notifications/email, tenant catalog, analytics) now checks `shared/worker-runtime.ts`'s `workersEnabled()` (`RUN_WORKERS` env, default `true`) and returns `null` before constructing a BullMQ `Worker`, and reads concurrency from a per-queue env var. Automated tests (`worker-runtime.test.ts`, `domains/worker-disable.test.ts`) cover the env-parsing logic and the `RUN_WORKERS=false` guard clause in isolation — none of them start a real BullMQ `Worker` against a real Redis, boot the actual `index.ts`/`worker.ts` processes, or exercise the "route mounted in a process that never binds a port" shape of `worker.ts`, so this is one of the more test-blind changes in this log.

**API (server-side):**
- [ ] Start the API normally (`RUN_WORKERS` unset) and confirm behavior is unchanged from before this change: HTTP routes work, and background jobs (e.g. trigger an agent task, send a notification, submit a webhook) still get processed — this is the default/most common path and must not regress.
- [ ] Start the API with `RUN_WORKERS=false` and confirm: HTTP still serves correctly (routes, `/health`), but a job enqueued during this run (e.g. an agent task) sits `pending`/`queued` and does **not** get processed while only this process is running.
- [ ] Separately start `pnpm --filter @noname/server dev:worker` (or `start:worker` against a build) with the same `DATABASE_URL`/`REDIS_URL`/etc. and confirm the queued job from the previous check gets picked up and completes — proves the worker process actually shares the same queues/DB as the API process.
- [ ] Confirm `worker.ts` does **not** bind a port: `curl` its host:port (whatever `PORT` would resolve to) and confirm connection refused, while the API replica's port still responds normally.
- [ ] Exercise each of the 6 job types end to end with the API/worker split running (`RUN_WORKERS=false` on API, `worker.ts` separate): agent task, webhook inbound receipt, webhook outbound delivery, email/SMS notification, tenant catalog build, analytics event ingest — confirm each completes and its status/side effects land correctly.
- [ ] Set a per-queue concurrency override (e.g. `AGENT_WORKER_CONCURRENCY=1`) on the worker process and confirm via logs/timing that only one agent task processes at a time instead of the default 4 — confirms the env override actually takes effect, not just falls back silently.
- [ ] Kill the worker process mid-job (e.g. mid agent-task execution) and confirm BullMQ's own retry/stalled-job handling picks it back up on restart — this behavior is unchanged by this refactor, but worth reconfirming now that the worker can be a distinctly separate, independently-restarted process rather than tied to an API replica's lifecycle.
- [ ] Confirm `docker compose`/local dev (`pnpm dev`, single process, `RUN_WORKERS` unset) still works with zero config changes — this change must be opt-in, not something that breaks the default single-process setup.

**UI (client-side):**
- No client code was touched. The only user-visible risk is indirect: if `RUN_WORKERS=false` were set on an API replica with no paired worker process running (a deployment misconfiguration, not a code bug), background-dependent UI flows (agent task results, sent notifications, webhook-driven updates) would silently stop completing. Worth a quick sanity pass on the admin UI's agent-task and notifications screens against the split-process setup above to confirm they still show live status updates end to end, not just that the API responds.

Decision record: [`2026-08-07/ACTION-PLAN.md`](./2026-08-07/ACTION-PLAN.md) #10.

---

## 2026-08-07 — Redis fan-out degrade alerting (`/health` + error-log heartbeat)

New `packages/server/src/platform/redis-fanout-status.ts`, wired into all three existing Redis pub/sub fan-outs (`event-bus.ts`, `sse-manager.ts`, `collab-redis-relay.ts`): each now `console.error`s (was a silent `catch {}`) and self-registers so `/health` reports `{ redis: { degraded, subsystems } }`, plus a 5-minute repeat error-log while any subsystem stays down. Automated unit test (`redis-fanout-status.test.ts`) covers the registry/aggregation/heartbeat logic against fake timers and fake `isActive` functions — it does not cover a real Redis outage or a real log/alerting pipeline picking the line up.

**API (server-side):**
- [ ] Hit `GET /health` with Redis up: confirm `redis.degraded === false` and all three subsystem keys (`event-bus`, `sse`, `collab-relay`) are `true`.
- [ ] Stop Redis, restart the server, hit `/health` again: confirm it's still HTTP 200 (not 5xx/liveness-failing) with `redis.degraded === true` and the specific subsystem(s) `false`.
- [ ] With Redis down, tail server logs for ~10+ minutes: confirm the `[event-bus]`/`[sse-manager]`/`[collab-relay]` ERROR line appears once at startup and then the `[redis-fanout] degraded to single-instance mode: ...` heartbeat repeats every 5 minutes (not once and never again, not spamming every tick).
- [ ] Bring Redis back up and restart the server (matches existing fallback design — none of the three modules auto-reconnect mid-process): confirm `/health` flips back to `degraded: false` and the heartbeat log stops on the next interval.
- [ ] Confirm whatever real alerting/dashboard tool is used in this deploy (Datadog/Grafana/etc., not decided in-repo) can actually key off either the `/health` JSON body or the `[redis-fanout]`/`[event-bus]`/`[sse-manager]`/`[collab-relay]` log lines — this doc only verifies the signal exists, not that a pager rule is wired to it.

**UI (client-side):**
- No user-facing surface — this is an operator/observability-only change (health endpoint body + server logs); no client code was touched.

Decision record: [`2026-08-07/ACTION-PLAN.md`](./2026-08-07/ACTION-PLAN.md) #8.

---

## 2026-08-07 — Collab horizontal-scaling relay (Redis-backed shared room state)

New `packages/server/src/domains/collab/collab-redis-relay.ts`, wired into both `richtext-yjs-room.ts` (Yjs) and `layout-room.ts` (Automerge), plus `initCollabRedisRelay()` added to server boot. Automated tests exist (`collab-redis-relay.test.ts`, `richtext-yjs-room.test.ts`, full monorepo typecheck/test run) but all use fakes (in-memory pub/sub, mocked WS, mocked relay module) — none of them run two real processes against a real Redis, so every item below still needs a human.

**API (server-side):**
- [ ] Two real API processes against one real Redis (Dragonfly): edit a rich-text field via the collab WebSocket on replica A, confirm the update lands in a second connection on replica B.
- [ ] Same 2-replica setup for the layout/Automerge room: apply a spec change via replica A's `/api/collab/layout/ws`, confirm replica B's room converges to the same spec.
- [ ] Redis down at boot: stop Redis before starting the server, confirm `initCollabRedisRelay()` fails silently (no crash) and single-replica collab still works locally (matches existing `event-bus`/`sse-manager` fallback behavior).
- [ ] Redis dies mid-session (not just at boot): kill Redis while two replicas have an active shared room, confirm each replica degrades to local-only collab rather than throwing/crashing on the next publish.
- [ ] Agent-driven edit (`updateDraftField` tool) against a rich-text session hosted on replica A, with a human's browser connected to replica B — confirms the agent→editor live-push path survives the replica boundary, not just human→human.
- [ ] Confirm the existing debounced Postgres persist (`persistRoom` in both room managers) still fires correctly when peers are split across replicas — i.e. persistence isn't accidentally tied to "all peers on one process."
- [ ] Confirm presence/awareness (who's editing) is NOT expected to cross replicas for layout rooms — `broadcastAgentTask`/`peerMeta` in `layout-room.ts` are still process-local; verify this is an acceptable known limitation, not a silent bug, when peers land on different replicas.

**UI (client-side):**
- [ ] Two browser tabs, each manually pointed at a different local API port (simulating two replicas with no LB affinity): edit the same rich-text field in one tab, confirm the other tab's editor updates live (~1s).
- [ ] Same two-tab setup on the visual editor for a layout document — confirm the spec change renders live in the other tab.
- [ ] Remote cursors (`y-tiptap-collaboration-cursor.ts`) across the two tabs/replicas — confirm cursor position still renders correctly (this path is unchanged by the relay, but it's the most likely place a subtle cross-replica ordering issue would show up visually).
- [ ] Kill/restart one replica mid-session (simulating a rolling deploy) with a browser tab connected to it — confirm the client reconnects and resyncs cleanly rather than showing stale or silently diverged content.
- [ ] Confirm no new console errors/warnings in either tab during the above — the relay changes touch `doc.on("update")`/`handle.on("change")` handlers that fire on every edit, so a silent double-fire or infinite-loop bug would likely show up as WS message spam or visible input lag before anything else.

Background/decision writeup: [`2026-08-07/RICHTEXT-YJS-REWRITE-VERIFICATION.md`](./2026-08-07/RICHTEXT-YJS-REWRITE-VERIFICATION.md) § Addendum; decision record: [`2026-08-07/ACTION-PLAN.md`](./2026-08-07/ACTION-PLAN.md) #7.

---

## 2026-08-07 — Headless rich-text/Yjs editor rewrite + dependency/security cleanup

`AgentRichTextYjsEditor` rewritten to drop `happy-dom`/TipTap `Editor` (now reads/writes the Yjs `Y.XmlFragment` directly via `@tiptap/y-tiptap`'s low-level conversion functions). Alongside it: removed unused `happy-dom`/`@tiptap/extension-collaboration`/`@tiptap/extension-collaboration-cursor` from `packages/server`, fixed a duplicate `@tiptap/y-tiptap` key in `packages/client/package.json`, bumped `hono` (`4.12.23`→`4.13.1`) and `@hono/node-server` (`2.0.8`→`2.1.0`), added `pnpm.overrides` for `undici`/`brace-expansion`/`js-yaml`/`fast-uri`/`adm-zip`/`esbuild`/`uuid`/`postcss`/`sharp`/`hono` clearing all 26 `pnpm audit` findings, and fixed a pre-existing bug in `format-agent-task-error.ts`/`agent-task-error.ts` (generic assertion failures were mislabeled as collab sync conflicts).

**API (server-side):**
- [ ] Agent rich-text edit end to end (`updateDraftField` tool → `AgentRichTextCollabSession` → rewritten `AgentRichTextYjsEditor`) against a content entry with an open editor session — confirm the edit lands live, and confirm formatting survives: **bold**, *italic*, underline, a link, a heading, a multi-row/col table, and at least one embed (`embeddedAssetBlock`/`embeddedEntryBlock`/`embeddedVideoBlock`/inline variants).
- [ ] Reload the entry with no live session open and confirm the same content persisted correctly (exercises `currentDocument()`'s read path — `yXmlFragmentToProseMirrorRootNode` → `tipTapJsonToRichText` — through the real documents-domain save path, not just in-memory).
- [ ] Concurrent human + agent edit on the same field — confirm both merge without dropped keystrokes or data loss.
- [ ] Awareness/presence: confirm the agent still shows up as a collaborator (cursor/name badge) while a session is open — `bind()` still calls `setLocalStateField`, but nothing automated asserts on it.
- [ ] Session teardown: run ~10 consecutive agent edits, confirm `destroy()` cleanly tears down each time — no lingering WS connections, no server memory growth.
- [ ] Smoke-test the bumped HTTP surface: a few `/api/edge/schema/:siteId` calls, an admin API call, and the collab WS upgrade route (`/api/collab/richtext/ws/:room`) — confirm routing/middleware/WS-upgrade behavior is unchanged between the old and new `hono`/`@hono/node-server` patch versions.
- [ ] Sanity-check the riskiest `pnpm.overrides` jumps (`uuid` 9→11, `sharp` major bump): confirm `@automerge/automerge-repo`-backed flows (layout collab/autosave) still generate valid document IDs, and that `packages/workers` (wrangler/miniflare dev flow, if used) still starts and serves requests locally.

**UI (client-side):**
- [ ] Manual rich-text field editing in the CMS admin (`RichTextFieldInput.tsx` → `RichTextTipTapEditor.tsx`, no agent involved) — edit, save, reload — confirms the client-side TipTap editor still round-trips against content the new agent-side path wrote, and vice versa.
- [ ] Remote cursors (`y-tiptap-collaboration-cursor.ts`) with two browser sessions on the same rich-text field — confirm cursors/selections still render correctly for each other (untouched code, but shares the same Yjs `"default"` XML fragment the rewritten server code now writes to directly — the most likely place a subtle fragment-shape mismatch would surface visually, e.g. marks in the wrong order or missing attrs).
- [ ] Visual editor (`VisualEditorShell.tsx`) general smoke test — open, make a layout change, revert, confirm no console errors.
- [ ] Trigger a live-collaboration conflict from the UI (or force one) and confirm the new copy reads sensibly in context: *"The agent hit an internal error while working on this task..."* for generic assertion failures vs. *"The layout could not be updated safely while live collaboration was active..."* for collab-specific ones.

Full background: [`2026-08-07/RICHTEXT-YJS-REWRITE-VERIFICATION.md`](./2026-08-07/RICHTEXT-YJS-REWRITE-VERIFICATION.md).

---

<!--
Template for new entries — copy below the "How to use this doc" note (newest section on top).
Cover everything the change touches, API and UI both, regardless of existing automated coverage:

## YYYY-MM-DD — <short change description>

<1-2 sentence summary of what changed and why, plus what automated tests already exist for it.>

**API (server-side):**
- [ ] <manual check 1>

**UI (client-side):**
- [ ] <manual check 1>

(Link to a fuller writeup in a dated docs/ folder if one exists, rather than duplicating detail here.)
-->
