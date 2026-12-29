# lead-flags-scale-ab — flags at 1,000 (Slice A + Slice B)

**State:** building — P2 follow-up round: item 1 merged at `65738b15`; item 2 merged at `735478db`; item 3 merged at `4b6cb4fc`; item 4 merged at `f153024f` with per-merge gates green; item 5 (narrow consumer-owned agent flag read port) next; owner deferred live verification to one combined walk after all five items
**Branch / SHA:** main `f153024f` (lane `lane/L149-flags-p2`); item 1 `65738b15`, item 2 `735478db`, item 3 `4b6cb4fc`, item 4 `f153024f`; prior Slice A/B `b03c85a1` / `6f49d19a`, review fixes `e15ef73a`
**Wave:** owner-directed follow-up to admin UX rollout
**Owns:** flag list/count/evaluation/agent-read paths and their shared primitives
**Updated:** 2026-12-29T17:48:00-05:00

## Done

- Slice A server: shared flag filter normalizer/predicate builder (list, listPage, count), trimmed/escaped q, strict schemaId UUID-or-empty, q in cursor fingerprint, `GET /api/flags/count` with shared auth/filters, 1,050-row walk and cross-tenant tests.
- Slice A client: typed filter pager query with list+count in one generation, URL-owned q/status/type, debounced/immediate search, status/type/Clear toolbar, shared AdminListState empty/no-match states, First/Previous/Next pager hidden on one page, labels/catalog/seed/fr-CA parity.
- Slice A merged onto `main` at `b03c85a1` by cherry-pick; Slice B WIP was kept off `main`.
- Shared worktree was returned to `main` at `dd85346e`, admin registry re-seeded, and the stack restarted healthy at generation 19 / `dd85346e` per owner instruction. Wrangler's default registry path returned EPERM; the supervisor was started with `WRANGLER_REGISTRY_PATH=C:\Workspace\noname\.dsh\run\wrangler-registry`.
- Per-merge gate on `b03c85a1`: `bun run typecheck` exit 0; `bun run lint` exit 0; 88 focused flags tests pass across 11 files (798 expect). `bun run check:contracts` initially failed because client-local `FlagListRequest` counted as a wire-named declaration; renamed it to `FlagListFetch` (no wire contract change) and the gate now exits 0.
- Slice B implementation: contract caps on both flagKeys/keys aliases; generic `TenantTtlCache` (single-flight, TTL, generation-fenced invalidation); storage `listActive`/`listActiveByKeys`; targeted one-query evaluation, batch-once load/evaluation, write+event cache invalidation, and a 30s safety TTL; agent `readFeatureFlags` now searches and returns `{count,total,truncated,flags}` instead of a silent capped read. Removed the unused bounded `FlagStorage.list` path.
- Self-review: Slice B spec walk found and fixed the service return typing regression, stray patch markers in a replayed test, agent fixture page shape, agent q trimming, an unused cache `clear()`, and duplicated adapter active/order helpers.
- Slice B merged to `main` at `6f49d19a` (fast-forward from `4633365f`). Final `bun run verify` on that commit: contracts, lint, format and typecheck clean; 9,577 tests passed, 159 skipped, 0 failed, 43,858 expect across 1,273 files (228.34s).
- Per-merge checks on merged main: typecheck 0, contracts 0, lint 0, 139 focused flags tests 0 failed / 962 expect across 19 files.
- Live walk on current merged main/stack `8b0c6455` generation 24 passed 19/19 checks; evidence in `docs/2026-12-29/WALK-FLAGS-SLICE-AB.md`. The DSH sidebar path was unavailable (desktop app approval timed out), so the walk used the documented Playwright fallback.
- Self-review note: the other uncommitted `rfc-slice-d` analysis/RFC belongs to a separate lane in this worktree and is not staged here.
- **Independent review (not self-review):** three fresh READ-ONLY subagents — `standards-reviewer`, `spec-reviewer`, `ddd-reviewer` — were run in parallel on pinned commits `b03c85a1` (Slice A) and `6f49d19a` (Slice B). The earlier self-review is explicitly NOT counted as the contract's independent dual-axis review.
- Review verdicts: **NOT clean** — no P0. Independent P1s: (A1/B1) Postgres `schemaId IS NULL` emitted `= NULL`, so the unscoped filter matched nothing on Postgres while the mock matched; (B1) `/evaluate-batch` ignored the `keys` alias, so `keys`-only batch evaluated/recorded the full active roster. Hard standard violation: new `TenantTtlCache`/`tenantId` naming (`CONTEXT.md` requires `org`/`orgId`). P2s: cache invalidation wired through the HTTP/SSE listener; cache entries/`versions` unbounded; at-most-once Redis fanout + 30s TTL bound documented only in code and no remote-delivery test; agent `truncated` raced a second count query; agent read port `Pick<FlagService,"listPage"|"count">` wider than needed; route/filter normalization duplicated; LIKE escaping a third copy; client status/type guards duplicated and limits hardcoded separately; en-US number formatting in fr-CA; DDD scoped score 3.35/5 (C band, mainly pre-existing anemic flag aggregate). Spec acceptance gap noted: cursor mismatch tested only for q; no real Postgres integration test; per-merge live walk was not run individually at `b03c85a1` and `6f49d19a` (one walk at `8b0c6455` covered both). Standards process note: the commits' own ledger/messages still said verify pending; the verify result was recorded later in `cfe24ab0`.
- **Review fixes applied (working tree):**
  - Postgres `schemaId === null` now uses `isNull(flags.schemaId)`; SQL-spy test covers list+count `IS NULL` and UUID equality.
  - `/evaluate-batch` forwards `flagKeys ?? keys`; route test covers `keys` alias and cap/length rejection for both aliases on both routes.
  - Generic cache renamed to `OrgTtlCache` in `kernel/runtime/org-ttl-cache.ts`, params `orgId`, with tests; `FlagStorage`/`FlagService` unchanged otherwise.
  - Cache invalidation moved to domain `flags/cache-invalidation.ts`; `http/listeners.ts` is SSE-only; test moved to `cache-invalidation.test.ts`.
  - Agent `truncated` now derives from `page.nextCursor !== null`; test covers cursor-vs-count disagreement.
  - `crud.ts` LIST_PAGE uses contract `FLAG_LIST_DEFAULT_LIMIT`/`FLAG_LIST_MAX_LIMIT`.
  - Client guards (`isFlagStatusFilter`, `isFlagTypeFilter`) exported once and reused by the toolbar/parser; page number formatting uses `document.documentElement.lang` instead of hard-coded en-US.
- **Owner-reported follow-ups (treated as review findings):**
  - Inactive/archived flags were rendered as their stored default (`true` → "On") although they are never evaluated/served. `flagValueSummary` now returns `{kind:"inactive"}`; list and detail show new `notServingLabel` ("Not serving"; fr-CA "Non évalué"); editor still shows the stored default. Labels contract, catalog schema, seed spec and fr-CA updated; parity tests pass.
  - Archiving an active flag is now refused at both service and storage (row-locked Postgres transaction + mock): error "Deactivate the flag before archiving it"; archiving an already archived flag is a no-op. `updateFlag` can no longer set `archived` (new `flagMutableStatusSchema` active/inactive; service rejects archived with ValidationError; client/catalog types tightened). Editor: active flags show **Deactivate flag** (`updateFlag` status inactive), inactive flags show Activate + Archive, archived flags show Unarchive; no Archive button on active flags. New labels `deactivateFlagLabel`/`deactivatingLabel` with fr-CA ("Désactiver l'indicateur"/"Désactivation…"). Tests: `archive-lifecycle.test.ts`, updated `history-integrity.test.ts`, UI deactivate/not-serving/archive-dialog tests updated to inactive fixtures.
  - OSS precedent checked: LaunchDarkly's "ready to archive" lifecycle criteria default to Inactive in critical environments and archived flags serve fallback values; Unleash/Flagsmith allow archive from the flag view and stop serving archived flags. Chosen stricter safe rule: explicit deactivation first is required in this product.
- Review fixes + follow-ups committed to `main` at **`e15ef73a`** (34 files). Live walk on that commit's live dev stack: **12/12 PASS** — API refuses active archive (409 CONFLICT), updateFlag archived (400 VALIDATION_ERROR), active editor has Deactivate/no Archive, inactive shows "Not serving" + Activate+Archive, archive succeeds only after deactivation, archived shows Unarchive/no Archive, unarchive → inactive, activate restores active default true. Evidence: `docs/2026-12-29/WALK-FLAGS-ARCHIVE-AND-INACTIVE.md` + three screenshots.
- Stack note: stack metadata reported `c623aadb` (started by another lane before this fix), but the local API/client dev watchers were serving the current worktree; the new labels/buttons and 409/400 guards were directly observed. `admin_flags` panel was re-seeded to revision 8 with the new flat labels. A restart at the exact commit SHA was not performed.
- Decision record (2026-12-29): D11 (archive requires explicit deactivation first; `active` → `inactive` → `archived`, updateFlag cannot set archived) and D12 (inactive/archived flags show "Not serving" instead of their stored default) were added with date, alternatives, rationale, OSS precedent, evidence and rollback to the existing flags lifecycle RFC `docs/2026-12-28/RFC-SLICE-D-TRUST-AND-LIFECYCLE.md` (§4 table rows + new §11 addendum). No new RFC was created.

## In flight

- P2 round active in `C:\Workspace\noname-lane-L69` on `lane/L149-flags-p2`. Items 1–4 are merged at `65738b15`, `735478db`, `4b6cb4fc` and `f153024f`, with per-merge gates green. Item 5 (narrow consumer-owned agent flag read port) is next.
- Owner instruction (2026-12-29): perform one combined live walk after all five P2 items are done, and keep a record of every required live check. Combined walk plan and status: `docs/2026-12-29/WALK-FLAGS-P2-COMBINED.md` (PENDING).
- Live walk attempt for item 1 on stack generation 36 / `c5e1602f`: `page.goto(http://yogastore.localhost:5173/login)` timed out at 90s; a curl probe showed the client `/login` route returning 404 while API `/ready` and edge `/health` were 200. No product checks ran; this is recorded as an environment/tooling blocker to resolve before the combined walk, not a pass.

## Next

1. Sync the lane to latest `main`, implement item 5 (narrow consumer-owned agent flag read port), run focused tests, independent review, fix, merge, and sync before the combined walk.
2. Resolve the client `/login` 404/timeout environment issue, then run one combined browser live walk covering every item on the final merged head using `docs/2026-12-29/WALK-FLAGS-P2-COMBINED.md`; record results and screenshots there, then run final wave gates (`bun run verify`, build) and push main.
3. Do not touch other lanes' uncommitted files in the shared checkout; all lane work stays in `C:\Workspace\noname-lane-L69`.

## Decisions

| Date | Decision | Options considered (incl. OSS precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-29 | Flag list/count predicate ownership | (A) duplicate conditions in `listPage` and `count`; (B) one adapter predicate builder used by `list`, `listPage`, `count`, plus one in-memory matcher for the mock. Precedent: Django QuerySet reuse and Rails relation scopes, where count and list derive from the same relation. | **B** | Count and page totals must be the same query semantics; duplicated predicates drift when a filter is added. Rollback: revert the single commit. |
| 2026-12-29 | Client page total | (A) add `total` to the wire page (forbidden: page contract unchanged); (B) separate count request mirrored by the component; (C) extend the shared `CursorPager` with an optional `fetchTotal` executed in the same generation as the page. Precedent: Relay connections return a count separately while the cursor connection stays strict. | **C** | Keeps the page contract strict, makes stale count responses impossible by generation/abort, and lets other admin lists adopt the same primitive. Rollback: revert the commit. |
| 2026-12-29 | Per-tenant active-flag evaluation cache | (A) per-request full read; (B) process cache without invalidation; (C) generic single-flight tenant TTL cache invalidated by flag events + direct write invalidation. Precedent: LaunchDarkly/Unleash SDK flag stores with background refresh and explicit invalidation. | **C** | Removes the per-request full roster read while keeping updates promptly visible; TTL is the safety net for missed events. Rollback: revert the commit. |
| 2026-12-29 | Targeted evaluation and batch reads | (A) load the roster and filter in memory; (B) cache targeted sets too; (C) one org-scoped active `key IN (...)` read for targeted calls, one roster/cache load for batches, and write only the evaluated rows. Precedent: LaunchDarkly/Unleash targeted flag stores and batch evaluation APIs. | **C** | Bounded work per request, keeps the cache to the evaluate-all path, and prevents unrelated flags from producing evaluation records. Rollback: revert the commit. |
| 2026-12-29 | Archive requires the flag to be off first | (A) allow archive of active flags (current; matches Unleash/Flagsmith UI but is an implicit turn-off); (B) archive atomically deactivates then archives; (C) require inactive before archive, separate Deactivate/Activate actions, reject `status=archived` through update. Precedent: LaunchDarkly's ready-to-archive lifecycle criteria default to "Inactive" in critical environments and archived flags serve fallback values. | **C** | The owner's review finding: an active flag must not be archived without an explicit turn-off; keeping archive and activation as separate transitions makes the history truthful and prevents an implicit kill switch. Rollback: revert the commit. |
| 2026-12-29 | Inactive flags show "Not serving" | (A) show stored default ("On" for default true) as before; (B) show "Off"; (C) show a neutral "Not serving" value summary for inactive/archived flags, keeping the stored default in the editor. | **C** | Inactive/archived flags are never evaluated; "Not serving" is true for every flag type (boolean, multivariate, percentage) while the editor still exposes the stored default. Rollback: revert the commit. |
| 2026-12-29 | Active-flag cache memory bound | (A) TTL only with an unbounded Map; (B) add an external LRU/TTL cache dependency (`lru-cache`); (C) require `maxEntries` in `OrgTtlCache`, prune expired entries lazily on get/store, refresh Map recency on hit, evict LRU over the cap, remove the `versions` map and fence stale loads by in-flight promise identity registered before the load starts; flags service uses a fixed 256-org default and a test-only service option. In-repo precedent: `domains/analytics/replay-availability-cache.ts`; external `lru-cache` separates TTL freshness from memory bounds. | **C** | TTL bounds freshness, not retention; a bounded Map removes process-lifetime growth without a new dependency; a fixed production default keeps the bound simple, while kernel callers choose their own bound. Registering the load promise before invoking the loader also closes synchronous re-entrant invalidation. Rollback: revert the cache-bound commit. |
| 2026-12-29 | One LIKE-literal helper and one flag filter normalizer | (A) keep per-domain copies and route-local mapping (drift; one copy already missed backslash escaping); (B) put helpers in a domain and have other domains import it (domain coupling); (C) put `escapeLikeLiteral`/`containsLikePattern` in `kernel/sql/like.ts`, use them in flags/forms/runtime/documents, and make `normalizeFlagFilters` in the flags domain the sole mapping from wire/domain inputs (`schemaId: ""` → `null`, trimmed/non-empty q) used by routes, fingerprint, service, adapters and the agent read. Precedent: one shared SQL escaping helper and one query-filter mapper per domain (Django/Rails-style relation reuse; SQL composition helpers in Rails/Drizzle apps). | **C** | Literal LIKE escaping must be identical everywhere or a fix in one copy leaves another wildcard/crash bug; the kernel helper has no domain knowledge. The flags normalizer removes the route, fingerprint, agent and adapter drift while keeping SQL and in-memory predicate implementations where they belong. Rollback: revert this item's commit. |
| 2026-12-29 | Redis fanout cache invalidation test and staleness bound | (A) add a durable outbox/replay for cross-replica invalidation now; (B) expose the cache TTL as deployment config; (C) keep at-most-once Redis pub/sub with the 30s safety TTL, add the fake-fanout remote-delivery and self-echo tests, and document the bound in code and the flags lifecycle RFC. Precedent: LaunchDarkly/Unleash SDK flag stores pair event-driven invalidation with a bounded fallback refresh; at-most-once pub/sub is a known delivery semantics, and a durable outbox is a separate architecture decision. | **C** | The current bound is adequate and explicit; the missing test let cache invalidation wiring regress silently across replicas. No new dependency/config/outbox is justified by this P2. Rollback: revert this item's test/comment/docs commit. |
| 2026-12-29 | Real Postgres flag integration fixture via test:db | (A) keep mock/SQL-spy only; (B) add a real Postgres integration test gated by DATABASE_URL and run through `test:db`; (C) add pg_trgm/GIN indexes or new extensions now. Precedent: existing `*.integration.test.ts` fixtures use `describe.skipIf(!DATABASE_URL)` + `createDatabase` and `bun run test:db` refuses to silently skip; the repo already enabled `pg_trgm` and at current scale query plans do not justify new indexes/extensions. | **B** | Real Postgres executes `IS NULL`, ILIKE/ESCAPE, UUID casts, keyset row comparisons and tenant predicates that mocks/SQL spies cannot prove. A DB-gated fixture with unique org cleanup is the smallest real proof; no schema/index change and no new extension this round. Rollback: delete the integration test file. |

## P2 follow-up notes (why / how) — 2026-12-29

1. **Unbounded cache retention / sweep (`kernel/runtime/org-ttl-cache.ts`).**
   - Why: TTL is only checked lazily on `get(orgId)`. An org evaluated once leaves its full active
     `FlagDTO[]` (including targeting/default JSON) in `entries` forever if it never calls `get` again
     or is invalidated; `versions` also grows one entry per org and is never removed. TTL is a freshness
     bound, not a memory bound, so memory grows with the number of orgs ever evaluated per API process.
   - How: add a bound (e.g. `maxEntries`, configurable) with lazy pruning on get/set: drop expired
     entries first, then evict the oldest (Map insertion order / LRU on hit by delete+set) until under
     the cap; remove `versions` only when that org has no entry or in-flight load (an old in-flight
     promise must not repopulate after eviction). Inject `now` in tests to start expired entries and
     assert the cap, eviction, reload-on-demand and that `invalidate` still fences an in-flight load.
     Prefer the existing dependency set over a new cache library. Effort: S–M, low risk.

2. **No remote Redis-fanout invalidation test; at-most-once + 30s TTL is the bound
   (`kernel/runtime/event-bus.ts`, `kernel/runtime/redis-fanout.ts`, `domains/flags/service.ts`).**
   - Why: `cache-invalidation.test.ts` publishes on `eventBus`, which is delivered by local
     `dispatchLocal` first; it never exercises the cross-replica Redis message path. `redis-fanout.ts`
     is explicitly at-most-once (no outbox/replay; bounded best-effort publish; failures logged), so if
     Redis is down a message is lost and another API replica keeps its cached active flags until its
     local TTL expires. The TTL default (`DEFAULT_ACTIVE_FLAG_CACHE_TTL_MS = 30_000`) is hard-coded in
     `service.ts` and `createFlagDomain` currently does not expose it.
   - How: add a test mirroring `kernel/auth/service-authorizations-fanout.test.ts` — mock
     `createRedisFanout` to capture `onMessage`, call `initEventBus()` and register domain invalidation
     (`registerFlagCacheInvalidation` or `createFlagDomain`), then feed a remote-origin
     `{event: flag.updated, payload: {orgId,key}}` message, await the microtask, and assert
     `storage.listActive` is called again by `service.evaluate`; also assert a local-origin echo does
     not double-invalidate. Document the worst-case staleness bound (30s default, Redis at-most-once)
     in the flag lifecycle RFC/service comment. If 30s is not acceptable, thread an
     `activeFlagCacheTtlMs` option through `createFlagDomain`/bootstrap from config; durable
     cross-replica delivery (outbox) is a separate architectural decision. Effort: S for the fake-fanout
     test + documentation; M if exposing config/Redis integration.

3. **Wider-than-needed agent flag read port (`domains/agent/tool-deps.ts`,
   `tool-definitions/agents/read-tools.ts`).**
   - Why: `AgentToolReadPorts.flags` is `Pick<FlagService, "listPage" | "count">`. The agent tool only
     needs bounded flag summaries (`key`, `type`, `description`, `status`, `defaultValue`, `updatedAt`)
     plus total/truncated; instead it depends on flags' application service, full `FlagDTO` rows
     (targeting/scope/owner) and a signed cursor page. `listPage` also asks the cursor codec to sign a
     cursor the tool only tests for null. Changes to flags' service/cursor API ripple into the agent
     domain and its fixtures.
   - How: define a consumer-owned narrow port in the agent domain, e.g.
     `flags: { summarizeFlags(orgId, { q?, status?, type?, limit }): Promise<{ items: FlagSummary[]; total: number; truncated: boolean }> }`.
     Implement the adapter in the flags domain or composition root using `storage.listPage` (raw rows,
     `limit + 1` for truncated) + `storage.count` and the same `flagMatchesFilters`/predicate builder
     and field mapping; wire it in `bootstrap.ts` and update `fixtureReadPorts`, `read-tools.ts` and
     tests. No cursor signing and no targeting fields leave the flags domain. Effort: S–M.

4. **Duplicate wire→domain filter mapping and LIKE-escape helper.**
   - Why (filters): `http/routes/crud.ts:flagFiltersFromQuery` does the wire mapping (status/type,
     `schemaId ""` → `null`, q trim), `flags/filtering.ts:normalizeFlagFilters` trims again and drops
     undefineds, `pagination.ts:flagListFingerprint` normalizes for the fingerprint, the Postgres
     builder and mock matcher have their own predicate paths, and the agent tool builds filters again.
     Currently consistent, but each new filter touches several places; a missed fingerprint or mapper
     would let a target query reuse a stale cursor or drift between list/count/agent.
     How: keep one canonical mapper in the flags domain (e.g. `flagFiltersFromQuery` moved next to or
     folded into `normalizeFlagFilters`) used by list, count, fingerprint and the agent read; make the
     route only validate wire shape and delegate. Add table-driven tests (trim/empty q, schemaId
     `""`/UUID, each status/type, fingerprint changes for every filter). Effort: S.
   - Why (LIKE escaping): the same rule exists three times — `flags/filtering.ts:escapeLikePattern`
     (`\\$&`), `forms/search.ts:escapeLikeTerm` (callback) and an inline replace at
     `runtime/adapters/postgres.ts:342`. `%`, `_` and `\\` are search literals; a fix applied to one
     copy silently diverges from the others (and from the SQL `ESCAPE` clause).
     How: extract a small kernel/server helper (e.g. `kernel/sql/like.ts`) exporting
     `escapeLikeLiteral` and `containsLikePattern`; call it from flags, forms and runtime and delete
     the local copies; keep the existing domain tests plus one helper test covering `%`, `_`, `\\` and
     mixed input, and make the escape character explicit in the SQL where the adapter builds ILIKE.
     Effort: S.

5. **No real Postgres integration fixture for flag list/count.**
   - Why: all list/count/filter/cursor tests use the in-memory adapter plus an offline drizzle
     `pg-proxy` capturing SQL fragments (`bounded-reads.test.ts`). That proves generated clauses/params,
     not that Postgres executes them with the intended semantics — `schemaId IS NULL` passed the mock
     and the q-only SQL spy while Postgres matched nothing. Real DB behaviour (NULL/`IS NULL`, ILIKE
     case folding and escaping incl. the ESCAPE clause, `(key,id)` row comparison with UUID cast,
     `ORDER BY`/collation, count/list snapshot parity) can only be proven against Postgres.
   - How: add `packages/server/src/domains/flags/adapters/postgres.integration.test.ts` following the
     existing pattern (`describe.skipIf(!DATABASE_URL)`, `createDatabase(databaseUrl)`, unique org
     suffix, cleanup of that org's flags/revisions/evaluations in `afterAll`). Seed two orgs with
     active/inactive/archived and boolean/multivariate/percentage rows, null and UUID `schemaId`, and
     descriptions containing `%`, `_`, `\\`; exercise `createPostgresFlagStorage` (and/or the service)
     for: q case-insensitive + literal-wildcard search, `schemaId ""` (only NULL) vs UUID, each
     status/type, listPage/list count parity, cross-tenant isolation, cursor walk (bulk-insert 1,050
     rows for the full walk), and a mismatched filter cursor being rejected through the service/route.
     Run it with `bun run test:db packages/server/src/domains/flags/adapters/postgres.integration.test.ts`
     (or `bun run verify:db`); the script refuses to run without `DATABASE_URL` so the proof cannot pass
     as skipped. Add it to the CI DB job. Effort: M; needs the DB gate.

Also recorded, smaller P2s not listed in the owner's question: cache TTL is not threaded through
composition; `FeatureFlagsAdmin` still mixes URL/debounce/filter state with rendering (extract a
`useFlagListState` hook); cursor-mismatch tests cover only `q`, not every filter; historical per-merge
live walks for `b03c85a1`/`6f49d19a` cannot be recreated after main moved.

## P2 follow-up implementation round — 2026-12-29

Owner instruction: implement the five P2 follow-ups in the suggested order, in a separate worktree;
after each implementation run an independent code review, fix findings, merge to `main`, run a live
walk on the merged head, then sync the latest `main` before continuing.

1. **Cache bound (merged at `65738b15`; independent reviews CLEAN; combined live walk pending):** `OrgTtlCache` requires a positive integer `maxEntries`; entries are
   pruned for expiry on get/store and evicted LRU when over the cap; the old `versions` map is removed
   and stale in-flight loads are fenced by comparing the current in-flight promise identity. The flags
   service uses a fixed 256-org default in production; `activeFlagCacheMaxEntries` / TTL on
   `FlagServiceOptions` are test seams only (not threaded through `createFlagDomain`).
   Acceptance: a cached org beyond the cap is evicted and reloaded; expired entries are pruned before
   eviction; an invalidated in-flight load cannot repopulate or evict a newer cached org; invalid
   bounds throw; existing single-flight/TTL/invalidation behavior stays green. Parent comparison:
   13 added cases fail on `890f63f7` (`org-ttl-cache.test.ts` + `evaluation-query.test.ts`; 8 existing
   cases pass), and the fixed change passes 21/21 (90 expect). Review round 1 (Standards/Spec NOT CLEAN,
   P2 only; DDD CLEAN 94/100 A) found the synchronous re-entrant invalidation gap, missing store-time
   prune/TTL-boundary/cleanup-fence coverage, and the overstated configuration seam; fixes: register the
   load promise before invoking the loader, add the regression tests below, and relabel the service
   options as test seams. Decision: bounded LRU with lazy expiry; alternative was TTL-only (no retention
   bound) or adding an external cache library (new dependency, unnecessary here). In-repo precedent:
   `domains/analytics/replay-availability-cache.ts` (bounded Map + LRU/TTL); external `lru-cache`
   semantics separate freshness from memory cap. Rollback: revert this item's commit.
   The 13 added cases that fail on parent, named individually: `OrgTtlCache > evicts the least
   recently used org when the entry cap is reached`; `OrgTtlCache > prunes expired entries before
   applying the entry cap`; `OrgTtlCache > prunes expired entries when a load finishes, before evicting
   a live entry`; `OrgTtlCache > expires exactly at the TTL boundary and respects the entry cap`;
   `OrgTtlCache > does not let an invalidated in-flight load evict a newer cached org`; `OrgTtlCache >
   does not cache a load whose storage invalidates its org synchronously`; `OrgTtlCache > keeps a newer
   same-org load in flight when a stale load settles`; `OrgTtlCache > rejects an invalid maxEntries
   bound (0)`; `… (-1)`; `… (1.5)`; `… (NaN)`; `… (Infinity)`; and `flag evaluation reads and writes >
   bounds the active flag cache by org and reloads an evicted org`.
   Per-merge on `main` (`65738b15`, rebased onto `792dfc0b` and contained in `c5e1602f`): typecheck, contracts, lint, format and 196 flags/kernel tests green; focused cache tests 21/21. The item's individual live walk was deferred by the owner to the combined walk; see the attempt record above and `docs/2026-12-29/WALK-FLAGS-P2-COMBINED.md`.
2. **Filter/LIKE de-duplication (merged at `735478db`; independent reviews CLEAN; combined live walk pending):** added `kernel/sql/like.ts` with `escapeLikeLiteral` and `containsLikePattern` and used it in flags, forms, runtime and every current document/admin SQL search site (including copies beyond the original three: `documents/adapters/content-admin.ts`, `platform-admin.ts`, `postgres.ts`). Removed the local escape/pattern helpers and the forms re-exports; this also closes missing literal-backslash escaping in document adapters. `normalizeFlagFilters` now maps wire `schemaId: ""` to explicit unscoped `null`, trims/drops q, and is the one mapping used by routes (removed route-local `flagFiltersFromQuery`), pagination fingerprints, service and storage adapters; the agent read tool now forwards its validated fields and lets the flags service own normalization, so it no longer has a deep import of `flags/filtering`. The Postgres and in-memory predicate builders remain separate (SQL vs memory) but share the canonical normalized filters and LIKE helper. Acceptance: list/count/search/fingerprints agree on empty schemaId, trimmed/blank q, status/type; literal `%`/`_`/`\` stays literal in all search surfaces; existing flags/forms/runtime/documents tests stay green. Decision: one kernel literal-escaping helper (backslash escape) and one flags-domain normalizer instead of per-domain copies; no SQL mode/semantics change; explicit `ESCAPE '\'` is declared wherever SQL builders emit LIKE/ILIKE (flags, runtime, forms, documents). Rollback: revert this item's commit.
   Review round 1 (2026-12-29): Spec NOT CLEAN (P1: flags Drizzle `ilike` and runtime raw `ILIKE` still relied on PostgreSQL's implicit backslash escape; P2: filtering tests not table-driven for all status/type values and a historical doc mentions removed exports); Standards NOT CLEAN (no hard violation, P2: same missing explicit ESCAPE, missed `changedField` LIKE prefix in document history, agent deep flags import, narrower test matrix, comment wording); DDD CLEAN 87/100 A (P2: agent deep import, explicit ESCAPE, comment wording, test coverage, document mention search semantics change). Fixes: `flags/adapters/postgres.ts` and `runtime/adapters/postgres.ts` now emit explicit `ESCAPE '\'`; `documents/adapters/postgres.ts` escapes the `changedField` path prefix and adds `ESCAPE`; `containsLikePattern` JSDoc is case-neutral; `filtering.test.ts` is table-driven over all 3 statuses and all 3 types with fingerprint checks; added SQL-capture tests for runtime search, document `changedField`/mention search, and flags ESCAPE; removed the agent's `flags/filtering` import (service normalizes; test now parses the input schema). Historical `docs/2026-12-05/L17-FORMS-OPS-RESIDUAL.md` mention of removed forms exports is left frozen as a dated residual record (no code references remain).
   Review round 2 (2026-12-29): Standards CLEAN (all five prior findings resolved; no new P0/P1/P2); Spec CLEAN (explicit ESCAPE, table-driven status/type/fingerprint coverage, agent import removal, changedField/document mention tests all verified; historical dated doc accepted as frozen); DDD CLEAN 96/100 A (agent deep import resolved; import-surface total 243 with no `flags/filtering` row; accepted residual: wire `schemaId: "" → null` coercion remains in the flags normalizer, as the spec requires). Independent reviewers were read-only and did not execute tests.
   Per-merge on `main` (`735478db`): typecheck, contracts, lint, format and the 638-test affected suite all green (621 pass, 17 skip, 0 fail, 2,516 expect, 85 files). Combined live walk pending.
3. **Remote Redis-fanout invalidation test (merged at `4b6cb4fc`; reviews CLEAN; combined live walk pending):** added `domains/flags/cache-invalidation-fanout.test.ts` mirroring the authorizations fake-fanout pattern. Mocks `createRedisFanout`, captures `onMessage`, registers domain invalidation, and proves (a) a remote-origin `flag.updated` message invalidates this replica's cached active-flag roster so a direct storage change becomes visible on the next evaluate-all read, while (b) a real local `service.update` invalidates once, publishes `flag.updated` to the fanout, and the echoed message with this process's origin is ignored (no second invalidation; the updated value stays cached). Documented the at-most-once Redis fanout and 30s safety TTL bound in `domains/flags/service.ts` and `docs/2026-12-28/RFC-SLICE-D-TRUST-AND-LIFECYCLE.md` (now §12 addendum), including that the TTL is anchored when the roster is stored and an in-flight load begun before the remote write can add its duration to observed staleness; no runtime behavior or TTL configuration changed. Acceptance: fake-fanout remote delivery test and local-update/echo test pass; focused flags/fanout tests pass; docs state the bound with its in-flight-load qualification; no new dependency/outbox/config. This is a regression guard for existing correct behavior (the test passes on parent too); the missing test and documentation were the defect, explicitly accepted as a test-only/documentation P2 by the owner's request. Rollback: revert this item's test/docs commit.
   Review round 1 (2026-12-29): Standards NOT CLEAN (P2 only: parent-pass guard must be explicitly accepted as test-only, TTL bound wording overstated, echo test did not exercise a real local update, ledger state/gate evidence missing); Spec CLEAN; DDD CLEAN 95/100 A (P2 docs/ledger: detached decisions row, stale header/Next/Resume, missing gate evidence, RFC subsection nested under §11). Fixes: echo test now performs a real local `service.update` (local invalidation + reload once, false→true), captures the fanout publish and replays its own-origin echo, then proves no second reload; service/RFC wording now says the TTL is anchored at store time and an in-flight load begun before the remote write can add its duration; RFC addendum promoted to top-level §12; ledger table, branch/state, Next, Resume and gate evidence corrected; parent-pass recorded as an explicitly accepted test-only guard for existing correct behavior.
   Review round 2 (2026-12-29): Standards CLEAN (all four prior P2s resolved; no new P0/P1/P2); Spec CLEAN (remote path, real local update/self-echo, TTL qualification, RFC §12 and ledger evidence all verified); DDD CLEAN 97/100 A (layering 30/30, structure 15/15; no new blockers; accepted residual: tests are a fixed-tick transport guard and only remote `flag.updated` is driven, while local tests cover all three event names). Independent reviewers were read-only and did not execute tests.
   Per-merge on `main` (`4b6cb4fc`): typecheck, contracts, lint, format and the flags/runtime/auth-fanout suite are green (216 tests: 210 pass, 6 skip, 0 fail; 737 expect; 37 files). Combined live walk pending.
4. **Real Postgres flag list/count integration fixture (merged at `f153024f`; reviews CLEAN; combined live walk pending):** added `domains/flags/adapters/postgres.integration.test.ts` using `describe.skipIf(!DATABASE_URL)`, `createDatabase`, `createPostgresFlagStorage`, and the real crud routes with a test cursor codec. Seeds isolated `it-flags-<suffix>-a/b/walk` orgs and cleans all three flag tables in `afterAll`. Covers: two tenants; active/inactive/archived; boolean/multivariate/percentage (valid boolean percentage default); null/UUID schemaId and wire `schemaId=` vs UUID; literal `%`, `_`, `\` in descriptions and keys with discriminating negatives (`Alpha%rollout` and `Alpha_rollout` must not match `Alpha rollout`), case-insensitive ILIKE, literal wildcard/underscore/no-match; trimmed q; status/type/q/schema filters; list/count parity; route-level schemaId/literal search; a 1,050-row cursor walk through the real list/count routes (page sizes 200×5 + 50); and cursor rejection when q, status, type or schemaId changes (status/type/schema cases keep `q=walk_01`, isolating one filter). Run with `ENV_FILE=C:\Workspace\noname\.env bun run test:db packages/server/src/domains/flags/adapters/postgres.integration.test.ts` because this lane worktree has no `.env` and the main worktree's `packages/server/.env` points at the local tunnel, while the root `.env` targets remote infra. Acceptance: DB test passes via `test:db` (not skipped), plain `bun test` skips when no DATABASE_URL, and the fixture cleans up its rows. Test-only guard for existing correct behavior (passes on the parent codebase if DB is available; no production code changed), explicitly accepted as the P2 fixture the owner requested. Decision: real-Postgres integration proof through the existing `test:db` gate, no new extension/index/migration; unique org prefix cleanup; no shared DB rows touched. Rollback: delete the integration test file.
5. Narrow agent flag read port: pending.

## Gates

| Gate | Command | Exit | Counts |
|---|---|---|---|
| Slice A focused tests | `bun --no-env-file test packages/contracts/src/flags-routes.test.ts packages/server/src/domains/flags/http/routes/crud-list-count.test.ts packages/server/src/domains/flags/http/routes/crud-pagination.test.ts packages/server/src/domains/flags/adapters/bounded-reads.test.ts packages/client/src/data/flags-contract.test.ts packages/client/src/lib/pagination.test.ts packages/client/src/core/actions/flags.test.ts packages/client/src/admin/components/flags/FeatureFlagsAdmin.test.tsx packages/client/src/admin/components/flags/flags-admin-parity.test.ts packages/seeding/src/profiles/platform/flags-admin-language-pack.test.ts packages/seeding/src/profiles/platform/admin-registry-seed-data.test.ts` | 0 | 88 pass, 0 fail, 798 expect, 11 files |
| Merged-main typecheck | `bun run typecheck` | 0 | all workspaces clean |
| Merged-main lint | `bun run lint` | 0 | 3125 files, no problems |
| Merged-main contracts | `bun run check:contracts` | 0 after fix | wire-named declarations 0 (baseline 0); initial failure was the local FlagListRequest name |
| Client rename tests | `bun --no-env-file test packages/client/src/data/flags-contract.test.ts packages/client/src/core/actions/flags.test.ts` | 0 | 25 pass, 0 fail, 113 expect |
| Slice B focused (final additions) | `bun --no-env-file test` over contracts, cache, evaluation-cap/query/routes, bounded-reads, crud-list-count, and agent read-tools | 0 | 51 pass, 0 fail, 229 expect, 8 files (earlier 77 pass across 12 files before cleanup) |
| Slice B typecheck | `bun run typecheck` | 0 | all workspaces clean after explicit `FlagServiceWithCache` return type |
| Slice B lint | `bun run lint` | 0 | 3129 files, no problems |
| Slice B contracts | `bun run check:contracts` | 0 | wire-named declarations 0 |
| Slice B format | `bun run format:check` | 0 | 3199 files formatted |
| Full suite (before final cleanup) | `bun run test` | 0 | 9575 pass, 159 skip, 0 fail, 43848 expect, 1273 files |
| Final full verify on Slice B | `bun run verify` on `6f49d19a` | 0 | contracts, lint, format, typecheck clean; 9577 pass, 159 skip, 0 fail, 43858 expect, 1273 files in 228.34s |
| Merged-main per-merge gates | `bun run typecheck`; `bun run check:contracts`; `bun run lint`; focused flags tests | 0 | 139 pass, 0 fail, 962 expect, 19 files |
| Live flags walk | Playwright fallback on stack `8b0c6455` gen 24 | pass | 19/19 checks; screenshots under `docs/2026-12-29/walk-evidence/`; report `docs/2026-12-29/WALK-FLAGS-SLICE-AB.md` |
| Independent review | 3 fresh read-only subagents (`standards-reviewer`, `spec-reviewer`, `ddd-reviewer`) pinned to `b03c85a1` / `6f49d19a` | — | NOT clean, no P0; 2 P1 correctness defects (`schemaId IS NULL` on Postgres; `/evaluate-batch` ignored `keys`), naming violation `TenantTtlCache`, P2s recorded above |
| Review fixes focused tests | `bun --no-env-file test` over flags/agent/client/contracts/seeding | 0 | 136 pass, 0 fail, 672 expect, 15 files |
| Follow-up focused tests | same focused set after display/archive changes | 0 | 112 pass, 0 fail, 897 expect, 13 files; then 67 pass, 0 fail, 506 expect, 7 files after `FlagUpdateInput` type correction |
| Follow-up typecheck | `bun run typecheck` (full), then `bun --filter @noname/client typecheck` | 0 | all workspaces initial clean; client 852 files clean after fixing `FlagListFilters` vs `FlagUpdateInput` status type |
| Follow-up contracts/lint/format | `bun run check:contracts`; `bun run lint`; `bun run format:check` | 0 | wire names 0; lint 3144 files; format 3214 files |
| Live walk inactive/archive | Playwright fallback, stack gen 34 (`e15ef73a` source) | pass | 12/12; report `docs/2026-12-29/WALK-FLAGS-ARCHIVE-AND-INACTIVE.md` |
| Full verify after review fixes | `bun run verify` on main head `c86d5e62` (contains `e15ef73a`) | 0 | contracts/lint/format/typecheck clean; 9446 pass, 160 skip, 0 fail, 44008 expect, 1273 files, 370.23s |
| P2 item 1 cache focused tests | `bun --no-env-file test packages/server/src/kernel/runtime/org-ttl-cache.test.ts packages/server/src/domains/flags/evaluation-query.test.ts` | 0 | 21 pass, 0 fail, 90 expect, 2 files |
| P2 item 1 cache parent comparison | same test command with parent-source `org-ttl-cache.ts`/`service.ts` restored from `890f63f7` | 1 (expected failing tests) | 13 fail, 8 pass, 85 expect, 2 files; all 13 added cases fail on parent |
| P2 item 1 server typecheck | `bun --filter @noname/server typecheck` | 0 | 1,243 files clean |
| P2 item 1 lint | `bun run lint` | 0 | 3,146 files, no problems |
| P2 item 1 format | `bun run format:check` | 0 | 3,216 files formatted |
| P2 item 1 contracts | `bun run check:contracts` | 0 | routes 460, responders 438, validated 367, wire-named declarations 0 (baseline 0) |
| P2 item 1 broader flags/kernel tests | `bun --no-env-file test --timeout=30000 packages/server/src/domains/flags packages/server/src/kernel/runtime` | 0 | 196 pass, 6 skip, 0 fail, 682 expect, 34 files |
| P2 item 1 per-merge gates on main `65738b15`/`c5e1602f` | `bun run typecheck`; `bun run check:contracts`; `bun run lint`; flags/kernel tests; `bun run format:check` | 0 | all clean; flags/kernel 196 pass, 6 skip, 0 fail; lint 3,146 files; format 3,216 files |
| P2 item 2 focused tests (after review fixes) | `bun --no-env-file test packages/server/src/kernel/sql/like.test.ts packages/server/src/domains/flags/filtering.test.ts packages/server/src/domains/flags/adapters/bounded-reads.test.ts packages/server/src/domains/flags/http/routes/crud-list-count.test.ts packages/server/src/domains/agent/tool-definitions/agents/read-tools.test.ts packages/server/src/domains/forms/search.test.ts packages/server/src/domains/forms/adapters/postgres.test.ts packages/server/src/domains/runtime/adapters/postgres.search.test.ts packages/server/src/domains/documents/adapters/postgres.search.test.ts packages/server/src/domains/documents/adapters/content-admin.test.ts` | 0 | 67 pass, 0 fail, 270 expect, 10 files |
| P2 item 2 broader affected tests | `bun --no-env-file test --timeout=30000` over flags, forms, runtime, documents/adapters, agent read-tools and kernel/sql | 0 | 621 pass, 17 skip, 0 fail, 2,516 expect, 85 files |
| P2 item 2 parent comparison | same 5 test files with all item-2 production sources restored to `9aebf3de` and `kernel/sql/like.ts` removed | 1 (expected) | 5 pass (pre-existing bounded-reads cases), 14 fail, 1 error (missing new module), 54 expect; all added/strengthened item-2 cases fail or error on parent |
| P2 item 2 server typecheck | `bun --filter @noname/server typecheck` | 0 | 1,244 files clean |
| P2 item 2 lint | `bun run lint` | 0 | 3,151 files, no problems |
| P2 item 2 format | `bun run format:check` | 0 | 3,221 files formatted |
| P2 item 2 per-merge gates on main `735478db` | `bun run typecheck`; `bun run check:contracts`; `bun run lint`; affected tests; `bun run format:check` | 0 | all clean; affected suite 621 pass, 17 skip, 0 fail, 2,516 expect, 85 files; lint 3,151 files; format 3,221 files |
| P2 item 3 focused tests (after review fixes) | `bun --no-env-file test packages/server/src/domains/flags/cache-invalidation-fanout.test.ts packages/server/src/domains/flags/cache-invalidation.test.ts packages/server/src/domains/flags/evaluation-query.test.ts packages/server/src/kernel/auth/service-authorizations-fanout.test.ts` | 0 | 13 pass, 0 fail, 67 expect, 4 files |
| P2 item 3 broader tests | `bun --no-env-file test --timeout=30000 packages/server/src/domains/flags packages/server/src/kernel/runtime packages/server/src/kernel/auth/service-authorizations-fanout.test.ts` | 0 | 210 pass, 6 skip, 0 fail, 737 expect, 37 files |
| P2 item 3 server typecheck | `bun --filter @noname/server typecheck` | 0 | 1,244 files clean |
| P2 item 3 lint | `bun run lint` | 0 | 3,152 files, no problems |
| P2 item 3 format | `bun run format:check` | 0 | 3,222 files formatted |
| P2 item 3 per-merge gates on main `4b6cb4fc` | `bun run typecheck`; `bun run check:contracts`; `bun run lint`; flags/runtime/auth-fanout tests; `bun run format:check` | 0 | all clean; 216 tests: 210 pass, 6 skip, 0 fail, 737 expect, 37 files |
| P2 item 4 real-Postgres fixture | `ENV_FILE=C:\Workspace\noname\.env bun run test:db packages/server/src/domains/flags/adapters/postgres.integration.test.ts` | 0 | 3 pass, 0 fail, 85 expect, 1 file (2.80s); DB gate ran, not skipped |
| P2 item 4 no-DB gating | `bun --no-env-file test packages/server/src/domains/flags/adapters/postgres.integration.test.ts` | 0 | 0 pass, 3 skip, 0 fail (self-gates when DATABASE_URL absent) |
| P2 item 4 typecheck/lint/format | `bun --filter @noname/server typecheck`; `bun run lint`; `bun run format:check` | 0 | typecheck 1,244 files; lint 3,155 files; format 3,225 files |
| P2 item 4 per-merge gates on main `f153024f` | `bun run typecheck`; `bun run check:contracts`; `bun run lint`; `test:db` fixture; plain skip check; `bun run format:check` | 0 | all clean; DB fixture 3 pass, 0 fail, 85 expect; plain test 3 skip; lint 3,155 files; format 3,225 files |

## Evidence

- Stack at `dd85346e`: generation 19, api/edge/client healthy, HTTP 200 for API `/ready`, edge `/health`, client `/`; admin registry seed updated/published 9 panels, routes unchanged 42.
- Final live walk at `8b0c6455` generation 24: PASS 19/19 (toolbar, seeded row, hidden single-page pager, list+count, debounced/Enter search, no-match Clear, reload URL, Clear, status/type filters, Back preservation, zero API/console errors). See `docs/2026-12-29/WALK-FLAGS-SLICE-AB.md` and three screenshots.
- Independent review evidence (2026-12-29): all three reviewers returned NOT clean; no P0, two P1s, one hard naming standard violation, several P2s. Fixes are in commit `e15ef73a` and described above. The earlier self-review is explicitly not the independent review.
- Live walk after follow-up fixes: 12/12 PASS on stack generation 34 (running worktree at `e15ef73a`), including API refusals 409/400 and the full Deactivate→Archive→Unarchive→Activate cycle; fixture restored to active default true. See `docs/2026-12-29/WALK-FLAGS-ARCHIVE-AND-INACTIVE.md`.
- Environmental notes: other sessions repeatedly ran resets/restarts/full tests in the same checkout; two earlier `bun run verify` runs had only timeout failures on unrelated repo-scan/CLI tests. A clean rerun after those jobs stopped passed. Concurrent admin-registry seeding briefly created duplicate navigation menus; the database was reset again, and the final live walk ran on a freshly seeded healthy stack.
- P2 item 1 review round 1 (2026-12-29): independent read-only Standards (`cache-standards`), Spec (`cache-spec`), and DDD (`cache-ddd`) reviewers on the uncommitted diff against `890f63f7`. Standards NOT CLEAN, no P0/P1 (P2: synchronous re-entrant invalidation gap, ledger evidence/state, test strength, seam wording); Spec NOT CLEAN, no P0/P1 (P2: store-time prune/TTL-boundary/cleanup-fence tests missing, seam reachability); DDD CLEAN 94/100 A (P2: seam wording, scan cost, inFlight concurrency).
- P2 item 1 re-review after fixes (2026-12-29): Standards CLEAN (after naming the 13 parent-failing cases and using the defined `review` State value), Spec CLEAN (all four findings resolved; no new issues), DDD CLEAN 95/100 A (P2 accepted residuals: `pruneExpired` scans at most the bounded entries on get; in-flight loads are not counted in the cap and are bounded by concurrency; loader must not re-enter `get` for the same org). Independent reviewers read-only; they did not execute tests.
- P2 item 1 merge (2026-12-29): commit `bc75b105` rebased onto latest local `main` `792dfc0b` as `65738b15` and fast-forwarded `main`; a later other-lane commit `c5e1602f` sits on top and contains it. Shared worktree dirty files were untouched; only the five item-1 files were merged. Stack was restarted to generation 36 at `c5e1602f` (api/edge/client healthy); then the browser live walk attempt hit the client `/login` 404/timeout above. Live walk is NOT claimed passed.
- P2 item 2 review round 1 (2026-12-29): independent read-only Standards (`like-standards`), Spec (`like-spec`), and DDD (`like-ddd`) reviewers on the uncommitted diff against `9aebf3de`. Standards NOT CLEAN (no hard documented-standard violation; P2: missing explicit ESCAPE in flags/runtime, missed changedField LIKE prefix, agent deep flags import, narrower test matrix, comment wording); Spec NOT CLEAN (P1: explicit ESCAPE missing in flags/runtime; P2: table-driven all status/type coverage and historical doc mention); DDD CLEAN 87/100 A (P2: agent deep import, explicit ESCAPE, comment wording, test coverage, document mention semantics change). Fixes are listed under item 2 above: explicit ESCAPE in flags/runtime/document changedField; table-driven status/type/fingerprint tests; new runtime and document SQL-capture tests; flags ESCAPE assertions; agent deep import removed (flags service owns normalization); helper JSDoc corrected. Parent comparison and focused/broader gates recorded above. Re-review pending.
- P2 item 2 re-review (2026-12-29): Standards CLEAN, Spec CLEAN, DDD CLEAN 96/100 A; all prior findings resolved, no new P0/P1/P2; accepted residual wire `schemaId: ""` mapping in flags normalizer as required; historical L17 residual doc mention left frozen. Item 2 commit `735478db` merged fast-forward to `main`; shared worktree other-lane files untouched.
- P2 item 3 review round 1 (2026-12-29): independent read-only Standards (`fanout-standards`), Spec (`fanout-spec`), and DDD (`fanout-ddd`) reviewers on the uncommitted diff against `6e24e7a4`. Standards NOT CLEAN (P2 only: parent-pass needs explicit acceptance for test-only guard, staleness wording, echo test did not exercise a real local update, ledger gates/state); Spec CLEAN; DDD CLEAN 95/100 A (P2 docs/ledger: blank decisions row, stale header/Next/Resume, missing gate evidence, RFC addendum nested under §11). Fixes: echo test now performs a real local service update, validates reload once, captures the fanout publish and replays its own-origin echo with no second reload; service/RFC wording now says TTL anchored at store time and an in-flight load begun before the remote write can add its duration; RFC section promoted to §12; ledger table/state/Next/Resume/gates corrected. Focused 13/13 and broader 210 pass / 6 skip / 0 fail now recorded. Re-review pending.
- P2 item 3 re-review (2026-12-29): Standards CLEAN, Spec CLEAN, DDD CLEAN 97/100 A; all four P2s resolved, no new P0/P1/P2; parent-pass accepted as a test-only guard for existing correct behavior; residual non-blocking fixed-tick dispatch and remote-only flag.updated noted. Item 3 commit `184b95fd` rebased onto latest main and merged as `4b6cb4fc`; per-merge gates green.
- P2 item 4 implementation (2026-12-29): query plan/extension decision recorded above (no new extension/index; pg_trgm already enabled but not needed at current scale). Integration fixture seeds unique org prefix and cleans `flag_evaluations`, `flag_revisions`, `flags` in `afterAll`. DB URL source note: root `.env` targets remote `192.168.2.16:30432`; main worktree `packages/server/.env` targets local `127.0.0.1:30432` (refused while remote tunnel down). Successful run used `ENV_FILE=C:\Workspace\noname\.env`; do not print credentials.
- P2 item 4 review round 1 (2026-12-29): independent read-only Standards (`pg-standards`), Spec (`pg-spec`), and DDD (`pg-ddd`) reviewers on the uncommitted diff against `05572902`. Standards NOT CLEAN (P2 only: `%`/`_` escaping assertions vacuous, percentage fixture invalid default, ledger row/Next drift, unguarded `afterAll` cleanup); Spec NOT CLEAN (P1: `%`/`_` escaping assertions could pass with escaping removed; P2: detached decision row, duplicated Next item, overclaimed walk wording); DDD CLEAN 96/100 A (P2: no page-size/multi-page assertion in the 1,050 walk, cursor mismatch only q/status, unguarded cleanup, ledger row/Next/timestamp, missing header comment). Fixes: added discriminating negatives `Alpha%rollout` / `Alpha_rollout` (and route-level versions) that must not match `Alpha rollout`; changed the percentage fixture default to valid boolean `false`; added page-size assertions `[200,200,200,200,200,50]`; table-driven mismatch checks now cover q, status, type and schemaId; `afterAll` runs all cleanup with `Promise.allSettled` and closes the client in `finally`; added run-command header comment; ledger table row reattached, Next de-duplicated, timestamp corrected, walk wording changed to list/count. Re-review pending.
   Review round 2 (2026-12-29): Standards CLEAN (all four P2s resolved; no new findings); Spec CLEAN (P1 and P2s resolved; remaining non-blocking P2: status/type/schema mismatch cases dropped q, confounding the fingerprint difference — fixed by keeping `q=walk_01` in those requests); DDD CLEAN 100/100 A (all prior P2s resolved, no blocker). Independent reviewers read-only and did not execute tests.
   Per-merge on `main` (`f153024f`): typecheck, contracts, lint, format and `test:db` all green (DB 3 pass, 0 fail, 85 expect; merged run 23.03s); plain no-DB run skips 3. Combined live walk pending.
- P2 item 4 re-review (2026-12-29): Standards CLEAN, Spec CLEAN, DDD CLEAN 100/100 A; all prior P1/P2s resolved, no new blocker; Spec's non-blocking P2 (q confounding status/type/schema mismatch cases) fixed by keeping q=walk_01 in those requests. Item 4 commit `cabb6d3b` rebased onto latest main and merged as `f153024f`; per-merge gates green.

## Blockers

- None.

## Resume here

> Items 1–4 are merged on `main` at `65738b15`, `735478db`, `4b6cb4fc` and `f153024f`, with per-merge gates green. Next: sync `lane/L149-flags-p2` to latest `main`, implement item 5 (narrow consumer-owned agent flag read port) in `C:\Workspace\noname-lane-L69`, then review/fix/merge and sync `main` before the combined walk. Live verification is deferred to one combined walk after all five items (plan: `docs/2026-12-29/WALK-FLAGS-P2-COMBINED.md`; pending, and the client `/login` 404/timeout must be resolved first). Do not stage other lanes' uncommitted files.
