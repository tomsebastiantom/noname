# L1/FND — shared pagination foundation

**State:** implemented; focused tests and client package typecheck green; uncommitted in shared main worktree (coordinator integrates)
**Branch / SHA:** `C:\Workspace\noname` (shared main worktree) @ `d756af54133da67344be712258b9b1ad2ca14d4e` + uncommitted lane changes
**Wave:** 1 — L1/FND
**Owns:** `packages/contracts/src/pagination.ts` (+ test, + one export line in `src/index.ts`), `packages/server/src/kernel/http/pagination.ts` (+ test), `packages/client/src/lib/pagination.ts` (+ test), this progress file
**Updated:** 2026-12-16T12:20:40-05:00

## Done

- **Contracts** — `packages/contracts/src/pagination.ts`: `DEFAULT_PAGE_LIMIT=50`, `MAX_PAGE_LIMIT=200`, `MAX_PAGE_CURSOR_LENGTH=2048`, `CursorPage<T>`, `PageQueryConfig`, `pageQueryFields()`, `pageQuerySchema()`, `cursorPageSchema()`. `limit` accepts a positive integer string/number, defaults per endpoint, rejects `0`/negative/fractional/empty/exponent text with a Zod issue, and transforms a valid over-cap value to the effective endpoint cap. `cursor` is optional, non-empty, bounded. Page schema is strict `{items,nextCursor}`; domain extras require `.extend()`. Exported from `@noname/contracts` via one added `export * from "./pagination"` line in `packages/contracts/src/index.ts` (the index also carries another lane's pre-existing structural edits; I added only that line).
- **Server kernel** — `packages/server/src/kernel/http/pagination.ts`:
  - `InvalidPageLimitError` (`code=INVALID_PAGE_LIMIT`, HTTP 400, ValidationError-style message/details `{field:"limit",message}`) and `InvalidCursorError` (`code=INVALID_CURSOR`, HTTP 400, details `{field:"cursor",reason,message}`; reasons `malformed|unknown_version|tampered|wrong_kind|wrong_query`).
  - `createCursorCodec({keys,activeKeyVersion?})` -> `CursorCodec.encode({kind,position,fingerprint})` / `.decode(token,{kind,fingerprint})`: AES-256-GCM, token `pc1.<keyVersion>.<base64url(iv|tag|ciphertext)>`, 12-byte random IV, 16-byte tag, AAD binds format+key version. Payload (`v,k,p,f`) contains payload version, collection kind, typed primitive position tuple, query fingerprint. Unknown/tampered/malformed/wrong-kind/wrong-query all fail as `InvalidCursorError`; never falls back to page 1.
  - `pageCursorFingerprint(normalizedQuery)`: canonical JSON (sorted object keys, arrays order-sensitive, `undefined` object fields omitted) -> SHA-256 hex. Caller passes normalized filters/search/sort only; never `limit`/`cursor`.
  - `pageFromRows(rows,limit,positionOf,{codec,kind,fingerprint})`: requires at most `limit+1` rows, returns at most `limit`, and encodes `nextCursor` only when the extra row exists and only from the last returned row. Final/short/empty pages return `nextCursor:null` without calling `positionOf`.
  - `parsePageQuery(c,{defaultLimit?,maxLimit?})` -> `{limit,maxLimit,capped,cursor}` (effective/capped limit known; contract schema parse; named 400 errors). `parsePageRequest(c,{codec,kind,fingerprint,...limits})` -> `{limit,maxLimit,capped,position}`; raw ciphertext never reaches the domain port.
  - Key config: injectable `keys` (`Uint8Array(32)` or text secret) and `activeKeyVersion`. Runtime env helper `cursorCodecFromEnv(env=process.env)` reads `PAGINATION_CURSOR_KEYS` (JSON object mapping key version -> secret) and `PAGINATION_CURSOR_ACTIVE_KEY` (required when >1 key). No key is hardcoded; missing config throws. Rotation: old keys remain decrypt-only, active version encrypts new tokens. `PAGINATION_CURSOR_KEYS`/`ACTIVE_KEY` must be provisioned by coordinator outside this lane's scope.
  - `parseLimitOffset` / `LimitOffset` / `ParseLimitOffsetOptions` retained unchanged for existing callers per brief; new code does not call it. Delete with legacy callers in the sweep.
- **Client helper** — `packages/client/src/lib/pagination.ts`:
  - `buildPageUrl(baseUrl,{limit?,cursor?},filters?)`: preserves base query, removes stale `limit`/`cursor`, appends filters (skips `null`/`undefined`; keeps `false`/`0`/empty string; ignores reserved `limit`/`cursor` filter keys), omits cursor on first page, validates positive integer limit and non-empty bounded cursor. No fetch.
  - `parseCursorPage(itemSchema, unwrappedData)`: parses through shared strict `cursorPageSchema`.
  - `CursorPager<T,Q>`: framework-neutral store (`getState`, `subscribe`, `setQuery`, `loadFirst`, `reload`, `next`, `previous`, `dispose`). State has `query, items, nextCursor, currentCursor, previousCursors, pageIndex, loading, refreshing, error`. Next uses `nextCursor`; Previous replays saved cursor history (includes `null` for page one); query change clears items/nextCursor/history and starts first-page request; `AbortController` + monotonically increasing generation prevent stale/aborted responses from painting; failed navigation/reload preserves current items/history and records `error`; methods return whether a response was applied. `setQuery` with an equal query (canonical key-order-independent value) and already started is a no-op. `limit` comes from pager options and is passed to `fetchPage({query,cursor,limit?,signal})`. No React/fetch/node imports.

## Root cause / design record

The old `parseLimitOffset` is a loose string parser: invalid values silently become the default and it cannot express cursor validation, query binding, or the page envelope. Domains consequently hand-built incompatible `offset`/`total`/`before`/base64-id shapes (RFC §1). This lane adds the single protocol/crypto/builder/state foundation; existing routes and clients are deliberately not touched in this lane.

## Decisions

| Date | Decision | Options considered (incl. OSS precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-16 | Cursor confidentiality/integrity | plain base64 JSON (current replay/runtime, rejected: readable, unbindable); HMAC-signed JSON (readable position); AES-256-GCM (AIP-158 opaque token principle, libsodium/secretbox-style maturity) | AES-256-GCM with random IV and AAD key-version binding, token `pc1.<keyVersion>.<iv|tag|ciphertext>` | Self-contained position, authenticated tamper detection, payload opacity, Node-native and synchronous; no auth semantics | No persisted data; rotate/change before release |
| 2026-12-16 | Query binding | bind raw filters in token; bind no query (current runtime id-only cursor); SHA-256 of canonical normalized filters/search/sort excluding limit | Canonical-JSON SHA-256 fingerprint carried encrypted in payload; verify kind+fingerprint after decrypt | Limit may change without losing position; wrong collection/query rejects instead of silently wrong page; fixed fingerprint avoids leaking query size/content | Bump format version via new prefix if payload ever changes |
| 2026-12-16 | Limit invalid vs over-cap | silent default (legacy); reject all over-cap; cap valid over-max at endpoint cap | Contract schema rejects non-positive/non-integer/empty as `INVALID_PAGE_LIMIT`; valid over-cap transforms to `min(requested,maxLimit)`; parser returns `limit/maxLimit/capped` | Matches AIP-158/Contentful capping while making client errors explicit; effective limit is known server-side | Contract change with new tests |
| 2026-12-16 | Key management | hardcoded key (forbidden); random per-process key (breaks restart/multi-instance); single env secret (poor rotation); injected key map + explicit active version with env loader | `createCursorCodec({keys,activeKeyVersion})`, `cursorCodecFromEnv` reading `PAGINATION_CURSOR_KEYS` JSON map + `PAGINATION_CURSOR_ACTIVE_KEY` | Test injection, multi-instance stable config, old keys decrypt during rotation; missing/malformed config fails loud | Rotate keys / remove key map entries |
| 2026-12-16 | Client pager shape | React hook (couples helper to UI/action state); pure reducer (caller repeats abort/generation); framework-neutral class store | `CursorPager` class with subscribe/getState, cursor history, `AbortController` + generation, methods return applied boolean | Usable from existing action code or `useSyncExternalStore`; stale/reset/history testable without React/fetch; no UI edits | Replace adapter; internal helper only |
| 2026-12-16 | Page metadata | include total/hasMore/limit; strict standard page | Strict `{items,nextCursor}`; extras only by `.extend()`; builder derives next only from extra row | RFC forbids guessed metadata; strict schema catches stale fields; domain extras stay top-level siblings | Add fields only through explicit contract extension |

OSS precedent: Google AIP-158 (opaque page token, limit cap, filters bound to token), Contentful CDA (opaque cursor excludes limit changes), PostgreSQL keyset order/tie-breaker guidance (§2/§4), common OAuth/JWE-style authenticated encryption with key versions.

## Gates

| Gate | Command | Exit | Counts |
|---|---|---|---|
| Contracts/server/client focused tests (first run) | `pnpm exec vitest run packages/contracts/src/pagination.test.ts packages/server/src/kernel/http/pagination.test.ts packages/client/src/lib/pagination.test.ts --config vitest.config.ts` | 1 | 3 files, 1 failed / 39 passed of 40. Failure: `CursorPager.reload()` treated reload as reset and cleared items/nextCursor. Fixed `run`: only `reset` clears state; `reload` preserves items/history with `refreshing:true`. |
| Contracts/server/client focused tests (rerun) | same command as above | 0 | 3 files passed; 40 tests passed (7 contracts, 21 server, 12 client); duration 2.56s, tests 198ms |
| Biome check on owned files | `pnpm exec biome check packages/contracts/src/pagination.ts packages/contracts/src/pagination.test.ts packages/contracts/src/index.ts packages/server/src/kernel/http/pagination.ts packages/server/src/kernel/http/pagination.test.ts packages/client/src/lib/pagination.ts packages/client/src/lib/pagination.test.ts` | 0 | 7 files checked, no fixes applied (after `biome check --write` on the same set fixed import order/formatting). |
| Client package typecheck after integration test-typing fix | `pnpm --filter @noname/client typecheck` | 0 | `tsc --noEmit` clean |
| Focused pagination tests after integration test-typing fix | `pnpm exec vitest run packages/contracts/src/pagination.test.ts packages/server/src/kernel/http/pagination.test.ts packages/client/src/lib/pagination.test.ts --config vitest.config.ts` | 0 | 3 files passed; 40/40 tests passed (7 contracts, 21 server, 12 client); duration 2.35s |
| Biome check on fixed client test | `pnpm exec biome check packages/client/src/lib/pagination.test.ts` | 0 | 1 file checked, no fixes applied |

Heavy budget: two focused vitest commands during the original lane pass, then (at lead request after the route-model integration finding) one client package typecheck and one focused vitest rerun. No full suite/build/server/browser/DB run. After the original green test run, only Biome formatting/import organization and extraction of the already-tested control-character regex into a named constant (with lint suppression) changed. Final integrated build and full tests are the coordinator's gates.

Integration fix: `packages/client/src/lib/pagination.test.ts` line 241 failed client typecheck because the equality/no-op test's `vi.fn(async () => ...)` had a zero-argument signature, so `fetcher.mock.calls[1]?.[0]` had no argument type. Gave the mock its real `_request: CursorPageRequest<{ status: string; sort: string }>` parameter; assertions were unchanged and still verify the second call's `{query:{sort:"relevance",status:"failed"},cursor:null}`. Client typecheck is now clean and the focused 40/40 tests still pass.

## Evidence

- Test assertions cover: contract default/endpoint cap/hard max/invalid limits/cursor bounds/strict page shape/domain `.extend`; codec round-trip, opacity (`run-2`/fingerprint absent from token/ciphertext), tamper, malformed, truncation, unknown format/key version, wrong kind, wrong query, key rotation, env key loading, invalid key config, canonical fingerprint key-order/undefined/values; `pageFromRows` limit+1, boundary row only, final/short/empty, over-fetch/invalid-limit throws; HTTP via Hono + `handleDomainError` 400 `INVALID_PAGE_LIMIT` / `INVALID_CURSOR` envelopes and limit-change-preserves-position; client URL builder/filter preservation/cursor omission/invalid input; strict parser; pager Next/Previous stack/final page/filter reset + stale response after abort/equality no-op/reload failure states.
- No live URL/browser evidence attempted (lane restriction).
- Working tree note: other lanes' edits (documents/workflows/routes etc.) are present from shared worktree; my changed paths are the seven listed above plus this file. No commit/push.

## Blockers

None for the foundation. Coordinator follow-up outside this lane: provision `PAGINATION_CURSOR_KEYS` / `PAGINATION_CURSOR_ACTIVE_KEY` in runtime config, wire a codec at composition, then migrate workflow runs/content and sweep callers using the exported names.

## Remaining / notes for downstream lanes

- Request schema usage: extend `pageQueryFields({defaultLimit,maxLimit})` into the endpoint contract query schema **or** use `parsePageQuery`/`parsePageRequest` on Hono. Domain filters are parsed separately by the endpoint schema and normalized before calling `pageCursorFingerprint({filters,search,sort})`. Do not include `limit`/`cursor` in the fingerprint.
- Server port shape: parser gives decoded typed position (`readonly (string|number|boolean|null)[]`) or `null`; store applies its own keyset predicate and order, fetches `limit+1`, then calls `pageFromRows(rows, limit, row => [sortValue, id], {codec,kind,fingerprint})`. Cursor is never authorization; auth/org/permission filters remain server-side.
- Client usage: API adapter builds URL with `buildPageUrl(path,{limit,cursor},filters)`, parses with `parseCursorPage(itemSchema,data)` or `apiFetchDataParsed(url,cursorPageSchema(itemSchema))`, and passes `CursorPager` a `fetchPage` closure over that adapter. Pager `limit` changes should be handled by recreating/resetting pager from page one (server would accept position across limit, but RFC UI rule restarts).
- `parseLimitOffset` legacy export remains temporarily as instructed; existing callers still use it. Sweep must delete those call sites/helper later. No new code depends on it.

## Resume here

> Start from baseline `d756af54133da67344be712258b9b1ad2ca14d4e` with these uncommitted lane files applied (shared worktree also has other lanes' changes; stage only owned paths). Read RFC-API-PAGINATION §§3–5. Next: coordinator reviews/formats and adds runtime key env config; run the focused gate again after any edits with `pnpm exec vitest run packages/contracts/src/pagination.test.ts packages/server/src/kernel/http/pagination.test.ts packages/client/src/lib/pagination.test.ts --config vitest.config.ts` (last run exit 0, 40/40; client typecheck exit 0 after integration test-typing fix); then wire downstream lanes to `pageQueryFields` / `parsePageRequest` / `createCursorCodec` / `pageFromRows` and `buildPageUrl` / `parseCursorPage` / `CursorPager`.
