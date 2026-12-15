# Decision: Session Replay experience

**Date:** 2026-12-15 (America/New_York)  
**Status:** Approved by the owner on 2026-12-15; Phase 1 implemented and verified (evidence in `docs/progress/lead.md`).  
**Scope:** the admin Session Replay page, its player, the session-list read API, and the placement of replay retention controls.

## 1. Why this document exists

Owner feedback while using `/admin/settings/replay`:

> When I click an available session, why do I still see a list of recorded sessions? We do not need to show
> sessions that are not actually available in storage; only what is available makes the UX much simpler. And the
> session name is shown as big IDs/chunk names - I should click a session, not see a chunk name. Can we make this
> more user-friendly and more durable?

The current page mixes three different jobs into one long screen:

1. **Find a session** (visitor/session list and filters).
2. **Watch and evaluate a recording** (the player and session detail).
3. **Configure retention** (days, storage cap, apply now).

> **Implementation note (2026-12-15):** The owner approved the recommended choices and asked to implement them.
> Section 2 describes the page and API **before** this change. The implemented Phase 1 now uses:
>
> - a **flat, playable-only session list** from the server (one item per session; no visitor grouping, no
>   `hasChunks`, no expired/missing/no-key rows; a storage outage returns 503 instead of an empty list);
> - one client session list + one player, human session labels (person/email or `Anonymous visitor #XXXX`),
>   `?session=<id>` deep links/back-forward, a separate **Retention** tab and a collapsed **Diagnostics** disclosure;
> - no `Check storage`, `Load chunk`, chunk column, storage keys, `Show unavailable`, `Only sessions with stored
>   chunks`, per-row probes or chunk preview in the primary UI/action surface;
> - server-owned filtering, sorting and availability; the client only renders the session list and player.
>
> Verified with targeted replay/catalog/layout tests **16 files / 100 tests**, affected package typechecks
> (server, contracts, client, catalog, layout-defaults), `pnpm check`, and a live browser walk: flat playable
> rows with human labels, `?session=` selection and direct reload, player loading, Diagnostics disclosure,
> Back to sessions, mobile list/player split and the Retention tab. The follow-up RFC
> [`RFC-SESSION-REPLAY-FOLLOWUPS.md`](RFC-SESSION-REPLAY-FOLLOWUPS.md) records the next milestones; M1 (server-side
> keyset pagination + availability cache) and M2 (interaction timeline) are now implemented. M3-M7 (console/network/
> DOM capture, error/trace markers, highlights/sharing) remain queued one at a time.

It also exposes implementation concepts - session UUIDs, chunk counts, chunk storage keys, blob
`HEAD` probes, and "Load chunk" - as primary UI. The result is noisy, makes "Play" feel like it did not
navigate anywhere, and hides the one question an operator should be able to answer at a glance:
**"Can I watch this session now?"**

This document inventories the current behavior, compares the common patterns in PostHog, Sentry and
OpenReplay, lists the options, and recommends a phased direction for approval. No implementation is included
in this change.

## 2. What the page did before this change

### 2.1 Client

`packages/client/src/admin/components/replay/SessionReplayAdmin.tsx` renders:

- a **visitor table**: one row per identified visitor or anonymous browser session;
- an expandable **`Sessions`** control on each visitor row, which reveals a nested list of sessions;
- inside each session: the raw `sessionId` as a `<code>` chip, chunk count, timestamp, `Play session`,
  `Check storage`, every storage key as another `<code>` chip, `Load chunk` per storage key, and a blob probe badge;
- a separate **Session detail** card below the table, with the rrweb player;
- a separate **Replay retention** card below the player.

"Play session" does not change the view. It writes playback state and fills the Session detail card below;
the visitor table and expanded session list stay on screen. The page therefore shows:

- one visitor list,
- a second nested session list,
- a third detail/player card,
- and retention settings underneath.

### 2.2 Server list

`packages/server/src/domains/analytics/replay-sessions.ts` builds the list:

- it selects sessions ordered by last activity (default limit 500);
- it groups sessions by visitor (this was deliberate: the previous one-row-per-session table made one person
  appear N times and hid unique-visitor counts - see the contract comment in
  `packages/contracts/src/analytics-replay.ts`);
- it applies `hasChunks` by keeping sessions with **at least one `storageKeys` entry in the analytics chunk
  rows**. This is metadata presence, not an object-store check;
- it probes the **first chunk key** in object storage for every listed session and returns `available: false`
  when the blob reports `missing`.

The list API returns unavailable sessions too. The client hides them by default through a local filter and
re-exposes them through `Show unavailable recordings`.

### 2.3 The overlapping "storage" concepts

There are currently three different checks presented as if they were one thing:

| Concept | What it checks | What it does not check |
|---|---|---|
| `Only sessions with stored chunks` | The analytics row has at least one storage key | Whether the blob still exists, whether it is readable, whether it contains playable events |
| `available` | A server-side `HEAD` on the first chunk key | Later chunks, event content, or a complete recording |
| `Check storage` button | Another `HEAD` on the first chunk key, on demand | Anything the server list did not already check |

`Check storage` is therefore redundant for normal use. It also creates a second, visible source of truth:
the server already probed availability when building the list, then the client shows a badge that can say
something different after a manual click.

The client additionally re-probes the first chunk of every session when a visitor row is expanded. That is a
third copy of the same check, and it multiplies requests as the list grows.

### 2.4 Player and evaluation limits

`packages/client/src/admin/components/replay/ReplayPlayer.tsx` mounts `rrweb-player` with its built-in
controller. The browser recorder in `packages/browser-sdk/src/modules/replay.ts` currently records rrweb
events only; there is no console, network waterfall or DOM-inspector payload in the stored event stream.

Consequences:

- the player can faithfully reproduce the visual session and interactions;
- evaluation panels such as console, network and DOM inspection need new recorder capture and a separate
  payload/storage decision - they are not just a UI rearrangement;
- a timeline of clicks/navigation can be derived from the existing rrweb event stream, but it is not
  available today.

### 2.5 Retention

Retention is a separate job: decide/delete chunks past the window or cap, plus orphaned rows. It is shown as
a third stacked card on the same page. The scheduled sweep now runs daily at 04:30 and still starts in
dry-run; the manual "Apply retention now" button is a different trigger for the same service.

## 3. Goals and non-goals

### Goals

- Show **only sessions that can be played now**; unavailable/expired/missing recordings are not sent to the
  session list or cached by the client.
- One session list, one player. No visitor table plus nested session list plus separate player card.
- Identify a session by **person + time** (or an anonymous human label), not by a UUID or chunk name.
- Make selecting a session and opening the player the primary action.
- Preserve the ability to evaluate a session: player controls, metadata, timeline, and a diagnostics drawer
  for the technical details.
- Make a selected session shareable and refresh-safe (deep link), with working Back/Forward.
- Separate replay watching from replay retention configuration.
- Keep the index durable: bounded pages, no duplicate per-row probes, explicit loading/error/empty states,
  responsive layouts and keyboard access.

### Non-goals for this decision

- Deleting recordings or changing the retention policy.
- Removing all diagnostics; storage/chunk details remain reachable in a diagnostics surface.
- Building a full error-tracking/APM product.
- Adding console/network/DOM *capture*. That requires recorder and payload work; it is a later phase that
  depends on this UX foundation.
- Changing recording sampling, masking or access permissions.

## 4. How established products shape this

The common split is: one index of sessions, a dedicated player chosen from it, and evaluation tooling owned
by the player. Technical storage details are not part of the index.

| Project | Session index | Player/evaluation | What to borrow |
|---|---|---|---|
| **PostHog** | A filterable list of recorded sessions on the left; the player is on the right with an activity timeline synced to playback. Saved filters/collections and links to an exact timestamp. | Console and network panels sit with the player, not in the session list. | Master-detail layout; one list; player owns the timeline; session links. |
| **Sentry** | Replays page and filters are one surface; Replay Details is a separate destination for a selected replay. | Timeline is synced with replay; errors, traces, network requests and console are connected to it; elements can be inspected. List page vs details page. | List and viewer are separate concepts; evaluation data belongs to the session detail; deep links. |
| **OpenReplay** | Sessions are found by search, segments and saved filters; highlights mark meaningful moments. | Devtools and session evaluation are part of the player; list is for finding a session. | Search/filter before watching; hide storage internals; keep highlights/timeline in the viewer. |

Sources were read on 2026-12-15:

- [PostHog - Session replay in PostHog Web](https://github.com/posthog/posthog.com/blob/a94c6fbc5d594184f3c045016ad5ee90ff8e6058/contents/docs/session-replay/surfaces/web-app.mdx)
- [Sentry - Session Replay](https://docs.sentry.io/product/session-replay/)
- [OpenReplay - Session Replay](https://docs.openreplay.com/en/session-replay/)

Product-specific lesson: **one session list is needed, but it must be only one list**. The current page has
more than one, and the technical details make the wrong layer look like the product.

## 5. Options considered

Effort is relative: S = small, M = medium, L = large.

### Option 0 - Do nothing

Keep the visitor table, nested session list, player card and retention card as they are.

**Pros:** no work, no risk.
**Cons:** keeps the duplicate lists, UUID/chunk-key noise, manual storage checks, dead recordings behind a
toggle and retention mixed into the viewing flow. The owner's reported confusion remains.

**Effort:** none. **Risk:** none. **Verdict:** rejected; it does not address the feedback.

### Option A - Minimal UI cleanup, keep current structure

Keep the visitor table and the player card below it. Remove the storage keys, chunk buttons and raw IDs;
hide unavailable rows by default; rename the session label.

**Pros:** smallest change; can be done largely in the client; no list-API shape change.

**Cons:** still a stacked list + list + player + retention page; still no real session destination; no
shareable session link; a casual user still sees a list after clicking Play. This treats the symptoms,
not the "one list and one player" problem.

**Effort:** S. **Risk:** low. **Verdict:** useful cleanup, not the target shape.

### Option B - Flat playable session list + master-detail player (recommended)

The Session Replay page becomes two areas on desktop:

- **left: one list of playable sessions**, one row per session, with a person label and local time;
- **right: the selected session's player/details**;
- on narrow screens the list and player are separate views (Back returns to the list);
- the selected session is encoded in the URL so refresh, sharing and browser Back work.

The API returns only playable sessions and does not send hidden/expired/missing rows to the client. The
client never has a `Show unavailable` toggle, chunk columns, storage keys or a `Check storage` button in the
main UI.

**Pros:** matches the owner's request directly; one list, one player; scales to a real session viewer;
aligns with PostHog; deep links and mobile are natural; diagnostics can be added without changing the
primary flow.

**Cons:** requires a server list-shape/filter change and a client panel rebuild; contract and tests need
updating; needs a decision about how the selected session appears in the URL.

**Effort:** M. **Risk:** medium, bounded to one panel and one read API. **Verdict:** recommended.

### Option C - List page + dedicated session-detail page

`/admin/settings/replay` is only the session list. Selecting a session navigates to a separate session
detail page with the player; Back returns to the list.

**Pros:** simplest mental model; very robust on mobile; no split-view state to manage; easy deep link.
**Cons:** a list/detail click costs a navigation and loses side-by-side browsing; the admin router may need
a new dynamic route. It is a subset of Option B if Option B uses a separate mobile view.

**Effort:** M. **Risk:** low-medium. **Verdict:** fallback if the admin route/split layout makes master-detail
too expensive; it should still share B's list, labels and API rules.

### Option D - Visitor-first master-detail

Keep the visitor grouping as the primary index: left visitors, right sessions for that visitor, then the
player. This preserves "unique visitors" at the top level.

**Pros:** keeps the existing unique-visitor value; one obvious place per person.
**Cons:** reaching a specific session takes extra clicks; the user's main task ("open a session and watch it")
stays one level deeper; two columns of navigation before playback. Grouping is better as an optional view,
not the default, if the owner wants to keep it.

**Effort:** M. **Risk:** medium. **Verdict:** not the default; offer a future "Visitors" view over the same
flat data if unique-visitor browsing is needed.

### Option E - Full replay workbench

Option B plus a richer player: timeline markers, error/trace correlation, console/network/DOM panels, saved
filters, and perhaps highlights/sharing. Some panels require extending what the browser records.

**Pros:** the strongest evaluation experience.
**Cons:** large; capture changes affect payload size, privacy and backend storage; should not block the
immediate UX cleanup. Console/network/DOM are not available from the current rrweb-only recorder.

**Effort:** L. **Risk:** high if attempted as one round. **Verdict:** follow-on phases after B, with a separate
decision for new capture.

### Comparison

| | A cleanup only | B flat list + player | C two pages | D visitor-first | E full workbench |
|---|---|---|---|---|---|
| One list, no nested list | Partial | Yes | Yes | Partial | Yes |
| Only playable sessions | Can hide in UI | Server-side | Server-side | Server-side | Server-side |
| Human session labels | Yes | Yes | Yes | Yes | Yes |
| Deep-linkable player | No | Yes | Yes | Yes | Yes |
| Shareable mobile flow | Weak | Yes | Yes | Weak | Yes |
| Evaluate everything | No | Meta/player + diagnostics | Same | Same | Needs new capture |
| Effort | S | M | M | M | L |

## 6. Recommended option

**Option B**, implemented in phases. Keep the familiar admin route `/admin/settings/replay`, but make the
page one playable-session index plus one player. Move retention and storage diagnostics out of the primary
list. On narrow screens the same selected-session URL shows the player full-width with a Back action.

### 6.1 What "available" means

Use one server-computed status. The session list returns only sessions that are **playable now**.

| State | Meaning | In session list? | Where shown |
|---|---|---|---|
| **Playable** | Has chunk rows with keys and at least one stored chunk readable for playback | Yes | Normal row; no technical badge needed |
| **Expired** | Past the tenant retention window (purge pending or complete) | No (recommended - see decisions) | Retention usage count |
| **Missing** | No readable chunk / blobs are gone | No | Diagnostics/retention count |
| **Storage unavailable** | The object store cannot be probed/read right now | List is not presented as "empty"; show a storage-unavailable state | Page-level notice + retry |

Notes:

- A session that is playable but has some later chunks missing may still be playable; the player can say
  "recording is partial" without hiding the whole session.
- The existing `available` field and first-chunk `HEAD` are a useful starting point, but the list must not
  return hidden sessions and the UI must not probe them again.
- Do not treat a **storage outage** as "all recordings are gone". "Nothing to show" and "we cannot check
  right now" are different states.
- A hidden session is not deleted. Retention remains the only deletion path; the retention page can report
  the aggregate count of expired/unavailable recordings.

### 6.2 One list, one row per session

Default row:

```text
Maria Silva <maria@example.com>      15 Dec 2026, 13:22   4m 12s
Anonymous visitor #4F2A               15 Dec 2026, 13:22   2m 05s
```

- **No visitor table plus nested session list.** One row per session. Multiple sessions of the same person
  are separate rows with the same human label.
- A future **Group by visitor** toggle (if wanted) rearranges this one list; it does not introduce a second
  nested list or require two APIs.
- Remove from the list: the `Chunks` column, storage keys, `Check storage`, `Load chunk`, and raw UUID chips.
- Filters: search by name/email/session reference, date range, and (if needed) "partial only" in
  diagnostics. Remove `Only sessions with stored chunks` and `Show unavailable recordings` from the main UI:
  the list already means "playable".
- Selecting a row is the primary action. The Play button can remain as an obvious affordance, but clicking
  the row should do the same thing.
- Keep a compact summary such as `N sessions · M visitors` if visitor counts remain useful; the count is
  computed from the playable rows.

### 6.3 Human session labels

No UUID or chunk name as the session title.

- Identified: `Display name <email>` (fallbacks: email, name, user id only as a last resort).
- Anonymous: `Anonymous visitor` plus a short stable suffix such as `#4F2A` derived from the session id,
  or the local time if it is unambiguous.
- Date/time in the operator's local timezone; duration derived from first/last event when available.
- The full session id is available in details with a copy action; it is not the headline.
- If identity was resolved mid-session, keep a subtle "Identified mid-session" note in details, not a second
  list.

### 6.4 Player and evaluation

- Session header: human label, local start/last-activity, duration, available event/page metadata.
- Player: existing rrweb visual replay and controls; add fullscreen, speed and skip-inactivity where the
  player supports it.
- Timeline derived from rrweb events (clicks/navigation) belongs beside the player. Error/rage markers can
  be added later when correlated by session.
- Console/network/DOM inspection is explicitly a later phase; the current recorder does not capture those
  streams. Do not promise them in the first UI cleanup.
- Move chunk-level detail into a **Diagnostics** drawer: full session id, chunk count and per-chunk
  presence, storage keys, raw event count, and an explicit refresh action. Normal operators should not need
  to open it.

### 6.5 URL and navigation

Recommended first implementation: `?session=<sessionId>` on `/admin/settings/replay`.

- Selecting a session updates the URL without a full page reload; refresh and shared links select the same
  replay.
- Browser Back/Forward change the selection; a missing/deleted id shows "This recording is no longer
  available" and returns to the list.
- Include search/date filters in the URL too, so returning to the list keeps the operator's context.
- A dedicated `/admin/settings/replay/:sessionId` path is fine if the admin router already supports dynamic
  paths; the query parameter is the lower-risk first step and gives the same behavior.
- On narrow screens, selecting a session shows the player view full-width with a Back button; the list is
  not squeezed beside it.

### 6.6 Retention and diagnostics are separate surfaces

- Replay retention moves to a **Retention** tab (or separate settings page) instead of sitting under the
  session list. Keep its existing permission rules and explicit Apply action.
- Storage/chunk diagnostics live in a drawer/detail for the selected session (or an operator diagnostics
  view), not in every row.
- The retention summary can show counts of expired/unavailable recordings that are hidden from the session
  list. That preserves operational awareness without showing dead sessions.

### 6.7 API and durability

Target list behavior:

- `GET /api/analytics/replay/sessions` returns a **flat list of playable sessions** (not visitor groups)
  plus pagination metadata and optional summary counts. The visitor identity fields travel with each
  session.
- The server filters `missing` and expired sessions **before** the response. The client has no
  `includeUnavailable` UI for this list.
- Remove `hasChunks` from the public filter contract once the list is playable-only. It was metadata
  presence, not the availability the user cares about.
- Bound the work: apply the page limit before probing blobs, then filter; if filtering leaves fewer rows
  than the page, continue with the next cursor. This avoids probing 500 sessions per list request.
- Do not issue duplicate `HEAD` calls from the client. Remove the auto-probe effect and the Check storage
  button. A single "Refresh status" in diagnostics is enough for a manual recheck.
- Long term, availability should be batched/cached or derived from ingestion/retention state rather than a
  live `HEAD` per session per list load. Start with bounded pages and measure before adding a cache.
- A storage-read failure is a page-level error state, not an empty list. Do not silently return a stale
  client list as if it were fresh.
- Playback already needs the ordered storage keys. In phase 1, keep the existing chunk-read path so
  playback isn't blocked on a bigger refactor, but do not render keys in the main UI. A later phase can move
  playback to a session-scoped server endpoint that streams/merges chunks so the client never needs storage
  keys at all.

### 6.8 States to design

- loading the list (skeleton/rows);
- no playable sessions in this filter/date range;
- storage unavailable / probe unavailable (page-level retry);
- selected session no longer available (removed by retention or deleted);
- partial recording (some chunks missing);
- playback load/error states (existing player states preserved);
- mobile list -> player -> back.

## 7. Phased plan

### Phase 1 - implemented (the approval target)

1. Server: playable-only, flat session list; filter missing/expired before response; update contract and
   tests; remove client-side availability probes/toggle from the main path.
2. Client: one flat session list + player, human labels, one selected-session URL parameter, remove chunk
   column/storage keys/Check storage/Load chunk from the list; move retention into a tab/section.
3. Diagnostics drawer for session id, chunk details, raw count and refresh.
4. Remove `Show unavailable recordings` and `Only sessions with stored chunks` from the normal UI.
5. Empty/loading/error states and narrow-screen layout.

### Phase 2 - evaluation depth

- timeline derived from rrweb events; player polish (fullscreen, speed, skip inactivity);
- optional group-by-visitor over the flat list;
- pagination and a cached/batched availability strategy;
- possibly a session-scoped playback endpoint (no storage keys in the client).

### Phase 3 - richer capture (separate owner decision)

- console, network and DOM-inspector panels, error/trace correlation, highlights; requires recorder and
  payload/storage changes and privacy review. This is not part of the phase-1 approval.

## 8. Acceptance criteria for Phase 1

- The Session Replay main view contains **one** list of sessions and **one** player.
- The list API returns only playable sessions; no expired, missing or unreadable rows reach the client.
- A removed/unavailable selected session is handled cleanly; it is never shown as a cached playable row.
- The main UI has no raw UUID title, storage keys, chunk names, `Check storage`, `Load chunk`, `Chunks`
  column, `Show unavailable recordings` or `Only sessions with stored chunks`.
- Identified sessions display a person label; anonymous sessions display a human label plus time; full ids
  are available only in details.
- Selecting a session produces a URL that reloads the same player; Back/Forward works.
- Retention has its own surface and retains its permission behavior.
- Storage outage is distinguishable from "no sessions".
- Existing playback works, including partial/missing-chunk states and retry.
- Narrow-screen layout works with list and player as separate steps.
- Contract, server list/availability tests, client rendering tests and a live browser walk cover the above.

## 9. Decisions approved by the owner

Approved on 2026-12-15 with the recommendation as written:

1. **Recommended shape:** Option B (flat playable session list + master-detail player, with a separate
   player view on mobile). Alternatives: C (two separate pages) or D (visitor-first).
2. **Only playable:** confirm that unavailable, missing and expired recordings are omitted from the session
   list; retention/diagnostics keeps aggregate counts.
3. **Expired but still stored:** recommended hide from the session list even if the blob is still present
   until the next sweep. Alternative: show with an "Expired" warning.
4. **Session grouping:** recommended default one row per session; optional Group by visitor later. Does the
   owner want to keep a separate Visitors view?
5. **Deep link:** recommended `?session=<id>` first; dedicated `/replay/:id` only if the router wants it.
6. **Evaluation scope for phase 1:** session metadata + rrweb player + diagnostics first; console/network/
   DOM capture is phase 3 with its own decision. Confirm that is acceptable.
7. **Retention placement:** recommended a tab on the Replay page for now; separate settings page later if
   the page grows.

## 10. References in the current code

- `packages/client/src/admin/components/replay/SessionReplayAdmin.tsx` - visitor table, nested session
  list, automatic blob probes, player card, retention card.
- `packages/client/src/admin/components/replay/ReplayPlayer.tsx` - current rrweb-player mount and playback
  states.
- `packages/client/src/data/session-replay.ts` - list filters, chunk read/playback and on-demand `HEAD`
  probe.
- `packages/server/src/domains/analytics/replay-sessions.ts` - grouping, `hasChunks` checkpoint and
  availability probe.
- `packages/server/src/domains/analytics/http/routes/replay.ts` - replay list/chunk/retention routes.
- `packages/contracts/src/analytics-replay.ts` - visitor/session wire shapes and the visitor-grouping
  rationale.
- `packages/browser-sdk/src/modules/replay.ts` - current rrweb-only recording pipeline and chunking.
