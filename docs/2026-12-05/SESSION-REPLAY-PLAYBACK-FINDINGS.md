# Session replay — why playback fails, and the next steps

**Date:** 2026-12-05 · **Lane:** observability / session replay · **Status:** findings only, no product code changed
**Scope:** `/admin/settings/replay`, `POST /api/analytics/replay`, `GET /api/analytics/replay/sessions`, rrweb player
**Related:** [ANALYTICS-REPLAY-PENDING](../2026-07-27/ANALYTICS-REPLAY-PENDING.md) ·
[BROWSER-SDK-INTEGRATION](../2026-07-27/BROWSER-SDK-INTEGRATION.md) ·
[OBSERVABILITY-AUTH-MODEL](../2026-07-27/OBSERVABILITY-AUTH-MODEL.md)

---

## Verdict

Playback is not one bug. Three independent failures stack up:

1. **Recorded blobs are not durable in local dev.** The `s3` deployment has no PVC, so every pod restart
   deletes every replay chunk while ClickHouse keeps the session rows. The admin then lists sessions whose
   bytes no longer exist.
2. **The blob store is unreachable right now.** Nothing is listening on `127.0.0.1:19000` (the configured
   `R2_ENDPOINT`) or `30900`. Session rows come from ClickHouse, so the list looks healthy while every chunk
   read fails.
3. **The recorder produces unplayable fragments.** It only flushes on tab hide/unload and prunes its buffer
   to the last 60 seconds on every event. 128 of 582 stored chunks contain at most two rrweb events, and some
   sessions contain only 2–4 events in total.

The tenant boundary itself is correct (see §3). The identity column is not: 0 of 155,199 analytics events
carry an email, so the table can only show a numeric Zitadel id (see §4).

**Not proven in this pass:** a live player failure was not captured end to end. The API was cycling between
restarts while another lane edited the tree, and the current port state makes chunk reads impossible. The
claims below are either queried facts or code-path consequences; each is labelled.

---

## 1. Facts from the running data

Read-only queries against ClickHouse (`app.analytics_events`), 2026-12-05:

| Metric | Value |
|---|---|
| `session_replay.chunk` events | **582** |
| Sessions with at least one chunk | **56** |
| rrweb events recorded across chunks | **9,642** |
| Chunks with **≤ 2** events | **128** (22%) |
| Smallest / largest chunk | **1 / 1,208** events |
| Sessions with only 2–4 events total | at least **5** (e.g. `1d212a1d…`, `7e6ec1e1…`, `bc2f7d26…`) |
| Events with `meta.userEmail` | **0** of **155,199** |
| Events with `meta.userId` | **64,694** |

Reproduce:

```bash
# CLICKHOUSE_USER / CLICKHOUSE_PASSWORD come from .env
curl -s -u "$CLICKHOUSE_USER:$CLICKHOUSE_PASSWORD" \
  "http://127.0.0.1:30123/?query=$(printf %s \
  "SELECT count(), uniqExact(session_id), sum(toUInt32OrZero(JSONExtractString(meta,'eventCount'))), countIf(toUInt32OrZero(JSONExtractString(meta,'eventCount'))<=2) FROM app.analytics_events WHERE event_type='session_replay.chunk'" \
  | jq -sRr @uri)"
```

The 2-event chunks matter because rrweb needs a `Meta` event plus a `FullSnapshot` before it can paint
anything. A fragment that begins mid-stream (mouse move, scroll) renders an empty player even when the bytes
are present.

---

## 2. Root causes

### R1 — replay blobs are ephemeral in local dev (primary cause for old sessions)

`kubectl -n noname get pvc` shows `clickhouse-data`, `dragonfly-data`, `postgres-data`, `zitadel-keys`.
**There is no PVC for s3.** The `s3` deployment declares no data volume and no `volumeMounts` (only the
projected service-account volume), so s3rver writes into the container's writable layer. The pod reports
**7 restarts**. Every restart discards every stored chunk.

ClickHouse rows survive because they live on `clickhouse-data`. The result is a permanent split brain:
`sessions` lists a recording, `GET /replay/chunks/:key` answers 404, the client merges an empty array and
renders nothing.

*Inference, not an observed 404:* the PVC and restart facts are observed; the 404 is what the storage adapter
returns when `getChunk` cannot find the key ([replay-storage.ts](../../packages/server/src/domains/analytics/replay-storage.ts) — it swallows the
error and returns `null`).

Production is unaffected in the same way because it uses R2, but dev is the environment every replay test
uses, so the feature is effectively untestable across a pod restart.

### R2 — the blob endpoint is down and the config disagrees with itself

- `.env` sets `R2_ENDPOINT=http://127.0.0.1:19000`; **19000 is closed**.
- [`scripts/rancher.mjs`](../../scripts/rancher.mjs) documents `s3 http -> 19000` in its header, but its
  `SERVICES` table probes **30900**.
- An earlier API boot failed with `Object storage unreachable at http://127.0.0.1:30900 … replay all fail
  until this is fixed`, which is the same mismatch from the other side.

Either port can be made to work, but only one of them is a contract. Until the port-forward exists, every
`getChunk` returns `null` and playback is impossible regardless of what is stored.

### R3 — the recorder keeps at most the last 60 seconds and almost never flushes

[`packages/browser-sdk/src/modules/replay.ts`](../../packages/browser-sdk/src/modules/replay.ts):

- Line 82 sets `lastFlushTime = Date.now()` on **every** emitted event.
- Lines 102–104 flush only when `Date.now() - lastFlushTime > maxDurationMs` (600 s). Because the clock is
  reset on each event, that condition is effectively never true during an active session.
- Lines 99–100 drop every buffered event older than `RING_BUFFER_MS` (60 s) on every event.

So a five-minute recording keeps only its last minute, and the bytes are sent only when the tab hides or the
page unloads. Tab switches call `stop()` (flush) and then `start()` (new Meta + FullSnapshot), which is why
so many chunks contain one or two events.

The ring buffer is also why the start of a long session is missing even when a large chunk (1,208 events)
does survive.

### R4 — the UI cannot tell “empty” from “broken”

- [`SessionReplayAdmin.tsx`](../../packages/client/src/admin/components/replay/SessionReplayAdmin.tsx) renders
  the player only when `playerEvents.length > 0`; otherwise the click appears to do nothing.
- [`ReplayPlayer.tsx`](../../packages/client/src/admin/components/replay/ReplayPlayer.tsx) dynamic-imports
  `rrweb-player` and its CSS inside a `void (async () => …)()` with no `catch`. A failed import leaves a blank
  card and no message.
- `ReplayPlayer` never calls the player's destroy method on unmount.
- Chunk keys are accumulated from a `ORDER BY timestamp DESC` query and merged newest-first. rrweb re-sorts
  events internally, so this is not fatal, but the “Load chunk” list reads backwards.

### R5 — there is no human identity to show

The SDK does support `user.email` (`modules/analytics.ts`), and the client passes
`sessionUserEmail()` from the JWT ([browser-observability.ts](../../packages/client/src/platform/browser-observability.ts)).
The Zitadel access token in this deployment carries no `email` claim, so only `{ id }` is set. The observed
data agrees: zero emails in the whole analytics table.

`loadReplaySessionIdentities` reads `meta.userEmail` / `meta.userId` from **all** events in the session, not
just chunk events, which is why the numeric id appears at all. There is no local users table with an email
column; Zitadel is the only source. A display name therefore requires a server-side `userId → Zitadel user`
lookup (the adapter already has `findUserIdByEmail`, but no by-id read).

---

## 3. Tenant scoping — correct

Checked, not assumed:

| Layer | Guarantee |
|---|---|
| List query | `service.query({ orgId, eventType: "session_replay.chunk", … })`; ClickHouse adds `org_id = {orgId}` |
| Chunk route | `requireTrustedOrgId`, then `assertReplayStorageKey(orgId, key)` |
| Key format | writer and reader both use `replays/{orgId}/{sessionId}/{chunkId}.json[.gz]` |
| Cross-org read | rejected with **403**, not a filtered 404 |

Nothing in the admin surface lets one tenant list or fetch another tenant's session. The observed 56
sessions all belong to org `398655937176469540` (`yogastore`).

---

## 4. What the admin can show today

| Column | Source | Available now |
|---|---|---|
| Session id | `session_id` | yes |
| User | `meta.userId`, stitched across all events | numeric id only |
| Email / name | `meta.userEmail` | **no data exists** |
| Chunks | count of chunk events | yes |
| Last activity | max chunk timestamp | yes |
| Identified mid-session | `user_identified` event | yes |

---

## 5. Next steps

### P0 — make playback possible again

1. **Persist the blob store.** Add a PVC to the `s3` deployment and mount s3rver's data directory; or point
   dev at a durable MinIO/R2. Acceptance: restart the s3 pod, `GET /api/analytics/replay/chunks/<key>` still
   returns 200 for a chunk written before the restart.
2. **Pick one S3 port.** Align `.env`, `scripts/rancher.mjs`, and the Rancher Port Forwarding rows on a
   single number. Acceptance: `Test-NetConnection 127.0.0.1 -Port <n>` true, and `/health` boots without the
   object-storage 503.
3. **Tell the truth in the UI.** Pass an explicit state to the player: `loading` / `empty` / `missing` /
   `error`; show “No events in these chunks” and “Replay storage is unavailable”; show the event count.
   Wrap the dynamic import in `try/catch`; dispose the player on unmount. Acceptance: an empty chunk and a
   403/404 chunk both produce a visible explanation, never a blank card.
4. **Fix the recorder.** Flush on a timer from the chunk start (not the last event), keep the buffer until it
   is sent, and emit a fresh Meta + FullSnapshot at each chunk boundary. Acceptance (unit test with fake
   timers): 90 s of continuous events yields at least three chunks, every chunk starts with a full snapshot,
   and no event older than the chunk is dropped before send.

### P1 — make it usable

5. **Human identity.** Add a cached `userId → { email, displayName }` lookup through the Zitadel adapter and
   show `Name <email>` with the id underneath. Fall back to the id when Zitadel is unavailable. Do not trust
   client-supplied emails.
6. **Visitor grouping.** Group rows by `userId` (identified) or `sessionId` (anonymous): one visitor row with
   session count, last seen, and total chunks; expand to sessions. This is what “unique visitor session”
   needs — the current table is one row per session, so one person appears N times.
7. **Filters and playability.** Add Today / date range, “only sessions with stored chunks”, and a per-row
   “blob missing” badge (check the first chunk on demand, not 500 HEADs on page load).
8. **Order.** Return `storageKeys` oldest→newest, or sort in the client, so chunk order matches the timeline.

### P2 — optional

9. Retention parity: ClickHouse rows and blobs must expire on the same schedule, or the list will always
   accumulate unplayable sessions.
10. A synthetic rrweb fixture (Meta, FullSnapshot, click, scroll, input) posted for today, so playback can be
    tested without browsing the storefront.

---

## 6. Open questions

1. Is ephemeral dev storage acceptable (and only production R2 must be durable), or should dev also survive a
   pod restart? This decides whether P0.1 is a deployment fix or a code fix.
2. Should old sessions whose blobs are gone stay visible with a warning, or be hidden? Hiding requires a
   storage check the list does not do today.

---

## 7. Files inspected

- [`packages/browser-sdk/src/modules/replay.ts`](../../packages/browser-sdk/src/modules/replay.ts) — recorder,
  flush, ring buffer
- [`packages/client/src/admin/components/replay/ReplayPlayer.tsx`](../../packages/client/src/admin/components/replay/ReplayPlayer.tsx)
  — rrweb mount
- [`packages/client/src/admin/components/replay/SessionReplayAdmin.tsx`](../../packages/client/src/admin/components/replay/SessionReplayAdmin.tsx)
  — table, search, empty states
- [`packages/client/src/data/session-replay.ts`](../../packages/client/src/data/session-replay.ts) — chunk merge
- [`packages/client/src/core/actions/replay.ts`](../../packages/client/src/core/actions/replay.ts) — actions
- [`packages/server/src/domains/analytics/replay-sessions.ts`](../../packages/server/src/domains/analytics/replay-sessions.ts)
  — grouping, identity merge
- [`packages/server/src/domains/analytics/http/routes/replay.ts`](../../packages/server/src/domains/analytics/http/routes/replay.ts)
  — read guards
- [`packages/server/src/domains/analytics/replay-storage.ts`](../../packages/server/src/domains/analytics/replay-storage.ts)
  — S3 read/write
- [`packages/server/src/domains/analytics/adapters/clickhouse.ts`](../../packages/server/src/domains/analytics/adapters/clickhouse.ts)
  — `ORDER BY timestamp DESC`, identity SQL
- [`packages/client/src/platform/browser-observability.ts`](../../packages/client/src/platform/browser-observability.ts)
  — SDK init, user sync
- [`packages/client/src/auth/session.ts`](../../packages/client/src/auth/session.ts) — JWT email claim

---

## 8. Operational note for this pass

The local API was restarted once during diagnosis and then stopped at the operator's instruction. Port 3100
is **closed** at the time of writing. No product code was edited; this document is the only artifact.
