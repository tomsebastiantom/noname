# W-AVATAR — live walk (2026-12-10)

**Head:** `5776d0c6` (`l60-merged`) · **Stack:** API `:3100`, edge `:8787`, client `:5173`; Postgres/Redis reached
through fresh local forwards (`:30434`, `:30382`) because the default WSL relays were resetting. ZITADEL `:8080`,
S3 `:30900`, ClickHouse `:30124`.
**UI gate:** `node scripts/verify-ui.mjs` → **6/6**, exit 0.

## Upload → show

Admin → My account → **Upload photo** with a real 64×64 PNG (file input, no signed URL). The API returns
`201 {avatarUrl:"/api/auth/yogastore/users/<id>/avatar?v=<version>", version}`; the page shows
“Profile photo updated.”, renders `<img data-avatar src="blob:…">`, and the `ZA` initials disappear. Replacing it
with a second PNG updates the version; the old `?v=2c9c…` URL returns **404** (old object swept). **PASS.**

## Team mode (default)

- `GET <avatar>?v=<version>` with the admin session → **200 `image/webp`**,
  `Cache-Control: private, max-age=300`, `ETag`, `x-content-type-options: nosniff`.
- Same URL with no cookie/token → **401** with `Cache-Control: private, max-age=300`.

**PASS** — the read route is the authority; the object is not public.

## Public mode → switch back

Auth settings → Profile photos → **Public: anyone can fetch a profile photo** → Save. With no cookie/token:

- `GET` → **200 `image/webp`**, `Cache-Control: public, max-age=300, s-maxage=300`, same `ETag`, `nosniff`.

Switch back to **team** → Save; the same anonymous URL → **401** again. **PASS** — no bucket promotion; the policy
is route-level and takes effect immediately.

## Remove → initials

**Remove photo** → the page shows `ZA` and **Upload photo**; `/session` has `avatarUrl:null`; the removed
`?v=c290…` URL returns **404**. **PASS.**

## Refusals

| Input | Result |
|---|---|
| SVG (`image/svg+xml`) | **415** `AVATAR_UNSUPPORTED_TYPE` |
| 6 MB PNG through the edge | **413** `AVATAR_TOO_LARGE` before origin |

## Audit (Postgres `evidence_audit_events`)

| action | actorType | subjectType | before → after |
|---|---|---|---|
| `auth.user.avatar_updated` | user | user | version 2c9c… |
| `auth.user.avatar_updated` | user | user | version c290… |
| `auth.avatar_visibility_changed` | user | tenant | team → public |
| `auth.avatar_visibility_changed` | user | tenant | public → team |
| `auth.user.avatar_removed` | user | user | avatarVersion c290… |

**PASS** — profile actions are `user`/`user`; the tenant privacy flip is a `tenant` subject; actor is the admin.

## Not proved live

- **Customer upload 403.** No seeded customer account; the staff-roster rule and customer refusal are covered by
  the L60 route tests.
- **Cross-tenant/foreign-user 404** and **304 `If-None-Match`** were exercised by tests, not this walk.
- **Public cache deletion latency.** Public objects can be cached up to 5 minutes after a delete/switch; the walk
  switched back to team and saw the origin 401, not an expired CDN entry.
- **Deactivation byte cleanup** is a recorded residual (L60 row 8); deactivating a user does not remove avatar
  bytes yet.

**Evidence:** browser text/state, `avatar-*.json`/`*.webp`/headers and `session-*.json` under
`.dsh/scratch/2026-12-09-admin-access/`, `verify-ui-l60.log`, and the audit query above.
