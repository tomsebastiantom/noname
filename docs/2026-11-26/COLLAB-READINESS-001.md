# COLLAB-READINESS-001 — the "failing" collab test was noise; the noise hid a real race

**Status:** **Fixed (2026-11-26).** `pnpm test` green, `pnpm check` 0 diagnostics.
**Date:** 2026-11-26
**Reported as:** "the collab / editor websocket test failed in the full run."
**Kind:** diagnosis + one real bug fix in cross-replica fan-out readiness, plus test hygiene.

---

## 1. What was actually reported

A full-suite log contained this, right after the collab tests:

```
stderr | packages/server/src/domains/collab/collab-redis-relay.test.ts > collab-redis-relay > is inactive (no
[redis-fanout:collab-relay] Redis unavailable — degraded: collab rooms won't sync across replicas Error: connection
    at C:/Workspace/noname/packages/server/src/domains/collab/collab-redis-relay.test.ts:129:5
```

That reads exactly like a failure: an `Error:` line, a stack trace, the test file's own path. It is **not** a
failure. Line 129 is `initCollabRedisRelay()` inside the test whose subject *is* the degraded path —
"is inactive (no publisher) when Redis construction throws". The relay logs the caught construction error on
purpose; that is the contract being asserted.

Evidence that nothing was failing:

| Check | Result |
|---|---|
| `npx vitest run packages/server/src/domains/collab` × 10 consecutive runs | **10/10 pass** |
| full suite (twice, before and after the formatting pass) | **300 files / 1640 tests passed, 13 skipped, 0 failed** (exit 0) |
| the 13 skipped tests | all `describe.skipIf(!databaseUrl)` integration tests (comms), not collab |

## 2. Root cause of the false alarm

A green run printed **8 `stderr` blocks**, all from tests that deliberately exercise degraded paths
(collab relay ×4, redis fan-out ×2, workers `resolve-slug` ×2). Three of those blocks contain
`Error:` + stack traces. Terminal output therefore looked the same whether the suite was red or green,
and the only way to tell was the final summary line.

That is the actual defect in the *observability of the test run*: expected error logging from passing
tests drowns the one thing you need to see — an unexpected error.

**Fix:** those tests now spy on the log channel they provoke and assert it, so the expected line is
verified and suppressed instead of printed:

- `collab-redis-relay.test.ts` — spies `console.warn`/`console.error`; the degraded test asserts the
  `[redis-fanout:collab-relay]` error is reported (degrading must be visible, not silent).
- `redis-fanout.test.ts` — the "no connection exists" test now silences its expected error.
- `resolve-slug.test.ts` — spies `console.warn` (the channel the worker actually uses) and asserts the
  `[resolve-slug] … not caching, will retry` line.

A green run now prints **0 stderr blocks**.

## 3. The real bug the noise was hiding

Chasing that stack trace led into `packages/server/src/platform/redis-fanout.ts`, where readiness was:

```ts
const next = connections.size > 0 && ready.size === connections.size;
```

`ready` is the ioredis **socket** event. But `subscriber.subscribe(channel)` is a command that is only
acknowledged *after* the socket is up. Between the two, this replica:

- reports `/health` `redis.collab-relay: true` (and the degraded heartbeat says nothing), and
- receives **no** inbound relay messages, because no subscription exists yet — so a peer's Yjs
  (`richtext-doc`) or Automerge (`layout-snapshot`) update published in that window is dropped.

Fan-out is at-most-once by design, so a dropped update is not retried: the first collaborative edit
after a replica starts (or after a Redis reconnect) could fail to propagate, until the next update.
That matches the shape of "collab / editor websocket didn't sync" reports.

**Proof, not assertion.** A new test models real ioredis ordering — `ready` fires, `subscribe()`
resolves later:

```ts
connections[0].emit("ready");
connections[1].emit("ready");
expect(fanout.isActive()).toBe(false);   // ❌ failed before the fix (received true)
```

The previous tests could never catch it: `FakeConnection.subscribe` resolved immediately, so the fake's
ordering was the opposite of ioredis's.

**Fix:** readiness now requires the subscription acknowledgement:

- `subscribed` is set when `subscriber.subscribe(channel)` resolves, cleared if it rejects;
- `recompute()` requires `ready.size === connections.size && subscribed`;
- on reconnect this stays true: ioredis re-issues subscriptions itself, so a second ack is not needed
  (documented in the code, pinned by the "recovers when ready again" test).

Consequence, deliberately accepted: `isActive()` also gates `publishCollabRelay`, so during the
acknowledgement window this replica neither receives nor sends relay messages. That is the honest
trade — a few milliseconds of silence at boot instead of a subsystem that claims to work and isn't.

## 4. Verification

| Check | Result |
|---|---|
| new race test against the old code | fails (`isActive()` returned true before the ack) |
| new race test after the fix | passes |
| `redis-fanout` + `collab` + `resolve-slug` tests | **45 passed**, 0 stderr blocks |
| `pnpm check` | 0 diagnostics |
| `tsc --noEmit` (server, workers) | clean |
| full suite | green (see commit message / suite log) |

## 5. Browser verification (real stack: client :5173 → worker :8787 → API :3100)

Run with Playwright against the running stack, after the fix.

| Check | Result |
|---|---|
| storefront `/` | renders; `/api/edge/schema/yogastore?url=/` **200**, 17 root nodes |
| `/login` | renders **server-injected** tenant branding — "Noname Platform demo", "Welcome back", "Sign in to continue" — with no post-render branding fetch |
| `/?edit=true` anonymously | redirects to `/login?redirect=%2F%3Fedit%3Dtrue` (gate works, no blank page) |
| `/?edit=true` as demo admin | editor lane renders: "Edit page", "Exit edit", "Save draft", "Publish", "Layout template: home"; `edge.schema` **200** ×4 |
| `/health` | `redis.subsystems["collab-relay"]: true`, `degraded: false` |
| Redis `PUBSUB NUMSUB noname:collab-relay` (app Redis :30379) | **1** — the readiness invariant holds live: `active` implies a real subscriber |
| WS transport | `ws://…/api/collab/layout/ws` upgrades through both hops; a bogus ticket closes **4401 "invalid collab ticket"** — transport and auth are healthy |

Two environment facts worth recording:

- **Login POST 502s while the API restarts.** The worker deliberately does not retry non-idempotent
  requests (`proxy.test.ts` — "a write must not be replayed"), so when the API is mid-restart a login POST
  returns 502 "Upstream unavailable". Retrying the form succeeds. That is correct behaviour, not a bug; it
  is why the verification script retries the sign-in.

## 6. The `4500 join failed` — root cause, and why the chunk store is now Postgres

The editor's layout-collab socket closed with `4500 join failed`, the UI said "DocHandle is not ready", and
`collab_automerge_chunks` had 0 rows. Reproducing against an API whose log we owned gave one line:

```
[collab] join failed Error: connect ECONNREFUSED 127.0.0.1:19000
```

**Root cause — a stale object-storage endpoint in the root `.env`.** `load-env.ts` loads the repository root
first and dotenv never overrides, so `R2_ENDPOINT=http://127.0.0.1:19000` (the old compose-era s3rver port)
shadowed the correct value in `packages/server/.env` (`http://127.0.0.1:30900`, the s3 **NodePort** in the
Rancher Desktop cluster). Every collab chunk read/write therefore dialled a port nothing listens on; the
Automerge repo could not load or import, `joinPeer` rejected, and the route closed the socket with
`4500 join failed`.

The `0 rows` was not a second bug: at that point chunks were configured to go to R2 as objects
(`collab-automerge/<org>/<doc>/…`), so the Postgres table was empty by design.

### Decision: chunks live in Postgres, not object storage

`automerge-repo`'s `StorageAdapter` is *"a key/value store which supports range queries"* — the docs ship
IndexedDB and NodeFS, and the ecosystem's adapters are Postgres, MySQL, sqlite, LMDB and unstorage; there is
no S3 adapter. Object storage gives prefix `LIST` plus one `GET` per chunk and has no range index, which is
the wrong shape for `loadRange`, and misconfiguration is silent until the first join.

So the R2 chunk store is **deleted**, not kept as a fallback:

- `createCollabAutomergeChunkStore(db)` now returns the Postgres store, one implementation.
- `r2-automerge-chunk-store.ts` is gone; chunks are rows in `collab_automerge_chunks` (indexed by
  `(org_id, layout_document_id, storage_key)`), so `loadRange` is an index range scan.
- R2 stays for what it is good at — assets, replay, report exports. The stale `R2_ENDPOINT` in the root
  `.env` was still removed and both env files corrected (local infra is Rancher Desktop; s3 is NodePort
  30900, in-cluster `http://s3:9000`), because it would have broken uploads the same way.

**Verification:**

| Check | Result |
|---|---|
| collab + asset suites | 31 passed |
| `tsc --noEmit` (server) | clean |
| `biome check` | 0 diagnostics |
| browser e2e: login → `?edit=true` | editor lane joins; socket stays open; "Editing alone"; "DocHandle is not ready" clears |
| `collab_automerge_chunks` | rows written for the layout doc (the store of record is now the table) |



