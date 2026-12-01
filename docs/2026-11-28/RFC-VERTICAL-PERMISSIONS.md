# RFC — Vertical-contributed permissions (VER-03 item 7)

**Status:** accepted 2026-12-01 (owner), for implementation once a second vertical lands.
**Decision:** verticals **declare** their permissions and role bundles in a manifest; `@noname/auth` **validates** every declaration at
boot and keeps the authoritative closed vocabulary. Declaration is a *name registration*, never a grant.

## Problem

`packages/auth/src/permissions.ts` carries `COMMERCE_ORDERS_VIEW` and `COMMERCE_ORDERS_MANAGE` — one vertical's vocabulary authored in
the kernel. Consumers spell them as string literals (`packages/catalog/src/action-contracts.ts:34-58`) because catalog did not depend on
auth. With several verticals this becomes: every vertical edits the kernel, nothing records which vertical owns a key, and a typo is a
silent deny.

## Design

### 1. Manifest (per vertical, static, typed)

```ts
// packages/verticals/src/commerce/manifest.ts
import type { PermissionKey } from "@noname/auth";

export const commerceManifest = {
  id: "commerce",
  permissions: [
    { key: "commerce:orders_view", description: "Commerce order and payment evidence read access" },
    { key: "commerce:orders_manage", description: "Cancel/fulfill orders; does not imply refunds" },
  ],
  roles: {
    "commerce:viewer": ["commerce:orders_view"],
    "commerce:operator": ["commerce:orders_view", "commerce:orders_manage"],
  },
} as const satisfies VerticalManifest;
```

Static `as const`, so the keys are literal types and the manifest is validatable at compile time as well as boot.

### 2. Validator (boot, fail-closed)

`registerVerticalManifest(manifest)` is called once per vertical during composition, before the server accepts traffic. It **rejects**,
with an error naming the vertical and the offending key:

| rule | why |
|---|---|
| key matches `^<manifest.id>:[a-z0-9_]+$` | a vertical may only declare keys in its own namespace — `catalog` cannot mint `commerce:*` |
| key does not collide with a core `PermissionKey` | a vertical may not shadow `flags:write` |
| key does not collide with another vertical's key | two owners for one name is ambiguous |
| every role's permissions are all declared by the same vertical | a role cannot borrow another vertical's permission |
| role keys are prefixed with the vertical id | same namespace rule for roles |
| at least one role grants each declared permission | an ungrantable permission is dead vocabulary — the same class of defect as an unused config leaf |

A failed validation aborts startup: an invalid manifest is a deployment error, not a runtime surprise.

### 3. What stays closed

- **Core vocabulary stays a closed union.** `PermissionKey` does not gain arbitrary members at runtime.
- Vertical keys are a separate branded type (`VerticalPermissionKey = \`${string}:${string}\`` narrowed by the manifest), and the guard
  helpers accept `PermissionKey | VerticalPermissionKey`. A hand-written string cannot satisfy that type, so the compile-time guarantee
  that exists today survives.
- **Declaration ≠ grant.** Nothing in the manifest grants anything. Grants remain roles → Keto/ZITADEL, resolved server-side per
  request. The manifest only says "this name exists and belongs to me", which is what makes a typo loud and cross-vertical impersonation
  impossible.

### 4. Enforcement that a manifest cannot provide — the cross-check test

A vertical's source can reference a permission it declared but never uses, or one it did not declare. Add a repository test:

- scan each vertical package for permission-key literals;
- assert every literal is declared by **that** vertical's manifest;
- assert every declared permission is referenced somewhere in that vertical (or in the extension that consumes it), so dead keys fail.

This is the same shape as the existing label single-source guard: cheap, and it makes the rule enforceable rather than aspirational.

## Migration (when implemented)

1. Add `VerticalManifest` + `registerVerticalManifest` to `@noname/auth` with the validation above (no behaviour change until a manifest
   is registered).
2. Move the two commerce keys out of the kernel constant file into `commerceManifest`; keep them resolvable by name so existing Keto
   scopes are unchanged (the string values are identical — this is a **home** change, not a rename).
3. Point `catalog/src/action-contracts.ts` at `PermissionKey` instead of literals (this part does not need the RFC and can land first).
4. Seed the two commerce roles from the manifest rather than hand-written lists, with a test that the seeded roles equal the manifest.
5. Delete the kernel's commerce block; the guard test then proves no vertical names another's keys.

## Rejected alternatives

- **Runtime registration without validation** (Backstage-style): opens a closed union and turns a compile error into a boot error at
  best, a silent deny at worst.
- **Central mapping only** (no manifest): keeps the kernel closed but leaves "which vertical owns this key" unrecorded, which is the
  exact defect.
- **Leaving it**: acceptable with one vertical; rejected now that more are planned.

## Sequencing note

Step 3 (catalog imports `PermissionKey`) is unblocked today and independent of the RFC — it removes the only live string-literal
consumer. The rest lands with the second vertical, which is the trigger recorded on `VER-03`.

## The second contributed vocabulary: operations

The same machinery serves one more case, decided separately as `SRV-CM-12` (`PLAN-DECIDED-WORK.md` §J): **provider operations**. A
capability never names a URL; it names a canonical operation, and a per-provider binding turns that operation into a method, a path template
and a parameter map.

This section records how the two vocabularies relate, so the implementation does not build a second registry with different rules.

### Ownership

| vocabulary | names owned by | declared where | enforced by |
|---|---|---|---|
| permissions | the vertical that needs them | vertical manifest (`permissions`, `roles`) | auth / Keto, per request |
| operations | the vertical (or capability) that needs them | **canonical ids in the contract**, bindings next to the integration | `integrations.call`, before any HTTP |

Operations are **contributed** by a vertical but their canonical ids live in `@noname/contracts`, because several providers bind the same id and
call sites must agree on its input shape. A vertical cannot invent an operation another vertical owns, and cannot bind a provider to an id
that is not in the contract.

### Rules (the same validator, applied to operations)

1. **Namespace**: provider bindings live under their provider (`stripe`, `paypal`); provider-only operations keep a provider prefix
   (`stripe:balance.read`) and never enter the canonical set.
2. **No collision**: a canonical id is declared once. Two verticals claiming `checkout.create` is a boot failure, not a merge.
3. **No dead entries**: every canonical operation has at least one binding; every binding references a known canonical id.
4. **Same shape across providers**: two bindings for one canonical operation must accept the same input shape (a test asserts it), otherwise
   the contract is a lie for one of them.
5. **Guard test**: scanning a vertical package for operation literals must find only ids declared by that vertical — the same test shape as
   the permission guard.

### What is deliberately *not* data

- Operation ids, provider paths, and input schemas are **code**. A path change is a PR with a diff, a typo is a compile error, and a unit
  test can assert "unknown operation → 403". None of it is tenant-editable, and no admin screen may expose it.
- The only tenant-scoped part is which providers a tenant **enabled** and which **connection** it holds
  (`tenant settings.integrations[id] = { connectionId, enabled }`), plus the role grants that authorise the call in the first place.

### Why not one merged manifest

They have different lifecycles and different reviewers: provider paths change when an API versions, permissions change when roles change; a
path tweak must not cost a security re-review, and a permission change must not touch integration data. One validator, two documents.

### Rejected

- **A path allowlist instead of named operations**: it still accepts caller-supplied query strings (`limit=10000`), so the parameter hole
  survives.
- **Putting the operation catalogue in Nango configuration or a database table**: unreviewable in this repo's history, untyped, and untestable.
- **Merging permissions and operations into one manifest block**: couples a security review to a provider API change.
