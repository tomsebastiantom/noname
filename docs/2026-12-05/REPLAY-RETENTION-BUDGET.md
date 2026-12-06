# Session replay — playback, identity, retention budget (lane L21)

**Date:** 2026-12-05 · **Lane:** L21 `session-replay` · **Base:** `cbdb791a` · **Branch:** `lane/L21`
**Drives:** [SESSION-REPLAY-PLAYBACK-FINDINGS](./SESSION-REPLAY-PLAYBACK-FINDINGS.md) (R2–R5), `docs/progress/L21.md`
**Scope:** recorder chunking, player truth, S3 port contract, visitor grouping/identity, replay retention budget.
**Row labels:** the backlog names these **I1** (replay playback) / **I2** (replay usability) / **I3** (retention budget). The
old `H1–H4` identifiers belong to the owner-only infrastructure rows and are not this lane.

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
with `mutations_sync = 2`, in bounded slices of 5,000 ids. Ordinary analytics events are never in a predicate. Paths:
`POST /api/analytics/replay/retention/apply` and `pnpm --filter @noname/server replay:retention` (`--dry-run`, `--org`).

**Audit.** Both writes are recorded, with the actor, as server analytics events ingested synchronously:
`session_replay.retention.updated` (`before`/`after` policy) and `session_replay.retention.applied` (policy + what was removed).
There is no general admin audit table in this tree, so the analytics sink is the record — say so rather than claiming a table
that does not exist. A failed audit write fails the request (the run is idempotent, so a retry records it and deletes nothing new).

**Removal counts are the store's, not the request's.** `removedRows` is ClickHouse's `written_rows` for the mutation (falling
back to the requested count only when ClickHouse does not report one); `removedBlobs` counts only keys S3 listed as `Deleted`.
A per-key `DeleteObjects` error puts the key in `failedKeys`, its row is **kept**, and `failedBlobs` is reported — deleting the
row of a blob that survived is exactly the orphan the blobs-first order exists to prevent.

Known cost, stated rather than discovered later: the usage figure on the retention panel, and the purge's scan, come from one
org-scoped read of that org's replay rows (bounded at 200k, **oldest first** so expiry is never missed). Above the bound the
newest rows are invisible to that pass, which under-reports usage and the cap until the expired rows are gone — repeated runs
converge on a 30-day window because the oldest rows are the ones each pass removes. At that volume the next step is a ClickHouse
aggregate (`count/sum` by session) rather than shipping every row to the API.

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
evicts oldest first, over-max refused by name, indefinite refused by name, size resolution before the cap, **a read failure
refuses the purge**, an invalid stored policy refuses a partial update but accepts a full repair, a dry run resolves sizes) and
`replay-routes.test.ts` (contract-parsed responses, PUT/POST behaviour, storage-unavailable skip, **a read failure deletes
nothing**, a refused blob keeps its row, malformed JSON → 400, the policy object is not served as a chunk, audit events).

---

## 7. Round 2 — the fail-closed rule, delivery transports, and what is honestly still owed

**P0: a policy read failure must never become the default window.** The first cut mapped "no stored object" and "could not read
it" (and "stored object is invalid") onto the same default. A transient bucket error would then shorten a 365-day tenant to 30
days and purge. The policy read now returns a state — `ok` (including genuinely missing), `invalid`, `unreadable` — and
**destructive paths refuse unless it is `ok`** (`REPLAY_RETENTION_STORAGE_UNAVAILABLE`, 503 on the route, exit 2 from the CLI).
Display still falls back to the default numbers, carrying the state so the console says the purge is blocked. A partial update
against an unusable stored policy is refused too (merging with the default would write a shorter window); a **full replacement**
is the explicit repair. Test: `readPolicy` throws → the apply route answers 503 and calls neither `deleteChunks` nor
`deleteReplayChunkEvents`.

**Chunk delivery.** The acknowledged send must not use `keepalive`: the Fetch spec caps a keepalive body at 64 KiB, and a
gzipped full snapshot routinely exceeds it, so the *normal* path would have failed with a network error and been dropped after
the retries. Only the unload path uses `navigator.sendBeacon`, it now carries **gzipped** bytes, honours the boolean answer, and
writes a refused chunk to `sessionStorage` for the next page load (the outbox overflow does the same instead of dropping the
recording's head). Tests: a >64 KiB chunk sent once with no `keepalive`; `sendBeacon → false` persisted and delivered by the
next module.

**Identity.** `meta.userId` / `meta.user` are now dropped at ingest as well as email/name: the replay console stitches identity
from `meta.userId`, so leaving the browser's value would let an anonymous tab adopt a real ZITADEL user and render that person's
name and email. Only the edge-asserted actor stamps an event. The kernel by-id read re-throws non-404 failures (the 5 s failure
suppression is therefore reachable; an outage is no longer cached as a 30 s "no such user"), and the unused auth-adapter by-id
shim is deleted.

**Storage errors are not "missing".** `getChunk`/`headChunk` return `found | missing | unavailable`; a configured-but-down
bucket answers 503 `REPLAY_STORAGE_DOWN` (so the console's "storage is unavailable" state is reachable) instead of 404 "expired".

**Known limits and owed work (not silently skipped):**
- The purge has **no scheduler** in this repository (no CronJob, and `deploy/**` is L18's): the path exists as an admin action
  and `pnpm --filter @noname/server replay:retention`, which a cron/Kubernetes Job can call. Wiring the Job is owed.
- The purge is **synchronous** (one request, batched 5,000-id deletes, per-row size HEADs). For a 200k-row org it would outlive
  a proxy timeout; an async job with an id is the shape to move to, not a bigger timeout.
- The console's new copy is **English literals with optional-prop defaults**, not catalog/layout-defaults entries
  (`packages/catalog/src/admin-components.ts`, `layout-defaults/src/labels.ts` were left untouched to avoid a cross-package
  props-migration in this lane). The action names and filter params *are* declared in
  `packages/catalog/src/admin-actions.ts`.
- The retention policy lives in the bucket (see §6); a Postgres row/column is the durable alternative and needs a migration.

---

## 8. Synthetic fixture — dropped by the owner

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
  added. An unreadable object blocks the purge rather than reverting it.
- Purge: `--dry-run` prints the plan without deleting (sizes resolved, so the numbers are the ones the real run would act on);
  the mutation predicate is event-type-scoped, so it cannot touch analytics.
