# Access scope bindings — follow-up fix

**Status:** P0/P1 root-cause fixes built in L95, review/gates pending.
**Base:** `5d999e0b` (L93 already merged).
**Finding source:** L93 live walk at `/admin/settings/access/folder-access`.

## Mechanism

The Keto authorization adapter requires every `Team` subject id and `Collection`/`Team` object id to be
org-scoped (`orgId:slug`; `ORG_SCOPED_NAMESPACES` in
[`authorization.ts`](../../packages/server/src/domains/auth/adapters/keto/authorization.ts)). The scope
service still wrote some ids pre-scoping:

- collection↔team bind/unbind put the bare team slug in the Team subject;
- the collection-team binding reader compared that subject to bare team slugs;
- team member reads addressed `Team:<slug>` instead of `Team:<org:slug>`;
- the demo seed wrote bare Collection/Team objects for the marketing scope fixture.

The browser surfaced the write error on the controls; the read path then showed no rules even though the
seed printed them. The same tuple-scoping invariant is recorded in
[`tenant-isolation.test.ts`](../../packages/server/src/domains/auth/scope/tenant-isolation.test.ts).

## Fix

The scope service and the demo fixture now use `scopedId` for the whole path: bind subject, unbind
subject, listener mapping, team member reads, and seeded Collection/Team objects. Tests pin the scoped
subject/object ids and member-read args. The L93 layout, tabs and permission projection are unchanged.

The follow-up goes to the root cause:

- `scopedId` is a kernel helper that rejects another org's prefix, and tenant slugs reject `:` so that
  a slug cannot manufacture a foreign prefix.
- Every permission-check path now scopes its Collection/Document object id before calling Keto:
  human document/folder writes, agent draft/tool/capability checks, agent creator scope, and collab
  ticket/join checks. The Keto adapter refuses unscoped checks and unscoped Collection/Team subjects.
- Agent registry grants, collection parent subjects and the seeded Document object use scoped ids.
  The old Store namespace remains a seed-only legacy unscoped shape; Keto expands the Document Store
  subject set, so it is not a tenancy break, but it bypasses the adapter write guard.

## Evidence

Live verification on the merged revision to be recorded after the L95 gate.
