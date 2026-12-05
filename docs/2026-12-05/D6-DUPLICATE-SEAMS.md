# D6 — the two duplicated seams, reduced to one owner each

**Date:** 2026-12-05 · **Lane:** L15 `duplicate-seams` · **Base:** `a0a82fce` · **Scope:** RFC-BACKLOG-VERIFIED D6 only
**Ledger:** [../progress/L15.md](../progress/L15.md) · **Related:** [../2026-11-28/FINDINGS-STATUS.md](../2026-11-28/FINDINGS-STATUS.md) §10 (R3),
[../2026-11-26/RFC-CLEANUP-001-DUPLICATES.md](../2026-11-26/RFC-CLEANUP-001-DUPLICATES.md) (the "one definition, one import" rule)

---

## 1. Root cause — why two seams had two live owners

Both seams were created by the same missing decision: **where does code live that two runtimes must agree
on, when one of the runtimes is the browser and the other is Node?** Nothing in the tree answered it, so
each side was written next to its first caller.

**Seam 1 — the layout Automerge protocol.** `client/src/editor/collab/automerge-spec.ts` and
`server/src/domains/collab/automerge-spec.ts` were both live and had already drifted:

| | client copy | server copy |
|---|---|---|
| equality in the diff | `specValueEqual` (reference-first deep equal, order-insensitive) | `JSON.stringify(a) === JSON.stringify(b)` (serializes each subtree, key-order-sensitive) |
| assertion fallback | absent | `safePushLocalSpecChange` |
| sync helpers | `applyAutomergeSyncMessage`, `initialAutomergeSyncMessage` | same, plus the fallback |

So the same edit could take a different merge path on each side of the wire, and a fix in one copy
(performance, a list-CRDT assertion) silently did not reach the other. The copies existed because the
client cannot import the server (it is the app) and the server must not import the client (layering);
there was no third home, and `@noname/documents` was the only shared package with the right consumers
but did not depend on Automerge.

**Seam 2 — the ZITADEL service-account token.** The RFC 7523 `private_key_jwt` exchange existed **three**
times, not once:

1. `packages/eval/src/service-account.ts` — `createServiceAccountToken`, cached per `keyId:projectId`,
   plain `Error`, project audience (used by the eval worker and the CLI);
2. `packages/server/src/kernel/auth/zitadel-token.ts` — `buildServiceAccountAssertion` +
   `serviceAccountToken`, typed `ZitadelTokenError`, actor scope (used by agent provisioning/registry);
3. `packages/server/src/kernel/auth/zitadel/management.ts` — `signAssertion` + its own POST and cache
   (management API calls).

`@noname/auth` was the obvious owner — it already owns the other identity signature,
`signHmacIdentity` — but it is **browser-safe**: the client and the edge import its barrel, and the
token helper needs `node:crypto`. So the helper could not go in the barrel, and instead of a subpath it
was re-spun in eval. The API graph then reached the eval barrel for a node-only credential its package
does not own.

## 2. The shape

**One protocol package, one node-only auth subpath, one guard.**

- **`@noname/collab`** (`packages/collab`) owns the protocol. Dependency direction is
  `client → collab ← server`; neither runtime imports the other, and there is no cycle. Its only runtime
  dependency is `@automerge/automerge`. `specValueEqual` lives on `@noname/collab/spec-equal`, a
  dependency-free subpath, so the editor's dirty checks (history, content draft) share the rule without
  linking Automerge into their graph.
- The client and server each **deleted** their copy; the server domain barrel re-exports
  `AutomergeSpecDoc` / `applyLocalSpecToDraft` / `automergeDocToSpec` from the package so the collab
  domain's public surface is unchanged.
- **`@noname/auth/service-account`** owns the RFC 7523 exchange: `ServiceAccountKey`,
  `buildServiceAccountAssertion`, `requestServiceAccountToken` (returns a discriminated result, does not
  throw), `parseTokenResponse`, and the eval-compatible cached `createServiceAccountToken`. Server
  kernel, management, eval job and CLI all call it; each maps the result to its own error class. The
  node-only module is **excluded from the browser tsconfig** (`packages/auth/tsconfig.json` excludes it;
  `tsconfig.node.json` compiles it with `@types/node`), so a browser import of the barrel cannot even
  see it, and the guard asserts the barrel does not export it.
- The eval barrel no longer exports the token helper (or the key type); the API graph stops there.
- **Guard:** `packages/server/src/duplicate-seams-guard.test.ts` scans the repo and fails if a second
  definition, a same-named module, or a relative import of either seam reappears. On the base it fails
  **6 of 7** tests (`is defined only in @noname/collab`, `has no same-named module on either side of the
  wire`, `is imported from the package, not a relative copy`, `is defined only in @noname/collab/spec-equal`,
  `is defined only in @noname/auth`, and the eval-barrel re-export check). Style follows
  `domains/auth/http/fetch-wrapper-single-source.test.ts` (scan, then name the offenders).

## 3. Behaviour reconciliation (deliberate, not incidental)

- The canonical diff uses `specValueEqual`. For a well-formed JSON spec this is the same answer as
  `JSON.stringify` for "did it change", except that a reordered props object is now correctly *not* an
  edit, and unchanged branches compare in O(1). This is the client's documented rule
  (`2026-09-05/CLEANUP-PLAN.md` §4.4); the server copy had simply never received it. Server collab
  tests were fixtures-only, so no test encoded the stringify behaviour.
- Parameters are `object` rather than `Record<string, unknown>`: json-render's `Spec` is an **interface**
  (no index signature), so a `Record` signature would need a cast at every editor call site.
  `automergeDocToSpec<T>` returns the caller's own tree type.
- The server's `safePushLocalSpecChange` fallback is kept in the canonical module (the client copy did
  not have it — that was drift, and the room path that needs it keeps working).
- `createServiceAccountToken` keeps eval's contract exactly: project audience, 600 s default TTL, cache
  until 30 s before expiry, `{ accessToken, userId }`, and the same `service-account token exchange
  failed: <status> <description>` message. `serviceAccountToken` keeps the typed error split (a 2xx
  without a token stays a `ContractError`; a >=400 stays `ZitadelTokenError`).

## 4. Options and OSS precedent

### Seam 1 — where the protocol lives

| Option | Cost / blast radius | Verdict |
|---|---|---|
| **A. Keep two copies, add a cross-copy test** | No new surface, but the test only pins the cases it names; the equality and fallback drift is exactly what it missed | Rejected — two sources of truth; contract §3 forbids it |
| **B. `@noname/shared`** | Every worker/contracts consumer gains a WASM CRDT dependency; `shared`'s admission rule is "domain-agnostic, dependency-free helpers" (README; SHD-01 audit) | Rejected |
| **C. `@noname/documents`** | The prior recommendation for the whole R3 family (`2026-11-28/FINDINGS-STATUS.md` §10), but `@noname/workers` depends on documents; putting Automerge in the barrel puts it in the edge bundle graph | Rejected **for this module** — it owns CMS wire types, not the editor protocol; the dependency-free presence pair is already correctly there |
| **D. New `@noname/collab`** | One package manifest + a lockfile link; both runtimes depend on it | **Chosen** |

Precedent: **Yjs `y-protocols`** is a standalone package for the sync/awareness protocol consumed by
`y-websocket` (server) and client providers — the protocol is its own package, not part of the document
model. **`@automerge/automerge-repo-network-websocket` / `-storage-*`** split transport and storage from
the doc model the same way. The repo already did this for one-function packages (`packages/http`,
`packages/retry`), and `documents/collab-presence.ts` set the "dependency-free pair goes to documents"
half of the rule.

### Seam 2 — where the token helper lives

| Option | Cost / blast radius | Verdict |
|---|---|---|
| **A. Leave it in eval, re-export from auth** | One extra path; the API still reaches the eval barrel for a credential it does not use elsewhere | Rejected |
| **B. New `@noname/token` package** | New surface for one module; `auth` already owns identity signing | Rejected — more surface, no boundary gained |
| **C. Main `@noname/auth` barrel** | `node:crypto` enters the client and edge graphs; the browser build breaks or silently polyfills | Rejected — same rule as AUTH-05's fetch wrapper |
| **D. `@noname/auth/service-account` subpath** | One exports-map line; each caller keeps its own error class because the request returns a result | **Chosen** |

Precedent: **google-auth-library** exposes one `JWT`/`GoogleAuth` service-account implementation for
every Google API rather than per-product copies; **Keycloak**'s `JWTClientCredentialsProvider` is one
provider for all callers; **Spring Security**'s `JwtEncoder` is injected once. The failure-returning
`requestServiceAccountToken` + caller-owned error class follows zod's `parse`/`safeParse` split: the
transport shape is shared, the policy stays with the caller.

## 5. Rollback

- Revert the commit: the two `automerge-spec.ts` copies and the eval token helper are restored by the
  same revert, and the guard is deleted with them. The guard is the only new enforcement, so a revert
  cannot leave a half-enforced seam.
- If only the collab package must be undone: repoint the three imports (client `use-layout-collab`,
  server `layout-room`, server domain barrel) at a restored copy — no data-format change was made, so
  a merge in progress is unaffected.
- The auth subpath is additive; removing it only requires re-inlining the helper, and no stored format
  or wire protocol changed.

## 6. What this does not prove

- `pnpm -r build` and the production `tsc` emit could **not** run in this lane's sandbox: the native
  TypeScript/Biome binaries are denied file writes (`TS5033 … Access is denied`), independent of this
  change. Read-only `tsc --noEmit` is green for every touched package and for the workspace except the
  client's pre-existing missing `packages/browser-sdk/dist` declaration artifact.
- No live collab session was driven (lane rule: the coordinator owns the stack and the browser). The
  walk that would cover this change is a two-tab editor session on one layout: reorder a block in tab A,
  see it in tab B, then move a block between columns and see no duplicate element — i.e. the list-CRDT
  ops still merge through the single protocol module.
