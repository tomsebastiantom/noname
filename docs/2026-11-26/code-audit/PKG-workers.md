> **CLOSED AUDIT — deprecated 2026-12-04.** This document belongs to the code-quality audit programme, now closed.
> Do not pick work from it, do not reopen findings, and do not treat its status as current.
> Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.

---

# `@noname/workers` — audit

> **Scope:** 19 non-test source files, 1,380 lines under `packages/workers/src`; 12 test files, 1,191
> lines beside them; `wrangler.toml`, `package.json`, `.dev.vars.example`
> (`git ls-files packages/workers` filtered to `*.ts` / `*.test.ts`, counted with `Get-Content`).
> **Date:** 2026-11-26. **Status:** analysis only; no code changed.
> Read with: [rubric](01-SEVERITY-RUBRIC-AND-TAXONOMY.md) · [root causes](02-SYSTEMIC-ROOT-CAUSES.md)

## 1. Contract — what this package is for

The single Cloudflare Worker deployable (`wrangler.toml:1-2`) and the only public HTTP surface in front of
the API for a tenant storefront — so its contract is HTTP, not an import: nothing imports it, and it
depends on `@noname/auth`, `@noname/shared`, `@noname/documents` (`package.json:14-22`).

**Surface, in registration order, with no middleware layer anywhere:** `GET /health` (`index.ts:10`);
`GET /.well-known/jwks.json`, public by design with `max-age=300` (`index.ts:16-20`); `/api/*`
(`proxy.ts:119`); `GET /_assets/*` from R2 (`static.ts:7`); a final `GET *` storefront catch-all
(`storefront.ts:74`).

**Per-`/api` pipeline** — one handler, so "order" is statement order: classify
([`proxy.ts:123-133`](../../../packages/workers/src/routes/proxy.ts:123)) → authenticate via JWT/JWKS
([`auth.ts:47-79`](../../../packages/workers/src/auth.ts:47)) → resolve the org
([`resolve-proxy-org.ts:6-24`](../../../packages/workers/src/routes/resolve-proxy-org.ts:6)) → sign HMAC +
optional assertion ([`proxy.ts:194-204`](../../../packages/workers/src/routes/proxy.ts:194)) → one upstream
fetch ([`proxy.ts:303`](../../../packages/workers/src/routes/proxy.ts:303)) → copy status, body and headers
back verbatim ([`proxy.ts:304-308`](../../../packages/workers/src/routes/proxy.ts:304)).

**Origin calls per storefront request:** a human page load is **0** (one `R2.get`,
[`storefront.ts:127`](../../../packages/workers/src/routes/storefront.ts:127)); a bot page load is **1–2**
(schema + cold-slug resolve, [`storefront.ts:39`](../../../packages/workers/src/routes/storefront.ts:39),
[`resolve-slug.ts:24`](../../../packages/workers/src/resolve-slug.ts:24)); any `/api/*` is **1**, up to **3**
on a transport error for GET/HEAD ([`proxy.ts:40-53`](../../../packages/workers/src/routes/proxy.ts:40)).
Caching exists for exactly three KV keys — `slug:` (300 s, 60 s negative), `jwks:` (3,600 s),
`bot-schema:` (300 s) — plus an isolate-local `Map` ([`cache.ts:6`](../../../packages/workers/src/cache.ts:6),
[`resolve-slug.ts:7`](../../../packages/workers/src/resolve-slug.ts:7),
[`jwks-cache.ts:7`](../../../packages/workers/src/jwks-cache.ts:7),
[`storefront.ts:24`](../../../packages/workers/src/routes/storefront.ts:24)). **The Cache API is never used**
(`git grep 'caches\.\|waitUntil' packages/workers/src` → 0 hits), so there is no shared response cache and
no deferred write; every `/api` call fans out 1:1.

**Must never do:** be a second authorization authority, mint an org it did not verify, or hold a secret the
origin also accepts without a rotation path — `WRK-01`, `WRK-02`, `WRK-04` are three ways it does.

## 2. Findings

| ID | Sev | Class | Smell | Evidence | Root cause |
|---|---|---|---|---|---|
| `WRK-01` | S1 | SEC | Secret in history, never rotated | `docs/2026-07-13/AUTH.md:72,81,112`; `git show 147b900:packages/workers/.dev.vars` | LRC-1 |
| `WRK-02` | S1 | SEC | Trust ordering: caller picks the signed org | `resolve-proxy-org.ts:13-24`; `proxy.ts:179,194` | LRC-2 |
| `WRK-03` | S1 | SCALE | Cache key is attacker-controlled request text | `storefront.ts:24`; `cache.ts:6,39-41` | LRC-3 |
| `WRK-04` | S2 | SEC | Identity envelope has two versions, neither required | `hmac.ts:27-33`; `assertion.ts:27-35` | LRC-4 |
| `WRK-05` | S2 | AX | Four copies of "what this path is" | `public-routes.ts:8-49` + 3 more | LRC-5 |
| `WRK-06` | S2 | DX | Edge schema re-declared, `@noname/contracts` not imported | `storefront.ts:14-17`; `package.json:14-22` | LRC-6 |
| `WRK-07` | S2 | OPS | No origin-unavailable strategy; each route invents a fallback | `proxy.ts:309-313`; `storefront.ts:104-107` | LRC-7 |
| `WRK-08` | S3 | SCALE | Process-lifetime state built per request; no coalescing | `auth.ts:56`; `jwks-cache.ts:71`; `proxy.ts:40-53` | LRC-8 |
| `WRK-09` | S3 | SM | Vestigial surface after deletions | `renderer.ts:1-3`; `public-routes.ts:55-60` | LRC-9 |
| `WRK-10` | S3 | OPS | No request context to log against | 8 `console.*` sites, 0 request ids | LRC-10 |

## 3. Findings in detail

### `WRK-01` — The live edge secret is committed and was never rotated
- **Symptom:** anyone with read access to the repository can forge the `x-org-id` / `x-user-id` /
  `x-role` / `x-auth-hmac` quadruple that *is* the edge→origin identity boundary (`hmac.ts:27-33`).
- **Evidence:** the **tracked** `docs/2026-07-13/AUTH.md:72,81,112` still contains the literal value
  (`git show HEAD:docs/2026-07-13/AUTH.md` → occurrences at 72, 81, 112; working tree clean). The same
  value is in the untracked `packages/workers/.dev.vars:1` — byte-identical to the blob committed at
  `147b900:packages/workers/.dev.vars`, so **rotation never happened**. Current status of `.dev.vars`:
  added `147b900` (2026-07-18), deleted `dfa2fab` (2026-11-25), now ignored by `.gitignore:109`, with
  `.dev.vars.example` tracked. `git grep -l <value>` → exactly 1 tracked file.
- **Root cause:** LRC-1 — the secret's lifecycle has an *adoption* mechanism (a `.gitignore` line and an
  example file) but no *exposure* mechanism: nothing revokes a value that became public, and nothing can
  detect the next one.
- **Impact now:** the 2026-10-10 audit's "tracked in HEAD" is now **false for `.dev.vars`** but its
  "rotate now" conclusion is **still true** for the value itself, which remains in HEAD, in every clone,
  and in use.
- **Impact at 10×:** every new contributor, CI runner and fork is another holder; forged and genuine
  requests are indistinguishable.
- **Fix:** rotate `WORKER_SERVER_SECRET` in the edge and the origin in one deploy (it is read at
  `hmac.ts:28` and by the origin's org middleware); replace the literal in `AUTH.md` with a
  `<see secrets:sync>` placeholder; add a `gitleaks` history scan and a commit-time hook keyed to the
  known fingerprint, wired through the `secrets:check` design already written in
  `docs/2026-08-23/SHARED-SECRET-STRATEGY.md`.
- **OSS precedent:** gitleaks / GitHub push protection — the invariant is "a value that entered history
  is public; the gate belongs on the commit and on history, not on the current tree".
- **Effort / risk:** S / low; **Depends on:** `WRK-04`.
- **Do not:** delete the `AUTH.md` lines and declare it closed — the value is in history and still live.

### `WRK-02` — The org the edge signs is chosen by the caller, not by the verified token
- **Symptom:** the edge will sign an identity for **any tenant the caller names**, through three
  caller-controlled inputs, and it checks only that the tenant exists.
- **Evidence:** precedence is path slug → host label → JWT org → **raw `x-org-id` header**
  ([`resolve-proxy-org.ts:13-16,19-20,22,24`](../../../packages/workers/src/routes/resolve-proxy-org.ts:13)).
  The header is read straight off the inbound request ([`proxy.ts:179`](../../../packages/workers/src/routes/proxy.ts:179))
  and then signed ([`proxy.ts:194`](../../../packages/workers/src/routes/proxy.ts:194)). The path case: the
  path is entirely client-controlled, `siteIdFromPath` accepts any slug
  ([`site-id-from-path.ts:7-9`](../../../packages/workers/src/routes/site-id-from-path.ts:7)) and
  `resolveSiteId` proves only that the slug *exists* ([`resolve-slug.ts:12-18`](../../../packages/workers/src/resolve-slug.ts:12)).
  The team already treats a caller-chosen org as hostile in the body — `stripOrgFromPublicJsonBody`
  deletes `orgId` from the very same requests ([`strip-public-org.ts:20-50`](../../../packages/workers/src/routes/strip-public-org.ts:20)) —
  and the browser client *sends* `x-org-id` itself ([`browser-observability.ts:100`](../../../packages/client/src/platform/browser-observability.ts:100)).
  Public ingest routes that accept no credential: [`public-routes.ts:27-31`](../../../packages/workers/src/routes/public-routes.ts:27).
- **Root cause:** LRC-2 — trust is not a property of the input path. Four inputs of different provenance
  collapse into one precedence list, and the signing function receives a bare string, so it cannot tell
  a verified claim from a request header.
- **Impact now:** *static-only* for exploitability — the path is closed and reachable (anonymous request to
  `/api/analytics/track` or `/api/flags/evaluate` with `x-org-id: <victim>` and a Host whose first label does
  not resolve), but escalation depends on the origin preferring the edge org over the token org (see §6). An
  authenticated caller of tenant A on `/api/tenants/B/...` is signed as org B carrying A's `sub` and `roles`.
- **Impact at 10×:** every new tenant-scoped route inherits the ambiguity; a single origin-side precedence
  change turns a latent path into a cross-tenant write.
- **Fix:** return a discriminated `{ source: "path-slug" | "host" | "token"; orgId }`; require
  `source === "token"` whenever a user identity is present, allow only `host`/`path-slug` for anonymous lanes,
  and **delete `x-org-id` at ingress in an `app.use` so it is never an input**. Deleting the header branch
  removes the whole class; the path branch then still needs the explicit `source !== "token" ⇒ no roles` rule.
- **OSS precedent:** Istio `RequestAuthentication` + `AuthorizationPolicy` — principals come only from a
  verified JWT claim; client headers are never identity inputs, and forwarding headers are stripped.
- **Effort / risk:** M / med; **Depends on:** `WRK-05`.
- **Do not:** keep the list and "reject if the header is present" — the header must not be read.

### `WRK-03` — The bot-schema cache is keyed on arbitrary client text
- **Symptom:** any client can make the Worker allocate memory and perform a KV write per request, for as
  many distinct keys as it likes.
- **Evidence:** key = `` `bot-schema:${siteId.toLowerCase()}:${pathname.toLowerCase()}` ``
  ([`storefront.ts:24`](../../../packages/workers/src/routes/storefront.ts:24)) and it is written on every
  miss ([`storefront.ts:51`](../../../packages/workers/src/routes/storefront.ts:51)) to a module-scope
  `Map` with TTL-only eviction ([`cache.ts:6`](../../../packages/workers/src/cache.ts:6)) **and** to KV
  ([`cache.ts:39-41`](../../../packages/workers/src/cache.ts:39)). `pathname` is unbounded, so a bot
  user-agent (or a spoofed one) plus unique paths gives unbounded entries; no `waitUntil` defers the write,
  so the KV `put` is inline in the response path.
- **Root cause:** LRC-3 — the cache key is request text and the cache has no lifecycle: no key schema, no
  bound, no sweeper, no write budget.
- **Impact now:** `pathname` is also the *cache value selector*, so a path that is momentarily a 404
  caches a null layout for 300 s; the leaf harm is cost and cardinality, not value forgery.
- **Impact at 10×:** KV writes are quota-limited and billed; a trivial crawler can occupy the namespace
  and the isolate heap, and legitimately popular paths lose their cache to eviction pressure.
- **Fix:** cap the key space explicitly — normalize the path (no query, ≤ `MAX_PATH` bytes, reject `.`/`..`
  segments), skip caching for non-2xx or null layouts, hold the `Map` to an LRU of N entries with a sweep,
  and defer the KV write with `ctx.waitUntil`.
- **OSS precedent:** Fastly/Varnish cache-key objects — a key is composed from a declared schema, and
  variant explosion is treated as a cache-poisoning class rather than a tuning problem.
- **Effort / risk:** S / low; **Depends on:** —
- **Do not:** raise the TTL or add "only cache when `data.layout` is non-null" alone — the key is the bug.

### `WRK-04` — The strong identity lane is optional, so the weak one has no expiry
- **Symptom:** a captured edge header set authenticates forever, and a deployment can believe it is on
  the Ed25519 lane while it is not.
- **Evidence:** the HMAC payload is `${orgId}:${userId}:${role}` with no timestamp, nonce or audience
  ([`hmac.ts:27-33`](../../../packages/workers/src/hmac.ts:27)); stage 2 mints only when **all five** env
  values exist, otherwise `config()` returns `null` and the proxy silently falls back
  ([`assertion.ts:27-39`](../../../packages/workers/src/assertion.ts:27),
  [`proxy.ts:199`](../../../packages/workers/src/routes/proxy.ts:199)). Every `EDGE_ASSERTION_*` value in
  `wrangler.toml:19-24` is commented out, and the `Env` type marks the whole group optional
  ([`types.ts:24-28`](../../../packages/workers/src/types.ts:24)). Nothing logs or reports the lane.
- **Root cause:** LRC-4 — the identity contract has two versions and no required version; the stronger one
  is a config branch instead of a floor, so the weaker one never gets a removal date.
- **Impact now:** replay of a captured quadruple is limited only by TLS to that hop; there is no way to
  answer "is production minting assertions?" from the worker itself.
- **Impact at 10×:** more hops, more proxies, more places a header is logged.
- **Fix:** make `EDGE_ASSERTION_*` mandatory in production (`config()` throws at module load when
  `ENVIRONMENT === "production"`), report the lane from `/health`, drop the HMAC branch behind an explicit
  `EDGE_IDENTITY_LANE=hmac` dev var, and add `iat` to any surviving HMAC.
- **OSS precedent:** OAuth 2.0 / RFC 7519 — freshness (`exp`, `jti`) belongs in the credential, not in the
  transport; the verifier rejects, it does not choose a lane.
- **Effort / risk:** M / med; **Depends on:** `WRK-01` (rotate together).
- **Do not:** mint assertions but keep accepting HMAC "for compatibility" — that is the current state.

### `WRK-05` — "What this path is" is answered four times, by four regex tables
- **Symptom:** adding one tenant-scoped route requires edits in four files; missing one is silent.
- **Evidence:** `PUBLIC_ROUTES` — 24 entries ([`public-routes.ts:8-49`](../../../packages/workers/src/routes/public-routes.ts:8));
  `EDGE_SCHEMA_PATH` + `isResolveSlugPath` + `acceptsAnonymousCaller`
  ([`proxy.ts:23,56-58,77-80`](../../../packages/workers/src/routes/proxy.ts:23)); `siteIdFromPath`'s
  three hand-split shapes ([`site-id-from-path.ts:2-13`](../../../packages/workers/src/routes/site-id-from-path.ts:2));
  `STRIP_BODY_ORG_POST` + `STRIP_QUERY_ORG_GET`
  ([`strip-public-org.ts:3-10`](../../../packages/workers/src/routes/strip-public-org.ts:3)). Four tables,
  and Hono already parses the same paths.
- **Root cause:** LRC-5 — route identity is a string that each concern re-derives with its own regex;
  nothing binds the parsed parameter to the request.
- **Impact now:** a new path added to `PUBLIC_ROUTES` but not to `siteIdFromPath` resolves its org from
  Host/JWT instead of the path, and `shouldStripBodyOrg` then leaves a client `orgId` in the body.
- **Impact at 10×:** the tables diverge monotonically; the failure mode is an auth decision, not a 404.
- **Fix:** one route manifest `{method, pattern, public, optionalAuth, orgFrom, stripOrg, forwardSessionId}`
  exported as data; the proxy consumes it and Hono's `:siteId` param supplies the value. Delete all four
  tables and the `isPublicGet`/`isPublicPost` aliases.
- **OSS precedent:** Express/Koa routers — the path is parsed once and exposed as a typed `req.params`
  property; middleware reads it, it does not re-parse `req.url`.
- **Effort / risk:** M / med; **Depends on:** `WRK-02`.
- **Do not:** add a fifth table or a unit test that asserts the four agree.

### `WRK-06` — The package that serves the edge schema does not import its contract
- **Symptom:** the worker's idea of the response it proxies is a 2-field guess, so a contract change is
  invisible to it.
- **Evidence:** a local `interface EdgeSchemaPayload { layout?: Record<string, unknown> | null; templateName?: string }`
  ([`storefront.ts:14-17`](../../../packages/workers/src/routes/storefront.ts:14)) versus the real 13-field
  `edgeSchemaResponseSchema` ([`contracts/src/edge.ts:50-70`](../../../packages/contracts/src/edge.ts:50)).
  `@noname/contracts` is absent from `package.json:14-22`. That file's own header records what hand-written
  copies cost: "the response used to exist as two hand-written copies, one of which was applied with an
  unchecked `as` cast" ([`edge.ts:8-10`](../../../packages/contracts/src/edge.ts:8)).
- **Root cause:** LRC-6 — the edge is a transport consumer with no transport dependency.
- **Impact now:** `body.data as EdgeSchemaPayload` accepts any JSON; a field the bot renderer would need
  (`shell`, `requestContext`, `previewMode`) is simply not in scope here.
- **Impact at 10×:** every contract field addition is a two-place edit with no compiler help.
- **Fix:** add `@noname/contracts` to the workers deps and replace the cast with
  `edgeSchemaResponseSchema.safeParse(body.data)`; on failure, log and fall back (never render unvalidated).
- **OSS precedent:** tRPC / zod end-to-end — one schema is imported by both ends and parsed at the
  boundary, so a field cannot be "added on one side".
- **Effort / risk:** S / low; **Depends on:** —
- **Do not:** copy the 13 fields into a local interface — that recreates the file the contracts package
  exists to delete.

### `WRK-07` — There is no origin-unavailable strategy; each route improvises
- **Symptom:** an API outage degrades into four different observable behaviours, two of which are a 200.
- **Evidence:** every throw in the proxy becomes one string, `502 {"error":"Upstream unavailable"}`, with no
  distinction between origin-down, DNS, KV and bug ([`proxy.ts:309-313`](../../../packages/workers/src/routes/proxy.ts:309));
  a null bot schema silently returns the SPA shell with **200** and `max-age=60`
  ([`storefront.ts:104-107`](../../../packages/workers/src/routes/storefront.ts:104),
  [`storefront.ts:66`](../../../packages/workers/src/routes/storefront.ts:66)); the only *tenant-facing* 404
  the storefront route emits is a developer instruction ([`storefront.ts:94-97`](../../../packages/workers/src/routes/storefront.ts:94)),
  so an unresolvable *host* gets 200 + shell and a soft-404; `resolveSiteId` returns `null` for both
  "no such slug" and "origin 5xx" ([`resolve-slug.ts:28-46`](../../../packages/workers/src/resolve-slug.ts:28)).
  Two past incidents are recorded in comments (`resolve-slug.ts:29-32`, `:37-39`), which is the second
  occurrence that makes this S2.
- **Root cause:** LRC-7 — there is no origin-unavailable *type*; each route converts failure into whatever
  its return type allows, and `null` cannot carry a reason.
- **Impact now:** a crawler that hits a 30 s API restart indexes an empty shell; an operator sees 200s and a
  502 blob with no `Retry-After`.
- **Impact at 10×:** longer outage windows, more crawled soft-404s, no way to alert on "degraded" because
  degraded looks like success.
- **Fix:** one `EdgeUpstreamError { cause, attempted, status? }`; `resolveSiteId` returns
  `{kind:"resolved"|"missing"|"unavailable"}`; storefront returns `503` + `Retry-After: 30` for
  `unavailable` and a static 404 page for `missing`; the bot path may still stream the shell but with
  `503` and `no-store`.
- **OSS precedent:** nginx `proxy_next_upstream` + `proxy_intercept_errors` — failure policy is declared
  once for the upstream, not re-invented per route.
- **Effort / risk:** M / low; **Depends on:** `WRK-05`.
- **Do not:** add `Retry-After` to the existing 502 and stop — the 200-on-outage is the damaging half.

### `WRK-08` — Process-lifetime state is rebuilt per request, and nothing coalesces
- **Evidence:** `createCachedGetKey(env)` is constructed inside `tryParseJwt`, i.e. **per request**
  ([`auth.ts:56`](../../../packages/workers/src/auth.ts:56)), so `warmedIssuers` is born empty every time
  ([`jwks-cache.ts:71`](../../../packages/workers/src/jwks-cache.ts:71)) and `warmIssuer` re-fetches +
  re-imports the key set on every authenticated request (`:75-76`). GET/HEAD retry three times on a
  transport error ([`proxy.ts:40-53`](../../../packages/workers/src/routes/proxy.ts:40)), so the origin gets
  3× load exactly when it is failing. The bot response sets `Vary: User-Agent` with `max-age=300`
  ([`storefront.ts:117-118`](../../../packages/workers/src/routes/storefront.ts:117)), which makes one CDN
  variant per crawler UA string. There is no in-flight coalescing anywhere (0 hits for `waitUntil`).
- **Symptom:** authenticated traffic pays one KV read plus a JWKS import per request; a flaky origin is
  hit 3× with 3× latency; the bot page is effectively uncacheable despite its 300 s TTL.
- **Root cause:** LRC-8 — the boundary between "created once per isolate" and "created once per request" is
  not written down, so caches drift into request scope and per-request work drifts into the hot path.
- **Impact at 10×:** the edge multiplies origin load instead of absorbing it, which is the opposite of its
  reason to exist.
- **Fix:** hoist the JWKS resolver to a module singleton with a module-scope `warmedIssuers` LRU; add a
  single-flight `Map<key, Promise<Response>>` around the bot-schema fetch; replace `Vary: User-Agent` with
  a normalized `x-bot-class: seo|social|none` set by a tiny middleware; express retry as
  `{attempts, baseDelayMs, jitter}` data.
- **OSS precedent:** Go `singleflight` and Varnish cache-key objects — coalesce identical in-flight work
  and declare the key, rather than letting the request shape define it.
- **Effort / risk:** M / med; **Depends on:** `WRK-03`.
- **Do not:** raise the retry count or the TTL — both amplify the current behaviour.

### `WRK-09` — Deletions left their names behind
- **Evidence:** `renderer.ts` is a 3-line tombstone exporting nothing and imported by nothing
  ([`renderer.ts:1-3`](../../../packages/workers/src/renderer.ts:1); `git grep renderer` → a test title and a
  comment only); `isPublicGet` and `isPublicPost` are two identical aliases of `routeIsPublic` with zero
  callers ([`public-routes.ts:55-60`](../../../packages/workers/src/routes/public-routes.ts:55));
  `storefront.ts:110-111` sets cache headers on the context and then returns a raw `Response` at `:114`
  whose headers win, so those two lines are dead; `DEFAULT_CACHE_TTL` and `MISS_CACHE_TTL` are both `60`
  ([`cache.ts:3-4`](../../../packages/workers/src/cache.ts:3)), so a "miss policy" constant exists with no
  policy behind it; `storeSlugFromHost` is re-exported from `resolve-slug.ts:9` while callers import it
  from `@noname/shared` directly.
- **Root cause:** LRC-9 — a removed capability does not remove its module, constant or alias, so the file
  tree over-reports what the edge does.
- **Impact now:** a reader looks for a personalization seam that was deleted (`renderer.ts:1-2`) and for a
  cache policy that is two equal numbers.
- **Fix:** delete `renderer.ts`, the two aliases, the dead header writes and the redundant re-export; make
  the miss TTL deliberately different (or delete the constant).
- **OSS precedent:** knip / `noUnusedExports` — dead surface is detected mechanically, not by review.
- **Effort / risk:** S / low; **Depends on:** —

### `WRK-10` — The edge cannot describe its own requests
- **Evidence:** 8 `console.*` call sites across `src/` and **no** structured field, request id or span
  (`git grep -c 'console\.'` → 8; 0 hits for `waitUntil`; `traceparent` is forwarded at
  [`proxy.ts:226-229`](../../../packages/workers/src/routes/proxy.ts:226) but nothing emits a span).
  `/health` returns a constant `{status:"ok",version:"0.0.1"}`
  ([`index.ts:10`](../../../packages/workers/src/index.ts:10)) — no identity lane, no build id.
- **Root cause:** LRC-10 — there is no request-lifecycle object to attach `requestId`, `siteId`,
  `orgSource` and `lane` to, so every log site re-invents its message and forgets the context.
- **Impact now:** an incident ("the edge 502'd for 40 s") cannot be tied to a tenant, a path or a lane
  from the edge's own output; `/health` cannot answer "which identity lane is live?" (`WRK-04`).
- **Fix:** one `withRequestContext` wrapper that stamps a request id (accepting inbound `traceparent`),
  `siteId`, `orgIdSource` and lane, emitting one structured line per request and one span when a trace is
  present; `/health` reports lane + build id.
- **OSS precedent:** OpenTelemetry server spans — one trace id crosses the edge hop and every log line
  carries it.
- **Effort / risk:** S-M / low; **Depends on:** `WRK-02`, `WRK-04`.

## 4. What is already right (protect it)

- **Cookie least privilege** — a 1-name allowlist instead of blanket forwarding ([`cookie-forward.ts:10,13-24`](../../../packages/workers/src/routes/cookie-forward.ts:10)).
- **Headers are constructed, never copied** — the upstream request is built field by field ([`proxy.ts:211-271`](../../../packages/workers/src/routes/proxy.ts:211)); `x-client-address` comes only from platform source headers (`:267-271`), timezone only from `cf.timezone` (`:278-279`).
- **`redirect: "manual"`** with the reason recorded ([`proxy.ts:284-287`](../../../packages/workers/src/routes/proxy.ts:284)).
- **Negative caching only on a definitive 404**, with the incident that taught it ([`resolve-slug.ts:36-46`](../../../packages/workers/src/resolve-slug.ts:36)).
- **WS passthrough with its own header allowlist** ([`proxy-websocket.ts:3-10`](../../../packages/workers/src/routes/proxy-websocket.ts:3)).
- **Test mass where it matters** — 12 files / 1,191 lines, including `proxy.test.ts` (328) and identity tests; this package is better tested than most in the repo.
- **`/.well-known/jwks.json`** is public, `max-age=300`, and returns 404 when unconfigured ([`index.ts:16-20`](../../../packages/workers/src/index.ts:16)).

## 5. Enforcement (make it stay fixed)

1. **Secret gate** — `scripts/secrets-check.mjs` (from `SHARED-SECRET-STRATEGY.md`) in CI: `git ls-files | grep -E '\.dev\.vars$'` must be empty **and** a `gitleaks` history scan must exit 0, so a new committed value fails the build rather than a review.
2. **Trust-ordering test** — extend `packages/workers/src/routes/resolve-proxy-org.test.ts` with one table-driven case per input source, asserting that `x-org-id` yields `source: "header"` and that the proxy refuses to sign when `source === "header"`.
3. **Contract test** — `storefront.ts` parses with `edgeSchemaResponseSchema`; the import itself is the enforcement (removing `@noname/contracts` stops compiling).
4. **Lane assertion** — a smoke test that `GET /health` returns an `identityLane` field, so `WRK-04` cannot regress to silence.

## 6. Not verified

1. **Whether `WRK-02` escalates** depends on the origin: does `@noname/server` prefer the edge-supplied org/assertion over the token's own claim? No origin file was read for this document, so the finding is `static-only` until that one check — read the origin's org/assertion middleware.
2. **`WRK-03` cost impact** is not measured — no load test with distinct bot paths was run; KV quota behaviour is inferred from the code.
3. **Cloudflare's own cache layer** — whether the `Vary: User-Agent` bot response is cached at the zone edge depends on zone cache rules that are not in this repository.
4. **Whether the leaked value was ever used in CI or a public environment** — only git objects and the two files were checked; CI secret stores, forks and package registries were not.
5. **Production secret set** — only `wrangler.toml`'s `[vars]`/`[env.production]` blocks were read; `wrangler secret list` is not visible from the checkout, so "production is HMAC-only" is inferred from the commented-out block at `wrangler.toml:19-24`.
