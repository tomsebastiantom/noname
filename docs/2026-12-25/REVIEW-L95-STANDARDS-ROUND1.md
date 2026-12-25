# L95 — Standards review

**Reviewer:** review-l93-standards (signed) · **Date:** 2026-12-25
**Lane:** L95 · **Branch:** `lane/L95-scope-bindings` · **Base:** `d785b502` · **Pinned commit:** `3498b2eebac4d3f20b1cdce0ae80fd02732a9c98`
**Documents read:** [`docs/AGENT-OPERATING-CONTRACT.md`](../AGENT-OPERATING-CONTRACT.md), [`ACCESS-SCOPE-BINDINGS-FIX.md`](./ACCESS-SCOPE-BINDINGS-FIX.md), [`docs/progress/L95.md`](../progress/L95.md), and the complete `3498b2ee` diff.
**Scope:** Standards review of `3498b2ee`: `scope/bindings.ts`, `scope/teams.ts`, `seeding/keto-tuples.ts`, `demo-users.ts` and the tests. No source or test was modified; this review file is the only file written.

## Verdict

**PASS WITH FIXES** — the delta's changes are correct and complete for the paths it edits, and the tests pin the editors/read/member parts of the root cause. Two same-root-cause residuals outside the edited files, one test gap and one misleading seed log remain; the P0 residual below needs coordinator triage before the lane claims Folder access is tenant-safe.

## Findings

### P0 — `scopedId` accepts a slug that already contains `:` as "already scoped" (cross-tenant tuple target)
- `packages/server/src/domains/auth/scope/helpers.ts:24-26` returns any id containing `:` unchanged; `slugOrThrow` (`helpers.ts:80-84`) only trims/lowercases, and the scope API accepts any non-empty slug (`packages/server/src/domains/auth/http/routes/schemas.ts:89-93`; DB has only an `(org_id, slug)` unique index, `packages/server/src/domains/documents/schema.ts:442-465`).
- Consequence: an org-A scope manager can create collection/team slugs of the form `<org-B-id>:<slug>`; `scopedId(orgA, slug)` then returns the literal `<org-B-id>:<slug>`, so binds, revokes, binding reads and `loadTeamMembers` address org-B's Keto objects/subjects (including reading another tenant's team-member user ids via `teams.ts:27-30`). The adapter only checks `id.includes(":")`, so it accepts the forged shape (`adapters/keto/authorization.ts:19-25,206-208`).
- **This predates `3498b2ee`**, but the delta now relies on `scopedId` for the Access write/read path. **Fix at root cause:** make slug validation reject `:` (and any delimiter that makes `scopedId` idempotence forgeable) at the `slugOrThrow`/route-schema boundary, and add a tenant-isolation test for `scopedId(orgA, "orgB:products")`; take coordinator triage as a tenancy P0 per contract §6b.

### P1 — The permission-check path still uses bare Collection/Document ids, so a scoped binding still cannot authorize content or agent access
The delta fixes the Keto writes/reads on the Access surface, but the actual decision points still pass unscoped ids to `authorization.check`/`grant`:
- `packages/server/src/kernel/auth/document-edit.ts:15-28` checks `Collection` with `doc.collectionSlug` and `Document` with `doc.id` (both bare; `findCollectionSlug` returns the DB slug, `domains/documents/adapters/postgres.ts:1379-1386`).
- `packages/server/src/domains/auth/http/deny-unless-document-access.ts:38-52,69-74` does the same for the human edit/publish and collection-create guards.
- `packages/server/src/domains/agent/registry-service.ts:357-362` grants `Collection` on bare `collectionSlug`; the Keto adapter rejects that write (`adapters/keto/authorization.ts:206-208`). Agent checks use bare `Collection`/`Document` ids too (`domains/agent/scope.ts:41-42,62-64,86-87,120-121,150-151`; `collab/richtext-access.ts:43-46`; `collab/layout-access.ts:35-38`).
- The Keto adapter's `check` sends `input.objectId` verbatim (`adapters/keto/authorization.ts:188-203`), and `grant` requires scoping only on objects and on `Team` subjects (`:206-208`); an unscoped `Collection` subject (e.g. the parent relation at `scope/collections.ts:66-70`) is not rejected.
- **Consequence:** after a successful scoped bind, a non-admin team member's document edit/publish check still asks Keto for `Collection:marketing` while the tuple was written as `Collection:<org>:marketing`, so the binding is not honored; agent-folder grants fail outright. The root cause (mixed bare/scoped Keto ids) is therefore only partially removed by L95.
- **Disposition:** this is pre-existing relative to `d785b502`, but it is on the same Folder-access root cause and the lane's own claim is the Access workspace. Record it as a P1 with an owner and target (or fix all check/grant call sites in the same root-cause pass) before the merged live walk concludes folder access works. The delta itself does not widen authority.

## Finding in the delta

### P3 — Test adequacy: publisher bind/unbind scoping and the seeding tuple payloads are not pinned
- The changed `bindCollectionTeamPublishers`/`unbindCollectionTeamPublishers` (`scope/bindings.ts:159-173,193-207`) and `grantTeamPublisher` (`scope/teams.ts:105-113`; same pattern as `grantTeamEditor`, but no success assertion) have no test asserting the scoped `Team:<org>:<team>` subject/object. Existing tests cover editor bind (`authorization-service.test.ts:247-262`), editor unbind (`:230-245`), the binding list reader incl. publisher tuples (`:264-313`) and member reads (`:315-334`); by inspection of the parent code those updated fixtures/assertions target the scoped shape the parent did not produce, but they were not executed in this review.
- `packages/seeding/src/profiles/platform/keto-tuples.ts:79-125,322-331` has no unit test for the scoped payloads sent to Keto; the only status of the seed fix is the pending live reset+seed. **Fix:** add mocked-fetch assertions that `bindCollectionTeamPublishers`/`unbindCollectionTeamPublishers` emit `oid:<org>:<collection>` + `Team:<org>:<team>`, that `grantTeamPublisher` emits `Team:<org>:<team>`, and one seeding helper test for each of the four scoped write shapes.

### P3 — Seed console still prints the unscoped tuple shape
- `packages/seeding/src/profiles/platform/keto-tuples.ts:325-330` logs `Collection:<collection>#editors@Team:<team>#editors` and `Team:<team>#…` after writing scoped tuples. That is misleading operator evidence for exactly the bug this commit fixes. Print the same scoped ids that are written (or remove the duplicate log).

### P3 — Seed still has a second write path that bypasses the server's scoping guard
- `seedMarketingScopeDemo` first PUTs both bindings through the scoped API (`keto-tuples.ts:281-289`) with `.catch(() => undefined)` and no response-status check, then writes the same tuples directly to Keto (`:322-331`). The direct path bypasses the server adapter that would reject an unscoped shape. This is pre-existing and is how unscoped tuples reached the demo in the first place; consider deleting the direct Keto writes (or at least checking non-2xx/removing the silent catch) so the seed exercises the server invariant it is meant to prove.

## Checklist

- **Scoping consistency in the delta:** pass — bind/unbind subjects, binding-read map (`bindings.ts:22,36-48`), team member object (`teams.ts:27-30`) and all four seed Keto writes use `orgId:slug`; list readers strip the scope back to the catalog slug and filter by the current org's team map. Adjacent inconsistencies are recorded above (P0, P1, P3).
- **No authority regression in the delta:** pass — same org filter, no new permission or route; member reads now target the same scoped Team object the server already grants. P1 describes an already-broken check path, not a widening introduced here.
- **No new dead code/casts:** pass — all `orgId` parameters are passed from `demo-users.ts:220-223`; no new casts, unused helpers, or swallowed errors in the delta (the pre-existing seed `.catch` is noted above).
- **Root cause:** partially covered — the four changed read/write shapes have fixtures/assertions aimed at editors/members/reader; publishers and the seeding HTTP payloads are not asserted. The wider same-root-cause check path remains (P1). Parent-failure was inferred from the fixture changes, not executed here.
- **Tests/commands run for this review:** none — the wrap-up request arrived before I ran the scoped Vitest/typecheck/Biome commands, so this review makes no test-result claims. All statements above are from reading the pinned diff and code. Coordinator should run `packages/server/src/domains/auth/authorization-service.test.ts` (and the adapter/tenant-isolation tests) before merge.

## Trusted gates (not run here)

`docs/progress/L95.md` leaves `Gates` and `Live re-walk` as `_to be completed_`; full `pnpm verify`, `pnpm -r build`, fresh reset+seed and the live Folder access bind/unbind + Teams membership re-walk are still pending and not proven at this pin. No shared stack, seed, or reset was touched by me.
