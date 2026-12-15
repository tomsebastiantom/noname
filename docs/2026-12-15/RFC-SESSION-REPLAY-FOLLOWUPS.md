# RFC: Session Replay follow-ups

**Date:** 2026-12-15 (America/New_York)
**Status:** Accepted; M1 (keyset pagination + availability cache) and M2 (interaction timeline) implemented in this round. M3-M7 are queued one at a time.
**Owner instruction:** implement the follow-ups one by one, test after each, always keep the player/list visible in the UI, run a live browser walk, then commit.

## 1. Context

Phase 1 shipped the flat playable-session list, human labels, deep links, diagnostics and a separate Retention tab. This
RFC tracks everything intentionally left out of that change so the list remains correct as data grows and so an
operator can evaluate a session more deeply.

The rule for every milestone:

- the server decides what is playable/sortable/paged;
- the UI only renders the server result; no storage keys or chunk names in the primary list;
- a follow-up has its own tests and a live sidebar-browser walk before its commit;
- capture changes (what we record) are separate from presentation changes (how we show it).

## 2. Milestones

### M1 - Keyset pagination and server-side availability cache

**Status:** implemented in this round.

**Problem.** The list endpoint used a hard `LIMIT 500`: sessions older than that were unreachable, a client could not
request "the next page", and every refresh issued one `HEAD` per session with up to 500 probes. The old user-filter path
also ordered sessions by raw id rather than last activity.

**What changed.**

- `listReplaySessionRefs` replaces the two id-only reads. One ClickHouse query returns
  `(sessionId, lastTimestamp)` in `ORDER BY max(timestamp) DESC, sessionId DESC`.
- The page cursor is opaque base64url JSON `{ lastTimestamp, sessionId }`; the SQL compares the grouped aggregate with
  it (`HAVING ...`), so no growing `OFFSET` scan. A malformed cursor is `400 INVALID_CURSOR`, not a silent page reset.
- The page asks for `limit + 1` refs to learn whether a next page exists without counting the estate. The cursor is
  built from the last **raw** ref, so hidden (expired/missing) sessions cannot make a client loop or skip a page.
- The user-filter selection is a subquery over `analytics_events`, so its page order still follows the session's last
  activity rather than the identification event.
- API: `limit` defaults to 50 (max 100), `cursor` is optional, response adds `nextCursor`. The client exposes explicit
  **First / Previous / Page N / Next** controls: Next fetches the next keyset page and replaces the rows, Previous pops
  the page-cursor history stack, First requests page one. Deep links walk pages until the requested session is found or
  the list ends. No append/"Load more" mode. A retention apply clears the availability cache.
- Availability is resolved by a bounded, single-flight, TTL+LRU cache. Concurrent probes for one key share one
  `HEAD`; `unavailable` is never cached; `clear()` bumps a generation so an in-flight probe from before a purge cannot
  repopulate a stale "present".
- First-chunk probes run with bounded concurrency (8) within one page.

**Why.** It removes the hard reachability ceiling, makes repeated list refreshes cheap, and prevents a storage outage
or purge from masquerading as fresh availability. Cursor + cache are server-owned; the UI just pages the result.

**Acceptance.**

- page 2 contains no session from page 1 and does not scan an offset;
- malformed/stale cursor is rejected (or a stale cursor returns the next safe page);
- filtering can leave a short page with a non-null cursor, and Next continues to the following page; Previous/First
  return to visited pages/page one;
- a deep link older than page 1 resolves;
- two list requests inside TTL do one `HEAD` per key; outage probes retry; retention apply invalidates;
- route/server/contract tests cover cursor, cache, cache clear and the user-filter query path.

### M2 - Interaction timeline in the player

**Status:** implemented in this round.

**Problem.** The rrweb player gave visual playback, speed and skip-inactive, but no human-readable list of what
happened. Finding a click or navigation in a long recording still meant scrubbing.

**What changed.** `replay-timeline.ts` derives at most 200 markers from the recorded events: navigation (safe pathname
only, query/fragment stripped), click/double-click, input and custom events. The player renders them below the
controller; selecting a marker calls `rrweb-player.goto(offset, true)`. High-volume events (mouse move, mutations,
scroll) stay out of the list; the raw event count stays in diagnostics. Labels come from the spec props.

**Why.** It is the visible evaluation gain that does not require new capture: an operator can jump to an interaction
without exposing raw event ids. It also gives later console/network/error markers a natural place to attach.

**Acceptance.**

- marker derivation is a pure tested function; URL query strings never appear in labels;
- the player renders the timeline only for a ready recording, and a marker click seeks;
- empty recordings and missing/partial state screens remain unchanged.

### M3 - Console capture

**Status:** queued. Requires recorder + payload work; not a presentation-only change.

Capture console levels (at least warn/error; decide on all levels) as replay events with a sanitized, bounded payload,
masked/redacted values, and a cap per session. Show a Console panel/timeline channel only when the recording contains
these events; older recordings simply do not show it. Needs privacy review because console text may contain secrets or
personal data. Acceptance: SDK capture config, payload shape/contract, deterministic masking tests, size bound, panel
rendering from recorded data only.

### M4 - Network capture

**Status:** queued. Requires recorder + payload work.

Record fetch/XHR spans with method, sanitized URL (no query/token), status, duration and optional size; explicitly skip
SDK telemetry endpoints to avoid the self-observation class fixed in Phase 1. Show a Network panel/timeline channel;
no request headers/bodies by default. Needs a payload budget and concurrency/retention decision. Acceptance: self-
telemetry exclusion test, URL sanitization test, failure/timeout representation, panel only when captured data exists.

### M5 - DOM inspector

**Status:** queued. UI over existing rrweb snapshots; depends on a product decision about what is inspectable.

Provide an element picker/inspector over the player's recorded DOM, similar to browser devtools, without exposing
unmasked values. Start read-only (tag, attributes allowed by the existing mask policy, DOM path); no editing. Needs
accessibility and performance bounds on large snapshots. Acceptance: selecting an element shows a bounded inspector;
masked fields remain masked; no replay re-record needed.

### M6 - Error and trace correlation

**Status:** queued. Needs a server read/correlation path and a UI timeline channel.

Correlate recorded `frontend.error` events and trace/span IDs with the replay session/time so errors and traces appear
as markers and can be jumped to. The error module already sends `sessionId`, `traceId` and `spanId`; confirm retention
and permissions before showing them. Acceptance: replay timeline shows only errors from the same org/session; missing
correlation degrades silently; no cross-tenant reads.

### M7 - Highlights and sharing

**Status:** queued. Needs persistence + permissions.

Save a timestamp/range on a recording as a highlight and produce a permission-checked share link that opens the replay
at that timestamp. Decide ownership, revocation and whether highlights are copied into a `schedule`/export path.
Acceptance: highlight create/list/delete with audit; share link respects replay access and retention; opening the link
seeks to the saved moment.

### M8 - Session-scoped playback endpoint (optional)

**Status:** optional, queued.

Move chunk merging behind the server so the browser receives replay events without storage keys. The current Phase 1
keeps storage keys in the wire only for playback and hides them from the UI. This is an API cleanup; it should wait
until M3/M4 define the final playback payload shape.

### M9 - Optional Group by visitor view (optional)

**Status:** optional, not required for M1-M2.

One list remains the default and the only session index. If operators need customer-centric browsing, add a toggle
over the same flat data; it must not reintroduce the visitor → sessions → chunks nested list. Acceptance: toggle
preserves URL filters/selection and has no second API shape.

## 3. Ordering

1. **M1 + M2** - shipped in this round: the list is now reachable at scale and the player has a jump list.
2. **M6** error/trace correlation first among evaluation items because it uses existing data and has the best
   debugging payoff per unit of capture risk.
3. **M3 + M4** console/network capture as one capture-pipeline decision with privacy/size review.
4. **M5** DOM inspector over existing snapshots.
5. **M7** highlights/sharing once evaluation markers are stable.
6. **M8/M9** cleanup/optional views last.

## 4. Cross-cutting guards

- **No telemetry loops:** any new network/console capture must ignore the SDK's own endpoints (the Phase 1
  `resource_timing` lesson).
- **Masking first:** console/network/DOM payloads are sanitized and bounded before leaving the browser.
- **Server owns list truth:** playable/sort/cursor/cache remain server-side; the client has no hidden-session store.
- **Retention:** new payloads use the same tenant window/cap/orphan rules; applying retention invalidates availability
  and playback caches.
- **Old recordings remain valid:** new panels render only when the payload contains the data; they never assume every
  replay has console/network events.
- **Per-milestone proof:** targeted tests + typecheck + `pnpm check`, then a sidebar-browser walk, then commit.

## 5. Current evidence

- M1: `replay-sessions.test.ts` keyset/cursor coverage, `replay-availability-cache.test.ts` TTL/single-flight/no-cache
  outage/generation coverage, route tests for cursor validation, head-probe reuse and purge invalidation, ClickHouse
  adapter keyset/user-filter SQL coverage, scheduled-sweep cache invalidation coverage; agent caller updated.
- M2: `replay-timeline.test.ts` marker derivation + URL sanitization; `ReplayPlayer` renders timeline and calls
  `goto` (`ReplayPlayer.test.tsx`); chunk-Meta navigation dedupe; catalog/spec labels added.
- Final targeted run: **22 files / 135 tests**; affected package typechecks and `pnpm check` exit 0 (7 pre-existing
  warnings). Live sidebar-browser walk and review resolutions are recorded in `docs/progress/lead.md` for this
  round.

## 6. Decision record for M1 (pagination + availability)

**Page selection alternatives**

| Option | Cost / blast radius | Why not / why chosen |
|---|---|---|
| Keep `LIMIT 500` and slice in the browser | tiny; client-only | sessions past 500 stay unreachable and the server still reads/probes a fixed 500-session page. Rejected: it does not scale. |
| `OFFSET` pagination | small; SQL + client offset state | ClickHouse must scan the skipped groups; inserts between calls shift rows and duplicate/skip sessions. Rejected: growing cost and unstable pages. |
| **Keyset cursor `(lastTimestamp, sessionId)`** | medium; one read port, contract and client append path | chosen: constant-size page key, stable tie-break, no offset scan; asks for `limit + 1` to avoid counting. Matches cursor APIs ([GitHub REST pagination](https://docs.github.com/en/rest/using-the-rest-api/using-pagination-in-the-rest-api), [Stripe `starting_after`](https://docs.stripe.com/api/pagination)) and SQL keyset practice. |
| Precompute a materialised session index | high; new write path/migration | would make paging cheapest at very large scale, but needs ingestion/sweeper synchronisation and a backfill. Deferred; current ClickHouse aggregate is the source of truth. |

The selected design keeps one read port (`listReplaySessionRefs`) and one order rule for both the normal and user-filter
paths. The user-filter subquery is deliberate so filtering by user does not sort by identification-event order.

**Availability alternatives**

| Option | Cost / blast radius | Why not / why chosen |
|---|---|---|
| No cache; one `HEAD` per session per request | zero new code | repeated list refreshes hammer the object store; a page of 50 means 50 probes even when nothing changed. Rejected for repeated reads. |
| **TTL + single-flight + LRU cache (30 s, bounded), clear generation** | small; route-local cache | chosen: absorbs render/refresh bursts, dedupes concurrent keys, never caches an outage, and a retention apply cannot be repopulated by a pre-apply in-flight probe. Precedent: the repo's own retention/identity caches already use TTL + single-flight; the pattern is standard ([Go `singleflight`](https://pkg.go.dev/golang.org/x/sync/singleflight), cache-aside). |
| Persist availability at ingest/retention | medium-high; schema + write path | most accurate long-term, but the object store is the truth and can lose an object independently of our rows; requires orphan reconciliation. Better as the next step after measuring cache hit rates. |
| Batch/list bucket inventory | medium-high; adapter work | reduces individual HEAD calls but raises consistency/latency and requires adapter capabilities. Not needed with bounded pages. |

Chosen: keyset cursor + bounded page (50 default, 100 max) + TTL/single-flight availability cache with
generation-scoped clear. The abort/rollback is small: server and client already have failing tests for malformed
cursors and cache invalidation; reverting M1 reverts the new cursor and cache modules only.
