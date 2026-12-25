# Review — L95 round 2: org-scoped Keto permission checks and slug boundaries (Spec / DDD)

**Reviewed commit:** `a123ea62` on `lane/L95-scope-bindings` (main base `5d999e0b`; prior partial
`45684291`). **Reviewer:** review-l93-spec (Spec/DDD axis), delegated by lead.
**Verdict:** **PASS** — the round-1 P1 (unscoped check paths) and the P0 slug/prefix boundary are
fixed at the root; no new authority, tenant-isolation or domain-boundary defect was found. The
real-Keto allow walk remains the coordinator's acceptance evidence, not a source gap.

## Checks run

- Narrow Vitest batch, **10 files / 75 tests passed**: auth scope `tenant-isolation` +
  `authorization-service`, Keto adapter, agent `scope` + `registry-service` + draft-tools,
  documents `api-permissions`, seeding `keto-tuples`, collab `collab-ticket` +
  `richtext-collab-ticket`.
- `pnpm --filter @noname/server typecheck` — exit 0.
- `pnpm --filter @noname/seeding typecheck` — exit 0.
- Source inspection of every `authorization.check` call site, the adapter's scope guard, the new
  kernel helper, and all updated callers. No full `pnpm verify`, build, Keto live walk or stack reset.

## Round-1 P1 — closed: all check paths are scoped

- `scopedId` is now one kernel helper (`packages/server/src/kernel/auth/scoped-id.ts:10-20`); it
  accepts only the current org's prefix and rejects a foreign prefix instead of silently reusing it.
- The human write paths pass `orgId` through: `kernel/auth/document-edit.ts:10-29`,
  `auth/http/deny-unless-document-access.ts:13-58,66-81`, document route guards
  (`documents/http/routes/{document-write-guard,content,layout}.ts` pass `orgId`), and the collab
  ticket/join checks (`collab/layout-access.ts:8-47`, `richtext-access.ts:16-55`).
- Agent paths pass `orgId` and scope Collection/Document ids:
  `agent/scope.ts:80-167`, `agent/registry-service.ts:96-109,357-381`, and every caller in the agent
  capability/tool/draft layers was updated (`read-document.ts`, `generate-translated-content-draft.ts`,
  `draft/service.ts`, `list-folder-documents.ts`, `patch-layout-draft.ts`, `update-draft-field.ts`).
- The Keto adapter refuses an unscoped check object (`adapters/keto/authorization.ts:188-190`) and now
  refuses both unscoped Team and Collection subjects on writes (`:206-210`); the tenant-isolation test
  pins the refused unscoped check (`tenant-isolation.test.ts:81-99`) and the updated tests pin the
  scoped ids on the deny paths (`agent/scope.test.ts:16-33`, `registry-service.test.ts:158-170`,
  `documents/http/api-permissions.test.ts:228-235`, `draft-tools.test.ts:382-397`).

## P0 — closed: slug / scoped-id boundary

- `scopedId` rejects a colon-bearing id for another org (`tenant-isolation.test.ts:23-25`), and
  `slugOrThrow` rejects `:` in tenant slugs (`scope/helpers.ts:68-75`), so a created collection/team
  cannot manufacture a foreign prefix. Agent unbind strips the current org's own prefix before the
  slug check (`scope/bindings.ts:14-18,136-146`), and its test asserts the scoped Agent subject
  (`authorization-service.test.ts:247-262`).
- Collection parent subject sets are now scoped (`scope/collections.ts:66-71`), and agent registry
  Collection/Document grants use `scopedId` (`agent/registry-service.ts:357-381`).
- Keto checks are strictly more fail-closed than before: an unscoped object or a foreign prefix now
  throws rather than reaching Keto. No permission, route, write-guard or role projection was widened;
  the `auth:manage` creator bypass (`registry-service.ts:103`) is unchanged.

## Seed and idempotency

- The demo fixture writes scoped `Collection`/`Team` ids and now scoped `Document` objects
  (`seeding/profiles/platform/keto-tuples.ts:57-125`); console output prints the same prefixed ids
  (`:325-330`), and a new fetch-capture test pins the three tuple shapes
  (`keto-tuples.test.ts:24-50`). The required `orgId` call-site update in `demo-users.ts` remains.
- Keto `PUT`/`DELETE` tuple operations are idempotent; the seed's create-409-then-PUT flow is
  unchanged. The remaining bare Store fixture is documented as legacy; its object is the globally
  unique org id, so no cross-tenant collision exists, and current server checks do not address Store
  as a primary object.
- Bind/unbind/list/member reads from round 1 remain pinned: `authorization-service.test.ts` asserts
  scoped Team subjects/objects (`:230-350`) and the scoped roster reads; the reader still maps scoped
  Team subjects back to slugs.

## Domain / authority note

The repository boundary is intact: the shared id helper lives in `kernel/auth` (no domain import),
and writes remain in the auth/scope domain and the agent registry. The Access UI, route projection
and role authority are unchanged. No new aggregate or merged ZITADEL/content-scope write path was
introduced; the change makes existing checks stricter and consistent rather than granting new access.

## Residuals (non-blocking)

- **P3 — publisher write/revoke still lack a direct test.** The symmetric
  `bindCollectionTeamPublishers`/`unbindCollectionTeamPublishers` assertions are covered only by the
  list fixture; a one-line mirror of the editor bind/unbind test would pin the publisher branch.
- **P3 — Store legacy exception.** `docs/2026-12-25/ACCESS-SCOPE-BINDINGS-FIX.md:37` calls Store a
  seed-only shape with "no current reader"; Keto's expansion of the seeded `Document` Store subject
  set does read it. The id is globally unique and intentionally unscoped, so isolation holds; the
  documentation wording should say "legacy bare Store object, intentionally kept" rather than "no
  reader".
- **Acceptance condition, not a code finding — real allow path.** The review (and the lane's own
  resume) still needs the live Keto walk proving that a team-bound editor is allowed on a Marketing
  folder and that the same slug in another org is denied. Source tests now assert the scoped check
  arguments and tuple shapes, but no real-Keto allow/deny walk ran at this pin
  (`docs/progress/L95.md:54-61`).

Signed: **review-l93-spec**, Spec/DDD reviewer — 2026-12-25.
