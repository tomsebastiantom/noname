# Hardening closure — avatar read path, session authority and focus (2026-12-10)

**Base:** `0fab21ee` (the admin-access closure) · **Merged:** H1 `ca556ec1`, H2 `ef094f34`, tree-scan timeout
`aa335634`, backfill CLI `b6a4afe8` · **Tag:** `hardening-merged` at `b6a4afe8`.
**Full gate:** `pnpm verify` alone → **856 files / 5815 tests passed, 20 skipped, exit 0**; contracts 351/94; biome
clean. **UI gate:** `verify-ui` **6/6**.

## Root causes and fixes

| Root cause | Fix |
|---|---|
| **Avatar metadata on the `/session` hot path.** Every admin page paid two ZITADEL metadata searches, and a metadata outage 503'd every session. | `auth_avatar_pointers` Postgres projection is the read authority; `/session` no longer carries avatar fields or reads metadata. `GET /me/avatar` is a separate self resource. Migrations `0061`/`0062`; DB-gated pointer/pool tests pass. |
| **Every avatar image read repeated metadata + target roster + fresh settings.** | The read resolves the local pointer and tenant visibility only; no IdP metadata and no target-roster read. Stable `?v=`/ETag/304, `private`/`public` cache, 404 stale/missing, no signed URL. |
| **Upload held a pooled advisory-lock transaction and then borrowed a second pool connection** — a burst could exhaust the pool. | The lock hands a transaction-bound pointer store; upload uses it for read + upsert. DB-gated max-1-pool test proves two concurrent uploads complete. Finalize (mirror + old-object delete) runs **after** the pointer commit; a commit failure discards only the new bytes. |
| **Deactivation left pointer and bytes behind**, and a still-valid token could re-upload. | Deactivation removes pointer + bytes best-effort and audits `auth.user.avatar_removed` `reason:"deactivated"`; self-upload re-reads state inside the lock and returns 403 `AVATAR_ACCOUNT_INACTIVE`. |
| **Public avatar reads had no abuse bound and charged after the settings read.** | Anonymous reads are limited **before** visibility, per `orgId` + hashed client address (no cleartext IP), 120/min, fail-open, 429 + `Retry-After` + `no-store`. |
| **Pre-H1 avatars lived only in ZITADEL metadata.** | One-shot `backfill:avatar-pointers` (dry-run default, `--offset`, `--all-members`, `--strict`, `insertIfAbsent`), skipping only `INACTIVE`/`DELETED`; scripts are now typechecked and load the repo `.env`. |
| **Two client `/session` authorities** and stale responses. | One shared snapshot (single in-flight, 2 s TTL, generation guard, 6 s deadline, retry after timeout), used by the loader and panels; soft-nav revalidation is `fresh`; stale session/spec/bootstrap writes are dropped. |
| **Row-click drawer dropped focus** and the fix initially stole focus on mount. | `DataTable` records the opener; Close/Escape restores it; remove-from-store focuses the table region; first mount moves nothing; `aria-haspopup` only on dialog rows. |
| **Dead compatibility surface.** | `useAdminRouteAccess` and `accountSecurityHref` deleted from catalogue, seed and edge normaliser. |

## Evidence

### Database / deploy

- `pnpm --filter @noname/server db:migrate` → applied `0061` + `0062` (fresh Postgres forward).
- DB-gated `avatar-pointers.integration`, `composition.lock.pool.integration`, `composition.lock.integration` → **6/6 passed**.
- Backfill dry-run/apply on `yogastore`: **staff 9, selected 9, mirrored 0, written 0, errors 0**, `truncatedOrgs 0`.
  There are no pre-H1 metadata avatars in this dev estate (the L60 walk ended with a remove), so the “pre-H1 avatar
  renders” leg is recorded as not applicable rather than falsely green. The backfill was fixed after this run to
  load `.env` and exit explicitly (dry-run/apply otherwise hung after the summary); the final dry-run/apply above
  used the fixed script.

### Live H1

- `/session` keys: `userId, requireMfaForAdmin, mfaEnrolled, roles, permissions, teamRole, email, displayName,
  avatarVisibility` — **no avatar fields**.
- `GET /me/avatar` → `{null,null}` before upload; after upload → pair.
- Upload 64×64 PNG → **201** stable URL/version; GET → **200 `image/webp`**, `private, max-age=300`, ETag.
- Trace user upload → admin deactivate → avatar GET **404**; audit
  `auth.user.avatar_removed` with `reason:"deactivated"`; deactivated token upload → **403
  AVATAR_ACCOUNT_INACTIVE**; reactivate 200.
- Public mode + `cf-connecting-ip: 203.0.113.9` → **120×200, 1×429**, `Retry-After: 50`, `Cache-Control: no-store`;
  switched back to `team` and removed the demo avatar.

### Client

- `verify-ui` **6/6** on the hardened stack.
- H2 live focus walk (headless Chrome, signed-in admin): `/admin/settings/users` settles with
  `document.activeElement === BODY` (no mount focus steal); focusing the trace row and pressing Enter opens the
  dialog; Escape returns `activeElement` to `TR[aria-label="Manage trace@zitadel.localhost"]`. **PASS.**
- H2 unit evidence: Close/remove restore, soft-nav issues exactly one fresh `/session` and re-resolves on an
  authority change, a hung read times out and retries.
- `verify-ui` **6/6** re-run on this final head (login, admin, orders, editor, content enum).

## Wave 2 — remaining review items (2026-12-10)

- **Client `/session` authorities closed.** `AuthBar` and the account-security mount now read the shared
  snapshot; only the deliberate pre-write checks remain fresh. Prefetch gained a generation guard so a stale hover
  response cannot repopulate the panel cache after a 401/403 clear.
- **Public avatar cache is revalidated.** Public reads answer `Cache-Control: public, max-age=0, must-revalidate`
  (ETag/304), so a delete or a switch back to `team` takes effect on the next request instead of after a 300 s
  window. Tests pin the new header.
- **Backfill verifies the bytes.** Before a dry-run count or insert it reads the object; missing bytes are counted
  and skipped (`backfillObjectAction`), so the projection cannot gain a known-dangling pointer.
- **Role removal is now offboarding.** `DELETE /users/:id/role` removes the avatar pointer/bytes after the role
  commits and audits `reason:"staff_role_removed"`, with cleanup/audit failures recorded separately.
- **The 0062 migration is deploy-safe.** It is now an intentional no-op; the optional `user_id` index is deferred to
  the C2 hard-delete migration. The classifier reports **0 unsafe** for `0061`+`0062`.
- **Object access is a real summary.** `GET /scope/team/users/:id/access` returns the person's teams and the
  folders those teams can edit; the team drawer renders it (with loading/unavailable/empty states) instead of only
  linking to Content access. Contract-validated, `check:contracts` route count 352 / unvalidated 94.
- **Deep auth-http imports are gone.** `agent/draft`, the auth barrel and platform access import
  `auth/http/middleware`. `check:surface` is **green as a no-growth ratchet**: the remaining 16 large ports and two
  cycles are the explicit D-012 baseline; any new over-120 port or cycle fails. The debt is retired, not hidden.
- **Access summary live:** `GET /scope/team/users/<id>/access` answered **200** with `{teams:[],collections:[]}` for a
  user with no team bindings; the drawer path is covered by the component tests and this route check.
- **Gate:** `pnpm verify` alone on `603f3456` → **856 files / 5816 tests passed, 20 skipped, exit 0**.

## Wave 3 — audit outbox (2026-12-10)

- **Profile photos are best-effort audit.** Upload/delete write the normal evidence row directly; a sink failure is
  logged and the upload still returns 201 (delete 204). A profile photo does not get account-lifecycle machinery.
- **No avatar outbox.** The pointer write remains bytes → commit → mirror/old-delete, with the lock’s transaction-bound
  pointer store. The generic `auth.audit` outbox is reserved for the tenant privacy decision.
- **Worker consumer.** `startBackgroundWork` subscribes `auth.audit` to `evidence.service.audit` for the visibility
  topic; it is not needed for photo uploads.
- **Visibility live proof:** the atomic path is covered by `queues the visibility audit inside the settings transaction`;
  an outbox row is written only when a visibility change commits.
- **Gate:** see Wave 4.

## Wave 4 — atomic visibility audit (2026-12-10)

The tenant-settings write now accepts an audit callback and runs it on the same transaction as the settings row.
The auth config route passes the `auth.audit` outbox enqueue, so a committed `avatarVisibility` flip and its audit
row commit or roll back together. A direct evidence-sink failure after commit is logged and left to the relay; it
does not report the privacy change as failed.

- `upsertTenantSettings(orgId, data, audit)` wraps the read/merge/write and the callback in one transaction.
- `updateConfig(orgId, patch, onWrite)` threads the next visibility into that callback.
- Without an atomic outbox (structural fakes), the route falls back to the direct evidence write; a failure there is
  still a 503 because the privacy flip has no durable queue.
- Test: `queues the visibility audit inside the settings transaction`.
- Gate: `pnpm verify` at `609ecbb5` → **856 files / 5818 tests passed, 20 skipped, exit 0**;
  `verify-ui` **6/6** (server-only change after that UI run).
- **Follow-up:** [RFC — shared audit primitive and audit/outbox policy](RFC-SHARED-AUDIT-PRIMITIVE.md)
  proposes replacing this visibility outbox with a transaction-bound audit write and keeping outbox only for
  integration events. **Implemented for visibility:** the outbox producer and `auth.audit` subscription are
  removed; external ZITADEL actions remain post-write. See [SHARED-AUDIT.md](../progress/SHARED-AUDIT.md) and
  the [call-site matrix/backlog](AUDIT-CALL-SITE-MIGRATION.md).

## Residuals

- **Audit consumer deployment dependency.** The visibility outbox relay/consumer runs only where `RUN_WORKERS=true`;
  with no worker, publishes are delayed until one runs (the row remains durable). Profile photo audit is a direct
  best-effort row, not queued.
- **Manual drawer walk.** The access-summary endpoint was live-checked (200) and component-tested; a full browser
  walk of the drawer after the final server-only commit was not repeated.
- Object-access summary and the final cache/session changes were not browser-walked after the last code head; the
  full gate and `verify-ui` 6/6 are the evidence, not a manual drawer walk.
- Public avatar reads revalidate (`max-age=0, must-revalidate`); no shared-cache stale window. Team reads remain
  `private, max-age=300`.
- Backfill reads the object before inserting; a missing object is skipped and reported.
- `--limit` truncation exits 0 by design; the runbook requires `truncatedOrgs 0` or the printed `--offset` re-runs.
- Other direct `/session` display reads (`AuthBar`, security mount) remain; prefetch cache generation is still a
  P2. Object-access membership summary remains a planned endpoint, not a fake panel.
- No per-person storage quota; removing the staff role does not remove the avatar (deactivation is offboarding).
- The local dev DB uses the fresh `:30435` Postgres forward; the default `:30432` WSL relay was resetting.

## Files

- [H1 ledger](../progress/H1.md) · [H1 projection note](H1-AVATAR-POINTER-PROJECTION.md) · [H2 ledger](../progress/H2.md)
- [W-AVATAR walk](../2026-12-09/WALK-AVATAR.md) · [admin closure](../2026-12-09/CLOSURE-ADMIN-ACCESS.md)
