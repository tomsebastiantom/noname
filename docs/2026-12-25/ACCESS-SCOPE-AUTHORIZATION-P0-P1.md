# Access scope authorization — pre-existing P0/P1 found during the L93 walk

**Status:** **fixed and merged** in L95, `2cd7df31` (`main`, tag `l95-merged`). The live allow/deny walk is
owed and combined with the other post-merge walks in
[`LIVE-VERIFY-AFTER-L95-MERGE.md`](./LIVE-VERIFY-AFTER-L95-MERGE.md). Owner: user for the combined walk.
**Found during:** L93 (`WALK-ACCESS-UX.md`) while checking whether Folder access could actually show and
manage the seeded rules.

The L93 **UI** merge is complete and its frame/tabs/nav walk is valid. The two defects below are older
than L93 and sit in the authorization layer behind the Access workspace. They are recorded here rather
than left implicit in a green visual walk.

---

## P0 — colon-bearing slugs can escape the org-scoped Keto namespace

- [`scopedId`](../../packages/server/src/domains/auth/scope/helpers.ts) treats **any** id containing
  `:` as already scoped, so `scopedId("org-a", "org-b:marketing")` returns `"org-b:marketing"` unchanged.
- Scope collection/team slugs are normalized with only trim/lowercase
  ([`normalizeCollectionSlug`](../../packages/server/src/domains/documents/shared/document-collection.ts)),
  and the create contracts accept any `z.string()`
  ([`contracts/src/scope.ts`](../../packages/contracts/src/scope.ts)). The create routes pass them
  through ([`auth/http/routes/scope.ts`](../../packages/server/src/domains/auth/http/routes/scope.ts)).
- A tenant manager can therefore create a slug shaped like `other-org:shared-folder` and cause Keto
  object/subject ids to be taken as the other org's, breaking the SRV-ID-02 tenant-isolation invariant
  that [`tenant-isolation.test.ts`](../../packages/server/src/domains/auth/scope/tenant-isolation.test.ts)
  was written to pin.
- **Fix direction:** reject `:` in tenant slugs at the create/normalize boundary (and any existing
  colon-bearing slug), make `scopedId` safe for operator-supplied ids, and add a two-org test. Do not
  rely on callers having used `slugOrThrow`.

## P1 — authorization checks still address bare Collection/Document ids

The write/read paths use org-scoped Keto ids (`orgId:slug`), but the permission-check paths pass the
bare slug or bare document UUID:

- [`kernel/auth/document-edit.ts`](../../packages/server/src/kernel/auth/document-edit.ts) — Collection
  slug and Document id;
- [`auth/http/deny-unless-document-access.ts`](../../packages/server/src/domains/auth/http/deny-unless-document-access.ts)
  — same, plus `denyUnlessCollectionAccess`;
- [`agent/scope.ts`](../../packages/server/src/domains/agent/scope.ts) — every Collection/Document check;
- [`agent/registry-service.ts`](../../packages/server/src/domains/agent/registry-service.ts) — creator
  delegation check;
- [`collab/layout-access.ts`](../../packages/server/src/domains/collab/layout-access.ts) and
  [`collab/richtext-access.ts`](../../packages/server/src/domains/collab/richtext-access.ts).

The Keto adapter sends the object id verbatim. With scoped tuples, none of those checks match, so a
binding can be stored and listed yet still deny a non-admin editor. Fixing only the Access form or
the Keto write/read id shape does not make content access work.

**Fix direction:** carry `orgId` through every check path and use the same `scopedId` helper; add an
end-to-end allow/deny test through a real Keto/scoped-tuple fixture plus the humans/agents checked here.
The legacy demo seed also writes unscoped `Store`/`Document` tuples directly, which bypasses the
adapter's guard; treat that as part of the same follow-up.

## Historical note — why the 3498b2ee partial candidate was not merged on its own

An earlier, partial candidate (`lane/L95-scope-bindings`, commit `3498b2ee`) scopes the collection-team
bind/unbind subjects, the binding reader, team-member reads and the demo seed's Collection/Team
objects. That is not sufficient by itself: with checks still bare, it would make bindings *appear* to
save while still denying access, and its seed change would break the previously unscoped demo checks.
It was therefore **not merged on its own**. The round-1 L95 reviews are on that partial pin. The
complete fix lands P0 and P1 together, as described below and in the Resolution section.

**Current state:** the partial candidate was superseded by the complete L95 fix (`2cd7df31`), rebased
into the full chain and merged on `main` (tag `l95-merged`). Nothing in `main` is a partial-only fix:
main contains **both** the P0 boundary and the P1 check-path scoping.

## What L93's live walk actually proves

The Access frame, tabs, old URLs, invite drawer, nav filtering and 1440/375 layout are live-verified.
Folder-access **listing and bind/unbind** were not proven against the main revision at the time of the
L93 walk: the visual tab opened, but the then-unscoped check path blocked the end-to-end access result.
That was the pre-L95 state; the complete L95 fix (`2cd7df31`) is merged and the owner-run combined walk
[`LIVE-VERIFY-AFTER-L95-MERGE.md`](./LIVE-VERIFY-AFTER-L95-MERGE.md) is the live proof still owed.

## Resolution — L95 (`2cd7df31`)

- **P0 closed:** `scopedId` moved to `kernel/auth/scoped-id.ts`; it accepts the current org's prefix and
  rejects any other colon-bearing id. `slugOrThrow` rejects `:` in tenant slugs, so the collection/team
  create paths cannot manufacture a foreign prefix. The adapter also refuses unscoped check objects and
  unscoped Collection/Team subjects. Two-org and slug tests are in `tenant-isolation.test.ts` and
  `authorization-service.test.ts`.
- **P1 closed:** every Collection/Document permission check now carries `orgId` and scopes its object id:
  `kernel/auth/document-edit.ts`, `auth/http/deny-unless-document-access.ts`, the documents routes and
  write guards, `agent/scope.ts` and all tool/capability/draft callers, `agent/registry-service.ts`
  creator scope and grants, and `collab/{layout,richtext}-access.ts`. Agent registry grants, Collection
  parent subjects and the seeded Document object use scoped ids; agent snapshot/scope tests pin them.
- **Seed:** the demo scope fixture writes scoped Collection/Team/Document ids and the new
  `keto-tuples.test.ts` pins the payloads. The legacy unscoped Store fixture remains a seed-only
  follow-up; Keto expands the Document Store subject set, so it is not a tenancy break.
- **Review and gates:** dual review on `a123ea62` was Standards PASS WITH FIXES (P3 only) / Spec PASS;
  final delta `e65c184d` was PASS/PASS; merges/review files are under `docs/2026-12-25/REVIEW-L95-*`.
  `pnpm -r build` and `pnpm check:surface` are green; the branch `pnpm verify` passed 1136 of 1137 test
  files (8409 tests), with the single failure a 15 s timeout in
  `packages/client/src/core/actions/platform.test.ts` that passes 11/11 alone. At closure the owner
  instructed to skip the full-suite gate and rely on focused tests on the touched/neighbour files
  (all green). The live allow/deny walk remains in the combined pass.
