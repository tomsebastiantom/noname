# H1 — avatar pointer projection and media/session decoupling

**Status:** accepted and implemented (2026-12-10) · **Lane:** H1 · **Base:** `0fab21ee` (`origin/main`)
**Supersedes:** RFC-AVATAR-STORAGE-AND-DELIVERY D5/D6 (pointer-only-in-ZITADEL metadata; avatar fields on `/session`)

## Context

L60 shipped avatars with the pointer stored **only** as two ZITADEL user-metadata keys (`avatarKey`,
`avatarVersion`). Every read paid for that choice:

- `/session` performed both metadata searches (`getSessionStatus`) and propagated any non-404 failure as a 503, so a
  profile-photo/metadata outage took down every admin page.
- The image route repeated the metadata read and, in team mode, added a target-roster (project-authorization) read per
  image. Anonymous public reads reached the origin with no limiter.
- Deactivation never removed the pointer or the bytes; in a public tenant the photo stayed fetchable.
- The pointer's source of truth was an external aggregate the auth domain does not own, in the hot path.

The RFC's own non-goal said "ZITADEL metadata is sufficient for a pointer". It was sufficient to *store* it, not to
serve it.

## Decision

Add a **local pointer projection** and make it the authoritative read model:

```sql
auth_avatar_pointers(
  org_id text, user_id text, version text, object_key text,
  updated_at timestamptz, primary key(org_id, user_id)
)
```

- `AvatarPointerStore` (`get`/`upsert`/`delete`/`deleteByUser`) is an auth port; the Postgres adapter is chosen by
  composition. `delete` is tenant-scoped (remove, deactivation); `deleteByUser` spans tenants for hard deletion.
- **Write order:** bytes → local pointer upsert → best-effort ZITADEL metadata write-through → delete the previous
  object. A local-pointer failure deletes the new object and fails the user action; a mirror failure is recorded
  (`login.swallowed` metric/log) and the upload succeeds. Remove clears the local pointer, then the mirror, then sweeps
  every version.
- **Read path:** `getAvatarImage` reads the local row, enforces a stable `?v=` and verifies the stored key against the
  object layout before touching storage. It does not read ZITADEL metadata and does not read the staff roster; a row
  exists only because a staff member uploaded.
- **Session:** `/session` no longer returns `avatarUrl`/`avatarVersion` and no longer performs an avatar read. The
  account page fetches `GET /api/auth/:orgId/me/avatar` (self only), which returns `{ avatarUrl, version }` or
  `{ avatarUrl: null, version: null }`. `avatarVisibility` stays on `/session` because it is free (the same
  `loadAuth` read already answers `requireMfaForAdmin`).
- **Lifecycle:** after a successful deactivation, remove the pointer and bytes best-effort; failures are recorded and
  never fail the deactivation. A real removal writes `auth.user.avatar_removed` with `reason: "deactivated"`.
- **Read scaling:** every read that is not a same-org authenticated caller is charged before the tenant policy read to
  the forwarded client address (`x-client-address`, then `cf-connecting-ip`, then the first `x-forwarded-for` hop),
  through the existing Redis counter. The bucket is scoped by tenant and keyed by the per-tenant
  `hashClientAddress` (raw address never stored); 429 with `Retry-After`, fail-open.

The ZITADEL metadata functions remain as a **mirror** (`writeUserAvatar`, `clearUserAvatar`, and `readUserAvatar` for
the backfill/reconciliation job). They are not on the delivery path.

## Round 2 (review fixes)

- **Backfill:** pre-H1 pointers live only in the metadata mirror. A one-shot script
  (`packages/server/scripts/backfill-avatar-pointers.mts`) copies them into the projection: roster → `readUserAvatar`
  → key validation → upsert. Dry-run by default, `--org`/`--limit`, `--apply`, skips an existing row. It is the deploy
  step between `db:migrate` and the walk.
- **Corrupt pointers:** replace/remove recompute `avatarObjectKey(org,user,version)` and delete only a verified key; a
  mismatch or malformed version is recorded and skipped, and the read path answers 404 rather than throwing a 400.
- **Inactive accounts:** self-upload re-reads the caller's state inside the deactivation org lock and refuses
  non-ACTIVE with 403 `AVATAR_ACCOUNT_INACTIVE`; the race test proves a waiting upload cannot recreate a photo.
- **Limiter:** charged before the visibility read, scoped by tenant, keyed by `hashClientAddress`; every non-same-org
  read is charged (valid foreign token included). The edge maps `cf-connecting-ip` to `x-client-address`.
- **Client:** `unknown | none | value`; a failed read never renders "Upload photo" over an existing photo, and a
  refresh failure keeps the last known image.

**Round-2 consequences:** the backfill is an operational step that must run after the migration (not run in the lane);
the limiter still fails open and a missing address has no bucket; the visibility read stays `getFresh` (recorded
trade: immediate `public → team`, one settings read per image, behind admission).

## Round 3 (review fixes)

- **Backfill state filter:** only `USER_STATE_ACTIVE` is copied. A deactivated account keeps its metadata/bytes, and
  copying its pointer would resurrect the photo (anonymous in a public tenant) without cleanup/audit. `DELETED` is
  absent; other non-active/unknown states are skipped and counted. Ex-staff are covered by `--all-members`; the default
  current-staff limitation is printed by the script.
- **CLI/atomicity:** `--org` without a value and malformed `--limit` exit 2; the run reports roster total vs selected
  and `TRUNCATED`; `--apply` uses `insertIfAbsent` (ON CONFLICT DO NOTHING) so a concurrent upload wins. Pure decisions
  moved to `src/domains/auth/avatar-backfill.ts` with unit tests; the script is a thin shell.
- **Pooled lock:** `withOrgLock` hands a transaction-bound `avatarPointers` store to `uploadAvatar`; the replace read and
  pointer upsert use the connection the lock holds. This removes the second-connection deadlock at 10 concurrent
  uploads. The lock still spans sharp/R2/one IdP state read (recorded hold) but cannot borrow a second connection.
- **Unknown state:** `{resolved, state}` distinguishes missing user, unknown state (503) and inactive (403); a missing
  state no longer produces a blanket 403.
- **Index:** `0062_h1_avatar_pointer_user_index.sql` indexes `user_id` for `deleteByUser`.
- **Metrics:** malformed version and mismatch have one site each (`auth.avatar-pointer-version` vs
  `auth.avatar-pointer-mismatch`); deactivation cleanup and supplementary-audit failures have separate sites.

**Round-3 consequences:** the lock still holds a connection across sharp/R2/one IdP read (bounded by a single upload,
and no second checkout); the backfill shell (DB/IdP loop) is typechecked but not unit-tested — its decisions are; the
visibility cache rationale is corrected: `tenant-settings.service.ts` already evicts in-process and publishes
`tenant_settings.updated`, so the `getFresh` trade is the best-effort fan-out/TTL, not a missing hook.

## Round 4 (ordering + paging)

- **Committed order:** `uploadAvatar` returns `{ stored, previous }` and performs only bytes + pointer inside the lock;
  the route calls `finalizeAvatarUpload` after commit for the mirror and old-object delete. A commit failure discards
  the new object only. This closes the rollback-to-deleted-bytes window.
- **Backfill paging:** `--offset` makes truncation resumable; `--all-members` without `--limit` is unbounded; `--strict`
  gates corrupt mirrors; truncation exits 0 and the walk asserts `truncatedOrgs 0`.
- **State policy:** only `INACTIVE` is skipped; `ACTIVE`/`LOCKED`/`SUSPENDED` are copied, `DELETED`/`INITIAL`/unknown
  skipped.
- **Typechecked scripts:** the server tsconfig now includes the scripts directory; the shell is typechecked and its
  decisions are unit-tested.
- **Migration override:** `0062`'s non-concurrent index is disclosed unsafe; `--block-unsafe` exits 1 by design on the
  empty table created in the same deploy.
- **Recorded:** the remove/backfill race (dangling row possible, never a stale photo) and offboarding/suspended tenants
  being enumerated by design.

## Alternatives

| Option | Why rejected |
|---|---|
| Keep metadata-only, add caching | Caching hides the coupling instead of removing it; a cold cache/session still pays two IdP searches, and an outage still fails `/session`. It leaves the external aggregate as the source of truth. |
| Propagate `avatarVersion: null` on a metadata outage | The L60-recorded alternative. It stops the 503 but turns an outage into the false fact "no avatar", silently replacing photos with initials. It does not remove the hot-path reads. |
| A full `user_profiles` table | Duplicates identity and needs syncing. The projection is deliberately narrow: two ids, a key, a version, a timestamp — a read model for one fact, not an identity aggregate. |
| Read-through cache in front of ZITADEL | Same availability dependency with a smaller cache-miss window; still unbounded on misses and still not local. |
| An event/outbox projection fed by ZITADEL metadata webhooks | No webhook exists for user metadata in the pinned ZITADEL image, and L60 already writes through one path. The upload path is the only writer, so the projection can be written inline and kept authoritative. |

OSS precedent: Mattermost and Zulip own the avatar record in their database and treat the IdP as an identity
attribute; Mattermost's media endpoint is cacheable with an ETag. The narrow projection follows that shape.

## Consequences

- Positive: a metadata outage cannot fail a session or an avatar read; `/session` no longer pays two IdP searches;
  the image route no longer pays a roster read; deactivation stops public exposure; anonymous reads are bounded.
- Cost: one more table and a migration; the pointer can drift from the mirror if a mirror write fails (recorded, and
  the local row still serves); the mirror is eventually consistent.
- Rollback: drop `auth_avatar_pointers` and restore the L60 pointer reads. The mirror is still written by this code,
  so a rollback is not data-lossy as long as it happens before the mirror is removed.

## Verification

Parent-red and green evidence, the named failing cases and the full gate counts are in
[`docs/progress/H1.md`](../progress/H1.md). The migration is `packages/server/drizzle/0061_h1_auth_avatar_pointers.sql`.
