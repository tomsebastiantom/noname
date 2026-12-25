# Access scope authorization — pre-existing P0/P1 found during the L93 walk

**Status:** open, not fixed by L93. Owner: coordinator. Target: the next auth-scope lane, before content
access writes are advertised as working.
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

## Why no partial fix was merged

A candidate branch (`lane/L95-scope-bindings`, commit `3498b2ee`) scopes the collection-team
bind/unbind subjects, the binding reader, team-member reads and the demo seed's Collection/Team
objects. That is not sufficient by itself: with checks still bare, it would make bindings *appear* to
save while still denying access, and its seed change would break the previously unscoped demo checks.
It is therefore **not merged**. The L95 reviews are on that branch. Land P0/P1 together, or land the
read-only Access UI without claiming content-access writes.

## What L93's live walk actually proves

The Access frame, tabs, old URLs, invite drawer, nav filtering and 1440/375 layout are live-verified.
Folder-access **listing and bind/unbind** are not proven against the current `main`; the visual tab
opened, but the scoped check path above blocks the end-to-end access result. The L93 closure should
not be read as "content access works".
