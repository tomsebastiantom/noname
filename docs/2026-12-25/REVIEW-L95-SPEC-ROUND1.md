# Review — L95 org-scoped Keto ids for Access bindings and team membership (Spec / DDD)

**Reviewed commit:** `3498b2ee` on `lane/L95-scope-bindings` (base `d785b502`).
**Reviewer:** review-l93-spec (Spec/DDD axis), delegated by lead.
**Verdict:** **PASS WITH FIXES** — the four mechanisms in the delta are fixed correctly, but the
authority consumer still reads unscoped object ids, so the newly scoped team-folder grants cannot be
exercised by non-admin editors/agents. That gap is pre-existing, not introduced here, but it keeps the
Access feature incomplete end-to-end.

## Checks run

- Source and test inspection only. No Vitest/typecheck was run by this reviewer before the lead asked
  for wrap-up; the parent's green-gate evidence is therefore not reproduced here.

## What the delta fixes correctly

- **Bind/unbind subjects.** `packages/server/src/domains/auth/scope/bindings.ts:155,172,189,206` now use
  `scopedId(orgId, teamSlug)` for the Team subject on both editor and publisher grants/revokes, matching
  `ORG_SCOPED_NAMESPACES` and the adapter's `requireScopedObjectId` (`adapters/keto/authorization.ts:15,206-208`).
- **Reader mapping.** `bindings.ts:22,37` maps the org-scoped Team subject back to its team slug before
  building `CollectionTeamBinding`; the old bare-slug comparison is gone.
- **Team member reads.** `packages/server/src/domains/auth/scope/teams.ts:27-30` addresses
  `Team:<org:slug>` for both editor and publisher list calls, matching the objects written by
  `grantTeamEditor`/`grantTeamPublisher` (`teams.ts:87-92,108-113`).
- **Demo seed.** `packages/seeding/src/profiles/platform/demo-users.ts:221-224` passes `orgId` into
  `seedMarketingScopeDemo`; `keto-tuples.ts:79-125,322-330` writes `Collection:${orgId}:${collection}`
  and `Team:${orgId}:${team}` objects/subjects for the marketing fixture. The new `orgId` parameter is
  required and the sole call site is updated.
- **Tests.** `packages/server/src/domains/auth/authorization-service.test.ts` updates the bind, unbind,
  binding-list and member-list assertions to org-scoped ids (`:230-262`, `:264-313`, `:315-333`) and
  updates the person-access fixtures (`:440-535`). Those assertions target the previous bare values and
  would fail on the parent. No writes/permission guards were added or widened; the adapter's PUT/DELETE
  tuple operations remain idempotent, and the seed's create-then-PUT flow keeps its 409 tolerance.
- **No merged authority or write path.** The tenant-isolation checks in `tenant-isolation.test.ts` are
  still the governing rule; no route/schema change is introduced.

## Findings

### P1 (pre-existing consumer gap; blocks the feature's effect) — authorization checks still use unscoped object ids

The same invariant requires every Collection/Document/Team object id used in a Keto call, including a
check, to be `orgId:slug`. The delta correctly stores and lists scoped tuples, but the code that
consumes a grant still passes bare ids:

- `packages/server/src/kernel/auth/document-edit.ts:15-28` checks `Collection` with
  `doc.collectionSlug` and `Document` with `doc.id` (both bare);
- `packages/server/src/domains/auth/http/deny-unless-document-access.ts:38-55,69-74` does the same;
- `packages/server/src/domains/agent/scope.ts:38-51,60-73,83-96,117-131,148-162` checks bare folder slug
  and document id;
- `packages/server/src/domains/collab/layout-access.ts:33-47` and `richtext-access.ts:41-54` likewise;
- the adapter's `check` sends `objectId` verbatim
  (`adapters/keto/authorization.ts:188-198`) — it does not normalize it, unlike the write guard. The
  documents API test even pins the bare value (`domains/documents/http/api-permissions.test.ts:228-235`).

Consequently a tuple written by the fixed code — `Collection:org-1:marketing#editors@Team:org-1:marketing-team#editors`
— will not satisfy a check for `Collection:marketing`. With `isStoreAdmin` bypassing Keto only for
`auth:manage` (`kernel/auth/http/guards.ts:265-267`), a non-admin editor or agent granted through Folder
access is still denied. The L95 code is correct for the write/list/member symptoms, but **Folder access is
not yet effective for its intended users**. **Fix:** pass `orgId` through the check helpers and call
`authorization.check` with `scopedId(orgId, …)` for Collection/Document (and any Agent/Store objects),
and add one end-to-end assertion that an editor bound to a team gets `allow` for a document in that
folder while the same slug in another org does not. If this is deliberately a separate lane, record it
as a named P1 follow-up; it cannot be presented as fixed by this delta alone.

### P2 — the same seed file still writes unscoped Store and Document tuples

`ORG_SCOPED_NAMESPACES` includes `Store` and `Document` (`adapters/keto/authorization.ts:15`), yet
`packages/seeding/src/profiles/platform/keto-tuples.ts:57-77` still writes `Store` object = raw org id and
`Document` object = bare document id, with the Store subject set also bare (`grantStoreEditor`,
`linkDocumentToStoreEditors`, used by `seedOrgEditorAccess` at `:201-224`). The demo seed therefore still
contains unscoped tuples for two scoped namespaces, and the console lines at `:325-330` still print the
unprefixed tuple names for the entries that were fixed. Update those helpers to the same `orgId:slug`
shape (or explicitly record the legacy exception) so a fresh seed cannot recreate the collision class
this lane exists to remove.

### P3 — test coverage is incomplete for the symmetric and seed paths

- Only **editor** bind/unbind is asserted (`authorization-service.test.ts:230-262`); the publisher
  bind/unbind functions were changed identically but have no direct test. The list test does include a
  publisher tuple, so the mapping is covered; the publisher write/revoke args are not.
- The seeding tuple helpers (`keto-tuples.ts:79-125`) have no test pinning the `orgId:slug` objects and
  subjects. A tiny fetch-capture test (as the adapter tests use) would make the demo fix parent-failing
  and regressible.
- The Collection-parent subject set still uses the bare parent slug
  (`packages/server/src/domains/auth/scope/collections.ts:57-63`, pinned by
  `authorization-service.test.ts:181-190`); this is another pre-existing spot where a Collection subject
  is not org-scoped. Record or fix with the same invariant sweep.

## DDD note

The aggregate boundary is unchanged: team membership and folder bindings remain authenticating tuple
writes under the scope service, and the Access UI/permission projection was not touched. The remaining
defect is a stale adapter-call shape in the consumers, not a new domain merge. No P0 found.

Signed: **review-l93-spec**, Spec/DDD reviewer — 2026-12-25.
