# RFC — avatar storage and delivery (L60)

**Status:** accepted; L60 shipped, H1 hardening accepted 2026-12-10 (local pointer projection, session/read decoupling,
anonymous read limiter, deactivation cleanup).
**Date:** 2026-12-09 · **H1:** 2026-12-10 · **Run:** `2026-12-09-admin-access` · **Depends on:** L57 (session identity), L59 (account UI)
**Out of scope:** a separate public bucket/CDN, per-user visibility, role-based visibility, image moderation,
hard user deletion, Gravatar. A tenant-level **public mode** is in scope (D11–D13) and is served by the same
route, not by promoting objects.

## 1. Context

L59 ships the account page with an **initials** avatar and no upload. The next step is a real profile picture.
The repository already has an R2 asset pipeline, but it belongs to the documents domain:
`POST /api/documents/assets/upload` requires `content:draft_write`, creates a **document row of type
`"asset"`**, and inherits draft/publish semantics. Reusing it for avatars would couple profile images to
content permissions, show them in Content assets, and make “public” a side effect of publishing.

This RFC defines a dedicated avatar path that reuses the **storage primitive** (R2) but none of the
document-asset policy.

## 2. Goals

- A staff member can upload, replace and remove their own avatar.
- A **tenant admin** can choose the visibility: **team** (default) or **public**.
- Avatars are **private by default**: readable only by authenticated members of the same store.
- The avatar URL is **stable** (does not expire), and is not a signed capability.
- Replacing or deleting a user removes the old bytes deterministically.
- No new identity model, no migration, no new broad permission.
- One resolver so the account page, nav and team list cannot disagree.

## 3. Non-goals

- A separate public bucket, CDN promotion, or edge purge (public mode is route-level in v1; a CDN can be
  layered in front later without changing the URL).
- Per-user or role-based visibility (one tenant-level policy in v1).
- Gravatar or any third-party avatar lookup.
- Admin editing another user’s avatar in v1 (the route shape allows it later with `auth:manage`).
- Content moderation, face detection, or image recognition.
- Hard delete of the ZITADEL account (C2, deferred).

## 4. Decisions

| # | Decision | Rationale |
|---|---|---|
| D1 | **Private R2 bucket**, prefix `avatars/v1/<orgId>/<userId>/<version>` | Same proven storage, no public exposure; per-user versioning makes deletion deterministic (unlike content-addressed document keys) |
| D2 | **`AvatarStorage` port** in the auth domain; R2 adapter in composition | Auth must not import the documents domain; the port keeps the boundary and is testable |
| D3 | **Self-only upload** `POST /api/auth/:orgId/me/avatar` | Target derives from the verified session; no IDOR. Staff-only check; admin path is a later addition |
| D4 | **Stable authenticated read** `GET /api/auth/:orgId/users/:userId/avatar?v=<version>` | The URL never expires; the route checks session + tenant and then streams or 302s to a short-lived presigned URL |
| D5 | **Pointer in the local projection** `auth_avatar_pointers(org_id, user_id, version, object_key, updated_at)`; ZITADEL metadata (`avatarKey`, `avatarVersion`) is a **best-effort write-through mirror** (H1) | A read model with one indexed row is the authority; the IdP is not on the delivery path. The metadata endpoints are still written for portability/rollback, and a failed mirror is recorded, not surfaced. The pointer is still not a secret store: it is a key and a random version, never a signed URL or bytes. |
| D6 | **`GET /api/auth/:orgId/me/avatar` returns the caller's `{avatarUrl, version}`** (H1). `/session` carries **no** avatar fields | The account page is the only surface that needs the pointer, and `/session` is read by every admin page. Moving the pointer to its own self resource means a profile-photo outage cannot fail a session; `/session` stays identity + authority. `avatarVisibility` remains on `/session` because it is a free config fact (`loadAuth` already runs for `requireMfaForAdmin`). |
| D7 | **Replace = new version + delete old**; delete/deactivate = delete all versions | Bounded orphans; GDPR-reasonable |
| D8 | **Re-encode and validate** on upload: JPEG/PNG/WebP, ≤5 MB, ≤4096 px, no SVG/GIF, strip EXIF | Untrusted input; avoids decompression bombs, polyglots and metadata leaks |
| D9 | **Initials fallback**; optional OIDC `picture` **off by default**; no Gravatar | Works without upload; no third-party request by default |
| D10 | **Cache split**: team mode `private, max-age=300`; public mode `public, max-age=300, s-maxage=300` (no `immutable`), `ETag`/`Last-Modified` | Caching without leaking team avatars; public avatars can be deleted within the TTL |
| D11 | **Tenant policy `avatarVisibility: "team" \| "public"`**, default `"team"` | The tenant admin controls exposure; staff photos stay private unless explicitly made public |
| D12 | **Public mode is route-level**, not a public bucket: the same `GET /avatar` route serves without auth and with a public cache; no `promote()` | One storage path and one deletion path; a CDN can be layered in front later without changing the URL |
| D13 | **Admin-only setting** in Auth settings, with a warning and an audit entry | Visibility is a tenant-wide privacy decision, not a self-service profile toggle |
| D14 | **Local projection is the read model** (H1) | One Postgres row per `(org, user)` is available during an IdP incident; two ZITADEL metadata searches per request were the root cause of the session coupling. OSS precedent: Mattermost/Zulip keep avatar metadata in their own store and treat the IdP as an attribute, not a media authority. |
| D15 | **Writes are bytes → local pointer → best-effort mirror**, then delete the old object | The authoritative row must never name an object that does not exist. A mirror failure is logged; failing the user action would make a portability nicety an availability dependency. Replace deletes the old object only after the pointer moved; remove clears the pointer before the sweep. |
| D16 | **Deactivation removes the avatar best-effort** after the IdP state commits, audited `auth.user.avatar_removed` with `reason: "deactivated"` | A deactivated person must not keep a fetchable photo, especially in a public tenant, and the deactivation must not fail because storage is down. |
| D17 | **Anonymous public reads are rate-limited per client address** (`x-client-address`, then `x-forwarded-for`), fail-open, 429 + `Retry-After` | The upload limiter is per person; an anonymous read has no person. The edge overwrites `x-client-address`, so a caller can only spoof their own bucket; a Redis outage must not make public avatars unreadable. |

## 5. Architecture

```
POST /api/auth/:org/me/avatar
  → require authenticated staff session
  → validate + re-encode (sharp)
  → AvatarStorage.put(org, userId, bytes) → { key, version }
  → auth_avatar_pointers upsert (org, userId, version, objectKey)   ← authoritative (H1)
  → ZITADEL metadata write-through (best effort; failure logged)
  → delete the previous version (after the pointer moved)
  → return { avatarUrl: "/api/auth/:org/users/:id/avatar?v=version", version }

GET /api/auth/:org/me/avatar                                ← account page (H1)
  → require authenticated caller in :org
  → read auth_avatar_pointers(org, caller)
  → return { avatarUrl: ".../users/:id/avatar?v=version", version } or { null, null }

GET /api/auth/:org/users/:id/avatar?v=version
  → read tenant avatarVisibility
  → team: require authenticated session in :org (acting org); refusals cached private
  → public: no auth; anonymous reads charged to the forwarded client address
  → read auth_avatar_pointers(org, id)                       ← no ZITADEL metadata, no roster read (H1)
  → stream private bytes (no 302)
  → team: Cache-Control: private, max-age=300
  → public: Cache-Control: public, max-age=300, s-maxage=300
  → ETag = version; stale ?v= → 404
```

`AvatarStorage` (auth port) is unchanged: `put`/`get`/`delete`/`deleteAllForUser`. The pointer port is
`AvatarPointerStore` (`get`/`upsert`/`delete`/`deleteByUser`) over the private projection; the R2 adapter still uses
the **private** bucket only, calls no `promote()` and creates no document row.

## 6. API contract

| Method | Path | Behaviour |
|---|---|---|
| `POST` | `/api/auth/:org/me/avatar` | multipart `file`; 200/201 `{ avatarUrl, version }`; 400/413/415/429 |
| `DELETE` | `/api/auth/:org/me/avatar` | 204; clears the local pointer + mirror; deletes all versions |
| `GET` | `/api/auth/:org/me/avatar` | 200 `{ avatarUrl, version }` or `{ avatarUrl: null, version: null }` (self only, H1) |
| `GET` | `/api/auth/:org/users/:userId/avatar?v=` | 200 image or 302; team mode 401/403/404 with `private` cache; public mode 200 with `public` cache; anonymous public reads may be 429 + `Retry-After` |
| `GET` | `/api/auth/:org/session` | identity + authority only; **no** `avatarUrl`/`avatarVersion` (H1); `avatarVisibility` remains |

Errors use the existing envelope. A missing avatar is 404, not a generated placeholder; the client renders
initials when `avatarUrl` is null.

## 7. Security and privacy controls

| Risk | Control |
|---|---|
| IDOR / self-only bypass | Target from session; ignore body userId; admin path (future) needs `auth:manage` |
| Cross-tenant read | `:org` and target user’s org must match; storage key includes org; 404 on mismatch |
| Public exposure | Private bucket; no `promote`; public mode is an explicit tenant setting, not a bucket policy; warning + audit when enabled; switch back to team takes effect immediately for uncached requests |
| Signed-URL leakage | Never put a signed URL in `/session`, metadata or logs; mint per read, short TTL |
| IdP outage takes down profile reads (fixed H1) | The pointer is the local `auth_avatar_pointers` row; `/session` and the image route do not read ZITADEL. Metadata is a best-effort mirror |
| Local projection drift | The row is written by the only upload path; a key that does not match `avatarObjectKey(org,user,version)` is treated as dangling and recorded. A future reconciliation job can heal from the mirror (the read function is retained) |
| Malicious image | Allowlist; size/pixel caps; re-encode; reject SVG/GIF; `nosniff`; rate limit |
| EXIF / PII | Strip metadata during re-encode; serve processed bytes |
| Enumeration | Random `version`; consistent 404; per-person upload limit; per-client-address anonymous read limit (H1, 429 + `Retry-After`, fail-open); public mode still resolves `:org` and the user |
| CSRF | SameSite session + CSRF token/custom header on the upload route |
| Abuse / storage DoS | Per-user rate limit + quota; staff-only |
| Orphans | Per-user versioned key; delete old on replace; delete all on the remove route and on successful deactivation (H1) |
| Audit | Record actor, target, key/version, result; deactivation removal carries `reason: "deactivated"` |

## 8. Alternatives considered

| Option | Why rejected |
|---|---|
| Reuse `POST /api/documents/assets/upload` | Requires `content:draft_write`; creates document rows; appears in Content assets; draft/publish semantics; auth→documents coupling |
| Public bucket + CDN (v1) | Puts staff photos on a public, immutable cache; deletion needs a purge; two storage paths. Deferred: route-level public mode gives public URLs now and a CDN can be layered in front later without changing the URL |
| New `user_profiles` table (identity) | Rejected: it would duplicate identity and need syncing. The **narrow pointer projection** (`auth_avatar_pointers`, two ids + a key + a version) is not an identity table: it is the read model for one fact the IdP is too slow/too unavailable to answer per request (H1). |
| Metadata-only pointer (L60 shape) | Rejected by H1: two ZITADEL searches per `/session` and per image made a profile-photo outage a 503 on every admin page and put IdP latency in the hot path. The metadata mirror is retained for portability. |
| Initials only | Ships now as the fallback, but does not satisfy “profile picture” |
| Gravatar / OIDC-only | Third-party request / no control; keep OIDC optional and off by default |

## 9. OSS precedent

- **Mattermost** — profile image endpoint requires a logged-in session; supports cache-busting on change.
- **Matrix/Synapse** — authenticated media (MSC3916): URL obscurity is explicitly insufficient; random
  `media_id`; deletion/GDPR are motivations.
- **Zulip / Discourse** — avatars are public by design and live in a **separate** avatar bucket/class; they
  demonstrate the public mode, but not the tenant policy.
- **Discord** — public CDN avatars; public is the product default, not a tenant privacy control.
- **GitLab** — Gravatar by default but explicitly disable-able for privacy; supports an opt-out rather than
  implicit third-party calls.
- **Mattermost / Zulip** — own the avatar record in their database (and Mattermost caches the image endpoint with
  an ETag); the IdP is an identity attribute, not the media authority. H1 adopts that shape for the pointer.
- This RFC’s contribution: **one storage path with a tenant-level visibility policy**, so the same code can be
  team-only or public without promoting objects, plus a local pointer projection so media availability is not
  identity availability.

## 10. Rollout

1. L59 merges with initials only.
2. L60 (single lane): `AvatarStorage` port + R2 adapter + upload/read/delete routes + `/session` field + account
   UI upload control + **tenant `avatarVisibility` setting** (Auth settings, default `team`) + tests.
3. No separate public-delivery lane: public mode is the same route with the policy branch; a CDN can be layered
   in front later.
4. **H1 (2026-12-10, same wave):** the pointer moved to `auth_avatar_pointers`; `/session` dropped the avatar pair;
   `GET /me/avatar` added; the image route dropped the metadata and roster reads; anonymous public reads gained a
   per-address limiter; deactivation removes the avatar best-effort. Migration `0061_h1_auth_avatar_pointers.sql`.
5. **H1 backfill (one-shot, after `db:migrate`):** the pre-H1 pointers live only in ZITADEL metadata, so a migrated
   tenant renders initials until the mirror is copied. Run the dry run, inspect the counts, then apply:
   `pnpm --filter @noname/server backfill:avatar-pointers` (default dry-run; `-- --org <id> --limit N --offset M` for a
   resumable subset; `-- --all-members` to include ex-staff; `-- --apply`; `-- --strict` to fail on a corrupt mirror).
   It copies `ACTIVE`/`LOCKED`/`SUSPENDED` accounts, skips `INACTIVE` (a deactivated pre-H1 account still 404s), skips
   `DELETED`/`INITIAL`/unknown, validates every key, uses insert-if-absent, and prints `TRUNCATED` plus the next offset
   when `--limit` slices a tenant.
6. Live walk: team mode → upload → replace → delete; public mode → anonymous read 200; switch back to team →
   anonymous 401; another org 404; old version 404; a pre-H1 **active/locked/suspended** avatar still renders after the
   backfill, a pre-H1 **deactivated** avatar still 404s, and the backfill reports `truncatedOrgs 0` (or the offset
   re-runs complete).

## 11. Acceptance

- [ ] A staff user uploads a JPEG/PNG/WebP; the account page shows it after reload.
- [ ] Team mode: anonymous and other-org requests get 401/404; response is `private`.
- [ ] Public mode: anonymous read is 200 with `public` cache; switch to team makes new anonymous requests 401.
- [ ] Replacing the avatar deletes the previous object; delete removes all versions.
- [ ] Oversized, wrong-type and SVG uploads are refused with a typed error.
- [ ] Initials render when no avatar exists; no Gravatar request is made.
- [ ] **H1:** a ZITADEL metadata outage does not fail `/session` or an avatar read (the local row answers).
- [ ] **H1:** `GET /me/avatar` returns the caller's pointer or a nullable pair; the session DTO has no avatar fields.
- [ ] **H1:** deactivation removes the pointer and bytes best-effort and audits `auth.user.avatar_removed` with
      `reason: "deactivated"`; a cleanup failure does not fail the deactivation.
- [ ] **H1:** anonymous public reads over the per-address limit answer 429 with `Retry-After`; a Redis outage does
      not make them unreadable (fail-open).
- [ ] `pnpm verify`, `pnpm -r build`, `verify-ui` 6/6 and the L60/H1 walk pass.

## 12. Open questions

- Staff-only upload, or any authenticated customer? (Recommendation: staff-only for v1.)
- Should an admin be able to set another user’s avatar? (Recommendation: later, `auth:manage`.)
- Where the tenant toggle lives: Auth settings (recommended, admin-only) vs a dedicated Avatars section.
- Public cache TTL: 300 s is the default; a CDN later can extend it, but deletion then needs a purge.
- Per-user/role-based visibility: out of scope; a tenant toggle is v1.
- ZITADEL metadata value limit for the key/version pair — no longer on the delivery path (H1): the mirror stores a
  short key and version, and a write-through failure is recorded rather than served.

## 13. H1 hardening (2026-12-10)

The L60 pointer lived only in ZITADEL metadata. That made media part of identity availability:

1. `/session` performed two metadata searches per request and propagated a failure as 503, so a profile-photo
   outage took down every admin page.
2. The avatar GET repeated the metadata read and, in team mode, a target-roster (project-authorization) read per
   image; anonymous public reads reached the origin with no limiter.
3. Deactivation left the pointer and bytes behind — a deactivated person's photo stayed fetchable in a public
   tenant.
4. The pointer's source of truth was external, so the delivery path depended on an external aggregate it did not
   own.

H1 moves the pointer into `auth_avatar_pointers` (migration `0061_h1_auth_avatar_pointers.sql`) and makes that row
the authority. The write order is **bytes → local pointer → best-effort metadata mirror → delete old object**;
remove clears the local row, then the mirror, then sweeps. Reads resolve the local row and the tenant policy only.
`/session` no longer carries `avatarUrl`/`avatarVersion`; the account page reads `GET /me/avatar`. Deactivation
removes the avatar after the IdP state is committed, best-effort and audited with `reason: "deactivated"`.
Anonymous public reads are charged to the address the edge forwards (`x-client-address`, then `cf-connecting-ip`,
then `x-forwarded-for`) through the existing Redis counter; the limiter fails open and answers 429 + `Retry-After`.

### H1 round 2 (review fixes, 2026-12-10)

- **Backfill.** Pre-H1 pointers live only in the metadata mirror. A one-shot script
  (`packages/server/scripts/backfill-avatar-pointers.mts`, `pnpm --filter @noname/server backfill:avatar-pointers`)
  enumerates each tenant's staff roster, reads the mirror, validates the key against
  `avatarObjectKey(org,user,version)`, and upserts the local row. It is dry-run by default, has `--org`/`--limit`,
  skips an existing row, and is idempotent. Run it after `db:migrate` and before the walk ("a pre-H1 avatar still
  renders"). It was not run in the lane (no live stack).
- **Key validation on every delete.** Replace and remove recompute the expected key and delete only a pointer that
  still names this org/user/version. A mismatch is recorded as
  `noname_swallowed_total{site="auth.avatar-pointer-mismatch"}` and a malformed version as
  `…{site="auth.avatar-pointer-version"}` — one site per reason, not two names for one event — and both are skipped;
  the read path answers 404 (a recorded dangling pointer) instead of leaking a 400 from `avatarObjectKey`. The prefix
  sweep still collects orphans.
- **Inactive accounts cannot write.** The self upload re-reads the caller's ZITADEL state **inside the deactivation's
  cross-replica org lock** and refuses a non-ACTIVE account with 403 `AVATAR_ACCOUNT_INACTIVE`. A deactivation that
  commits first makes a waiting upload refuse; an upload that commits first is swept by the deactivation cleanup.
- **Limiter.** It is charged **before** the tenant visibility/settings read; it is scoped by `orgId` and keyed by the
  per-tenant `hashClientAddress` (raw address never written); every read that is not a **same-org** authenticated
  caller is charged, including a valid token from another tenant and an invalid token (no header bypass). A missing
  address still has no bucket (fail-open). The edge maps `cf-connecting-ip` to `x-client-address`; the origin also
  reads `cf-connecting-ip` directly.
- **Client.** The self-avatar read is a three-state `unknown | none | value`: an initial read failure shows an
  unavailable notice and a retry, never an "Upload photo" control; a refresh failure keeps the last known image and
  flags it unavailable; the upload response updates the preview immediately.

### H1 round 3 (review fixes, 2026-12-10)

- **Backfill cannot resurrect a deactivated account.** Only `USER_STATE_ACTIVE` members are copied. A deactivated
  account keeps its metadata and bytes after L60, so copying its pointer would make the photo fetchable again
  (anonymously in a public tenant) with no cleanup/audit. `DELETED` is treated as absent; `LOCKED`/`SUSPENDED`/
  `INITIAL`/unknown are skipped and counted (`skippedInactive`, `skippedOther`). The walk now asserts **“a pre-H1
  active avatar renders; a pre-H1 deactivated avatar still 404s”**.
- **Ex-staff.** Current staff are enumerated by default; `--all-members` includes every org member (bounded by
  `--limit`), so an avatar uploaded before a role removal is not silently lost. The default limitation is stated in
  the script sum-up.
- **CLI safety.** `--org` without a value exits 2 (never “all tenants”); malformed/zero `--limit` exits 2; the script
  reports roster total vs selected and prints `TRUNCATED` when `--limit` slices a tenant.
- **Backfill atomicity.** `--apply` uses `insertIfAbsent` (`INSERT … ON CONFLICT DO NOTHING`), so a concurrent upload's
  newer version is never reverted. The pure decisions (parser, key validation, state filter, skip-existing) live in
  `src/domains/auth/avatar-backfill.ts` with unit tests; the script is a thin shell.
- **One pooled connection.** The self upload's `withOrgLock` now hands its transaction-bound `avatarPointers` store to
  `uploadAvatar`, so the replace read and the pointer upsert use the connection the lock holds. Previously the pointer
  store borrowed a second pool connection and 10 concurrent uploads could deadlock. The lock still spans sharp/R2/one
  IdP state read (recorded below); the second connection is gone.
- **Unknown state is not inactive.** `getTeamUserState` returns `{resolved, state}`; a missing/omitted state answers
  503 `AVATAR_ACCOUNT_STATE_UNKNOWN`, not a misleading 403. Non-active states are denied; a missing user is
  `resolved: false`.
- **Index.** Migration `0062_h1_avatar_pointer_user_index.sql` adds `auth_avatar_pointers_user_id_idx` for the
  cross-tenant `deleteByUser(userId)` read (the `(org_id,user_id)` primary key cannot serve it).
- **Audit vs cleanup metric.** A deactivation cleanup failure records `auth.user.avatar-cleanup-on-deactivate`; a
  failure writing only the supplementary `avatar_removed` row records `auth.user.avatar-audit-on-deactivate`, so the
  two are not confused.

### H1 round 4 (ordering + backfill paging, 2026-12-10)

- **Committed order.** `uploadAvatar` now returns `{ stored, previous }` and does **not** write the mirror or delete the
  old object. The route calls `finalizeAvatarUpload` only after `withOrgLock` resolves (the pointer transaction
  commits), so the order is bytes → pointer commit → mirror → delete previous. A commit failure calls
  `discardAvatarUpload` (new bytes only); the old row still names bytes that were never deleted and the mirror was not
  written. Doing the delete inside the lock used to roll the row back to an object already gone.
- **Backfill paging.** `--offset` pages each tenant; `TRUNCATED` prints the next offset; `--all-members` without an
  explicit `--limit` is unbounded so ex-staff are not stranded. `--strict` exits 1 on a mismatched/malformed mirror;
  truncation itself still exits 0 and the walk asserts `truncatedOrgs 0` or completes the re-runs.
- **State policy correction.** Only `INACTIVE` is skipped as an offboarding resurrect risk; `LOCKED` and `SUSPENDED`
  staff are copied (they can return and own a legitimate pre-H1 avatar), `DELETED`/`INITIAL`/unknown are `skip-other`.
- **Scripts typechecked.** `packages/server/tsconfig.json` includes the `scripts` directory, so the backfill shell is
  actually typechecked (two pre-existing `.mts` errors were fixed); its decisions remain unit-tested.
- **Migration gate override.** `--block-unsafe` exits 1 for `0062` (non-concurrent `CREATE INDEX`). This is an explicit
  override: the table is created empty by `0061` in the same deploy, and the migrator runs inside a transaction where
  `CONCURRENTLY` is unusable. The gate record is the report (0 destructive, 1 unsafe disclosed).
- **Recorded races.** `insertIfAbsent` protects concurrent uploads but not removes: a remove that clears the
  pointer/bytes before the insert can leave a dangling row (404 recorded, never a stale photo). Offboarding/suspended
  tenants are enumerated by design (excluding deleted/platform), so pausing a tenant does not silently strip photos.

**Remaining constraints (recorded, not hidden):**
- **Audit is after the write.** Lifecycle rows (including the new deactivation removal) are written outside the org
  lock after the change; a sink failure can return 503 with the change applied. Same shape as L57/L60; an outbox is
  the eventual fix.
- **CDN / public cache deletion latency.** Public reads are `public, max-age=300, s-maxage=300`; a delete or a
  switch back to `team` is immediate for uncached requests, but a shared cache can serve a stale 200 for up to the
  TTL. A CDN in front must be purged on delete or accept the TTL.
- **Anonymous limiter is best effort.** `x-client-address` is overwritten by the edge, but a direct-to-origin
  caller can spoof `cf-connecting-ip`/`x-forwarded-for`, and a missing address (no header) has no bucket and proceeds.
  The limiter is abuse control, not an authorization boundary. An anonymous team-mode read is charged before its 401.
- **Visibility cache trade (corrected).** `tenant_settings.service.ts` already evicts the in-process entry on
  `upsert` and publishes `tenant_settings.updated`; other replicas subscribe and evict, and the 30 s TTL is the
  backstop for a **lost pub/sub event** (best-effort fan-out), not a missing invalidation hook. The avatar read still
  uses `getFresh`, so `public → team` is immediate on every replica even if the event is lost. The cost is one settings
  read per avatar GET, now behind the per-address admission; a cached `get` would be immediate on the writer and
  near-immediate on subscribers, with a residual stale window bounded by the best-effort fan-out/TTL. Blast radius if
  that read ever changes: `domains/documents/services/tenant-settings.service.ts` (evict + publish),
  `domains/documents/events.ts` (`tenant_settings.updated`), `domains/auth/identity-service.ts#avatarVisibilityFor`,
  `domains/auth/http/routes/team.ts` (avatar GET), and `domains/auth/http/routes/config.ts` (the admin write/audit).
- **Metadata mirror is eventually consistent.** ZITADEL may lag or miss a mirror write; the local row is still
  correct. `readUserAvatar` is retained for the backfill and a future reconciliation job, not for delivery.
- **Projection drift is bounded by one writer + the backfill.** Only the upload/remove paths and the explicit backfill
  write the row; a row whose key does not match the object layout is treated as dangling (404 + recorded), and its
  bytes are never deleted through that key.
- **Removing the staff role keeps the avatar.** Deactivation is the offboarding action that cleans media; "remove from
  store" keeps the ZITADEL account and its storefront access.
