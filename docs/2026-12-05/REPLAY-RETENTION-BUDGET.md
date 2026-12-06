# Session replay — playback, identity, retention budget (lane L21)

**Date:** 2026-12-05 · **Lane:** L21 `session-replay` · **Base:** `cbdb791a` · **Branch:** `lane/L21`
**Drives:** [SESSION-REPLAY-PLAYBACK-FINDINGS](./SESSION-REPLAY-PLAYBACK-FINDINGS.md) (R2–R5), `docs/progress/L21.md`
**Scope:** recorder chunking, player truth, S3 port contract, visitor grouping/identity, replay retention budget.

This document records the decisions whose blast radius crosses a module or an operational procedure. Each one names the
mechanism, the OSS precedent, the alternatives that lost, and the rollback.

---

## 1. The recorder emits independently playable chunks

**Root cause.** `createReplayModule` reset `lastFlushTime` on **every** emitted event and pruned the buffer to the last 60 s
on every event, so the flush condition `now - lastFlushTime > 600 s` was effectively unreachable in an active session and the
first minute of every recording was discarded. Flushes only happened on hide/unload; `visibilitychange` then restarted the
recorder, which is why 128 of 582 stored chunks held ≤ 2 events.

**Decision.** A chunk is sealed on a timer measured **from the chunk's start** (plus a hard event-count ceiling that seals
early, never prunes), and the next chunk is opened with `rrweb.record.takeFullSnapshot(true)`. In rrweb 2.x that call emits
`Meta` (type 4) then `FullSnapshot` (type 2) — verified in `rrweb/dist/rrweb.cjs` (`takeFullSnapshot$1`) — so every chunk
after the first begins with the pair the player needs to paint. Sealed chunks sit in a bounded outbox until the send is
acknowledged; a rejection is retried with backoff, and a chunk that carries only the snapshot pair is discarded because it
records nothing (it is the 2-event fragment class).

**OSS precedent.** rrweb's own guidance for splitting a recording is "a full snapshot at the start of every part"; Sentry's
replay segmenter emits a fresh snapshot per segment; PostHog's replay chunker rebuilds a snapshot when it starts a new block.
Retrying an unacknowledged batch is the standard client outbox (Sentry envelope queue, PostHog `retriable` batch).

**Alternatives.** (a) Flush every N events only — a slow session never flushes, and the tab is closed mid-chunk. (b) Keep the
ring buffer and just fix the timer — still loses the start of a long session. (c) Fire-and-forget `sendBeacon` for every flush
— no acknowledgement, so "keep until sent" is unenforceable. All rejected.

**Test.** `packages/browser-sdk/src/modules/replay.test.ts`: 90 s of continuous events → ≥ 3 chunks, each starting with
Meta + FullSnapshot, 90 incremental events present exactly once, and a rejected send retried with the same payload.

---

## 2. The console tells loading / empty / missing / error apart

**Root cause.** The table rendered the player only when the merged list was non-empty, the dynamic import had no `catch`, and
the player was never destroyed. A 404, a 403, an empty recording and a failed import were all the same blank card.

**Decision.** `ReplayPlaybackState` = `loading | ready | empty | missing | unavailable | error`; the admin renders the state
with a stated explanation and an event count, and `ReplayPlayer` mounts rrweb only for `ready`, wraps the import in
`try/catch` (with a retry), and calls the Svelte component's `$destroy()` on unmount and on every state change.

**Precedent.** Every player that embeds a lazy chunk (Sentry, FullStory) surfaces an explicit "recording unavailable" state;
a silent blank frame is indistinguishable from a broken product.

**Alternatives.** Treat empty as "not loaded yet" (parent) — the operator retries forever. Fetch-and-ignore errors — hides a
storage outage. Rejected.

---

## 3. One S3 port: 30900

**Root cause.** `svc/s3` is NodePort **9000:30900** (`deploy/overlays/local/kustomization.yaml`), and
`packages/server/.env.example` already said 30900 — but `scripts/rancher.mjs`'s header documented the removed compose-era
`19000` while its `SERVICES` table probed 30900, and the local `.env` carried `R2_ENDPOINT=http://127.0.0.1:19000`. Two
values for one address: the list (ClickHouse) looked healthy while every chunk read returned `null`.

**Decision.** **30900 is the contract**, named in one place per surface: `scripts/rancher.mjs` exports `S3_LOCAL_PORT` /
`S3_ENDPOINT`, its header and probe use them, `packages/server/.env.example` points at them, the API's composition root logs
`Replay storage is unavailable at <endpoint>` when a boot-time `HeadBucket` fails, and `pnpm rancher status` prints the s3 line
with the endpoint hint. `docs/2026-11-11/LOCAL-RANCHER-ENV.md` §3 now lists the NodePorts it actually uses (it also carried
stale 25432/16379/18123/14466/14467 rows).

**Alternatives.** Make 19000 the contract and add a forward — rejected: it needs a second mechanism (a script-owned forward)
for a port the NodePort already publishes, which the restart checklist explicitly moved away from.

---

## 4. Identity is resolved server-side and cached

**Root cause.** The only human identity available was `meta.userEmail`, which the browser filled from a JWT claim that this
deployment's token does not carry (0 of 155,199 events). Even if it had, a client-supplied email is not evidence of who the
user is.

**Decision.** The event's `meta.userId` is trustworthy (the ingest route stamps it from the verified request actor). A replay
row resolves `userId → { email, displayName }` through the ZITADEL adapter — `findUserById`, added here beside the existing
`findUserIdByEmail`, implemented once in `kernel/auth/zitadel/users.ts` so analytics may use it without importing another
domain's adapter. The result is cache-aside (5 min, 30 s negative for "no such user", 5 s suppression after a failure), and a
failure falls back to the numeric id. Client-supplied `userEmail`/`userName` are **dropped at ingest**.

**Precedent.** Sentry's user cache, GitHub's profile cache, and every "display name for an opaque id" surface: read once per
TTL, not once per row.

**Alternatives.** (a) Keep reading `meta.userEmail` — untrusted and empty. (b) A local users table — no email column exists
and ZITADEL is the only source. Rejected.

---

## 5. Visitor rows, filters, and the on-demand blob badge

**Root cause.** One row per session meant one person appeared N times, and "unique visitors" could not be read off the table.
The list also merged `storageKeys` in query order (`ORDER BY timestamp DESC`), so the chunk list read backwards.

**Decision.** The server groups sessions into **visitor rows**: `u:<userId>` when identified, `s:<sessionId>` when anonymous,
with session count, total chunks, last-seen, and the sessions nested. `storageKeys` is sorted **oldest → newest**. The list
accepts `q`/`userId`/`userEmail`, `from`/`to`, and `hasChunks`. An email search resolves to a user id through ZITADEL before
the query (`meta.userEmail` is never matched). A per-row "missing blob" badge is a **HEAD on demand** — `ReplayBlobStorage.headChunk`
behind the same route — never N probes on load. Sessions past the window are **badged, not hidden**: hiding makes the list
disagree with what the purge is about to delete, and the tenant cannot see why.

**Alternatives.** (a) Group on the client — the identity and the retention window are server facts, and the event limit would
make the grouping wrong without saying so. (b) Hide expired sessions — rejected above. (c) `HEAD` on every row at load — the
"N HEADs" failure the findings name.

---

## 6. Replay retention is a budget with a default, a cap, and a purge

**Root cause.** ClickHouse expires `analytics_events` at the table's 90-day TTL, while replay blobs in the bucket had **no**
expiry. That is a permanent split brain: the list keeps listing sessions whose bytes are gone, and the bucket grows without
bound.

**Decision.**

| Item | Value | Why |
|---|---|---|
| Default window | **30 days** | Replay is a full DOM recording (the most sensitive analytics surface); a tenant that never opens the page still gets a bounded window. PostHog's replay default is 30 days. |
| Default storage cap | **5 GiB per org** | Storage is billed per byte and the recorder's size is unbounded; a cap is what makes the promise enforceable. |
| Bounds | days **1–3,650**, bytes **50 MiB–1 TiB** | The contract's `.min()/.max()` are the single source; the server's request validator is derived from them, so the console copy and the server cannot disagree. |
| "Keep indefinitely" | **refused**, by name | It cannot be enforced while the cap is finite and rows TTL at 90 days. Silently clamping would be a false promise; `REPLAY_RETENTION_UNENFORCEABLE` says so. |
| Eviction unit | **whole oldest session** | Half a session cannot be played, and the player gives no clue which half is real. |
| Delete order | **blob, then row** | A crash between the two leaves a row whose blob is gone (visible via the badge); row-first leaves unreferenced blobs (invisible, unfindable). |
| Expired rows in the list | **badged, not hidden** | See §5. |

Enforcement is real for both stores: `planReplayRetention` (pure) computes expired rows and cap eviction; `applyReplayRetention`
deletes the blobs, then `ALTER TABLE analytics_events DELETE … AND event_type = 'session_replay.chunk' AND event_id IN (…)`
with `mutations_sync = 2`. Ordinary analytics events are never in a predicate. Paths: `POST /api/analytics/replay/retention/apply`
(admin, audited) and `pnpm --filter @noname/server replay:retention` (scheduled; `--dry-run` and `--org` supported).

Known cost, stated rather than discovered later: the usage figure on the retention panel comes from one org-scoped scan of
that org's replay rows (bounded at 200k). It is cheap at current volume (582 chunks); if a tenant reaches millions, the next
step is a ClickHouse aggregate (`count/sum` by session) rather than shipping every row to the API.

**Where the policy is stored.** As `replays/{orgId}/retention.json` in the replay bucket, cached 30 s with a generation fence
(the `tenant-settings.service.ts` pattern) and invalidated on write. Rationale: no repository owner exists for per-org replay
configuration and a Postgres column would need a migration this lane does not own. **Reported, not hidden:** the durable
alternative is a `replay_retention` row/column in Postgres with the same cache; it needs a drizzle migration and is the right
follow-up if a tenant's policy must survive a bucket loss. In production R2 is durable; in local dev the bucket has no PVC
(L18's item), so a dev pod restart also forgets a tenant's *policy* — it reverts to the default, which is safe (shorter), never
longer.

**Why not ClickHouse TTL for the replay rows?** TTL is a table-level property; it cannot vary per tenant and would expire
ordinary analytics events on the same schedule. **Why not `DROP PARTITION`?** Partitions are monthly and shared with every
other event type.

**Tests.** `replay-retention.test.ts` (default applies, raised limit honoured, expiry removes rows and blobs together, cap
evicts oldest first, over-max refused by name, indefinite refused by name, size resolution before the cap) and
`replay-routes.test.ts` (contract-parsed responses, PUT/POST behaviour, storage-unavailable skip).

---

## 7. Synthetic fixture — dropped by the owner

The findings' P2.10 (a synthetic rrweb fixture to open the player without browsing the storefront) is **not built**: the owner
ruled that walk **W13 records a real session** instead. `W14` then reopens it from the console and checks the states. No test
for the fixture exists.

---

## Rollback

- Recorder: revert `packages/browser-sdk/src/modules/replay.ts` and delete `replay.test.ts` — no stored-format change (chunks
  are still JSON/gzip arrays of rrweb events).
- Contract: `analyticsReplayRouteTable.sessions` returns `visitors` instead of `sessions`; the client and the route change in
  the same commit, so a revert must take both. No data migration.
- Retention: deleting the `retention.json` object restores the 30-day/5 GiB default; no rows were rewritten and no column was
  added.
- Purge: `--dry-run` prints the plan without deleting; the mutation predicate is event-type-scoped, so it cannot touch
  analytics.
