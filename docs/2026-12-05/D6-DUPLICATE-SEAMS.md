# D6 — the two duplicated seams, reduced to one owner each

**Date:** 2026-12-05 · **Lane:** L15 `duplicate-seams` · **Base:** `a0a82fce` · **Scope:** RFC-BACKLOG-VERIFIED D6 only
**Ledger:** [../progress/L15.md](../progress/L15.md) · **Related:** [../2026-11-28/FINDINGS-STATUS.md](../2026-11-28/FINDINGS-STATUS.md) §10 (R3),
[../2026-11-26/RFC-CLEANUP-001-DUPLICATES.md](../2026-11-26/RFC-CLEANUP-001-DUPLICATES.md) (the "one definition, one import" rule)

---

## 1. Root cause — why two seams had many live owners

Both seams were created by the same missing decision: **where does code live that two runtimes must agree
on, when one of the runtimes is the browser and the other is Node?** Nothing in the tree answered it, so
each side was written next to its first caller, and then again next to the second.

**Seam 1 — the layout Automerge protocol.** `client/src/editor/collab/automerge-spec.ts` and
`server/src/domains/collab/automerge-spec.ts` were both live and had already drifted:

| | client copy | server copy |
|---|---|---|
| equality in the diff | `specValueEqual` (reference-first deep equal, order-insensitive) | `JSON.stringify(a) === JSON.stringify(b)` (serializes each subtree, key-order-sensitive) |
| exports | sync helpers, no assertion fallback | assertion fallback, no sync helpers |

So the same edit could take a different merge path on each side of the wire, and a fix in one copy
(performance, a list-CRDT assertion) silently did not reach the other. The copies existed because the
client cannot import the server (it is the app) and the server must not import the client (layering);
there was no third home, and `@noname/documents` was the only shared package with the right consumers
but did not depend on Automerge.

**Seam 2 — the ZITADEL service-account token.** The RFC 7523 `private_key_jwt` exchange existed **five**
times, not once:

1. `packages/eval/src/service-account.ts` — `createServiceAccountToken`, cached per `keyId:projectId`,
   plain `Error`, project audience (used by the eval worker and the CLI);
2. `packages/server/src/kernel/auth/zitadel-token.ts` — `buildServiceAccountAssertion` +
   `serviceAccountToken`, typed `ZitadelTokenError`, actor scope (used by agent provisioning/registry);
3. `packages/server/src/kernel/auth/zitadel/management.ts` — a **private** `signAssertion` + its own POST
   and cache (management API calls);
4. `scripts/init/zitadel-oidc.ts` — another private `signAssertion`, same scope string as (3);
5. `scripts/init/platform-accounts.ts` — an inline block with no function at all, cloned from (1).

`@noname/auth` was the obvious owner — it already owns the other identity signature,
`signHmacIdentity` — but it is **browser-safe**: the client and the edge import its barrel, and the
token helper needs `node:crypto`. So the helper could not go in the barrel, and instead of a subpath it
was re-spun wherever a Node caller needed a token. The API graph then reached the eval barrel for a
node-only credential its package does not own.

The first version of the guard only matched `export function <name>` / `export type ServiceAccountKey`.
That is exactly the blind spot: copies (3), (4) were private helpers and (5) was not a function, so the
guard stayed green over four live copies. **A guard that pins a name is bypassed by a rename; the guard
now pins the capability.**

## 2. The shape

**One protocol package, one node-only auth subpath, one capability guard.**

- **`@noname/collab`** (`packages/collab`) owns the protocol. Dependency direction is
  `client → collab ← server`; neither runtime imports the other, and there is no cycle. Its only runtime
  dependency is `@automerge/automerge`; `@json-render/core` is a **test-only** devDependency (the
  protocol takes `object` trees; only the fixtures need the real `Spec` shape).
- `specValueEqual` lives on `@noname/collab/spec-equal`, a dependency-free subpath, so the editor's
  dirty checks (history, content draft) share the rule without linking Automerge.
- The client and server each **deleted** their copy; the server domain barrel re-exports
  `AutomergeSpecDoc` / `applyLocalSpecToDraft` / `automergeDocToSpec` from the package so the collab
  domain's public surface is unchanged.
- The package barrel is the four operations the two runtimes call (`AutomergeSpecDoc`,
  `specToAutomergeDoc`, `automergeDocToSpec`, `applyLocalSpecToDraft`). The primitives (`detect*`,
  `reorder*`, `pushLocalSpecChange`, `applySpecTreeDiffToDraft`) stay module-exported and unit-tested,
  but are not package API. The zero-caller `applyAutomergeSyncMessage`, `initialAutomergeSyncMessage`
  and `safePushLocalSpecChange` were deleted rather than kept as dead surface.
- **`@noname/auth/service-account`** owns the RFC 7523 exchange: `ServiceAccountKey`,
  `buildServiceAccountAssertion`, `requestServiceAccountToken` (returns a discriminated result, does not
  throw), `parseTokenResponse`, and the eval-compatible cached `createServiceAccountToken`. Server
  kernel, management, eval job, the CLI and both `scripts/init` tools all call it; each maps the result
  to its own error class.
- **Browser boundary, stated precisely.** The node-only module is excluded from the browser tsconfig
  and the base tsconfig excludes it, which keeps it out of the browser *program*. That exclusion does
  **not** stop an import, and the `exports` map publishes `./service-account` on purpose for Node
  callers. A browser import of the subpath is a **build failure** (`node:crypto`), not a type error; the
  guard additionally fails if any file outside `packages/{auth,server,cli,eval}` or `scripts` names the
  subpath, so `packages/client` and `packages/workers` cannot acquire it quietly.
- **Guard:** `packages/server/src/duplicate-seams-guard.test.ts`. It scans every workspace root
  (`packages`, `scripts`, `apps`, `config`, `deploy`) and every extension used
  (`.ts/.tsx/.mts/.mjs/.js`), anchored on `import.meta.url` (not `process.cwd()`), and pins:
  - **definitions**, optionally exported (`management.ts`'s private `signAssertion` is the case that
    forced this), for the protocol operations, `specValueEqual`, the token helpers and
    `ServiceAccountKey`;
  - **the capability**: which files may call `createSign("RSA-SHA256")`, which may post a `jwt-bearer`
    grant, and which may post a **ZITADEL** `oauth/v2/token` exchange. Allowlisted:
    `@noname/auth/service-account` and the FCM adapter (Google service accounts — a provider adapter,
    not a second ZITADEL implementation). A stale allowlist entry fails, so the list cannot rot into a
    no-op;
  - **import forms**: every quoted specifier (`from`, `import()`, `vi.mock()`, `require()`, `.ts`
    suffix, `../collab/automerge-spec`), not just `from "./automerge-spec"`;
  - **the arrows**: only `collab` and `server` import the Automerge runtime **directly** — the client
    reaches it through `@noname/collab`, so the protocol cannot be re-implemented against the raw
    library. Each declared arrow must still exist, so a rename cannot empty the rule; the eval/auth
    barrels stay clean.
- On the base it fails on the protocol definitions, the same-named modules, the relative imports, the
  spec-equal location, the token name, the assertion/JWT capability and the eval barrel (the first
  version measured 6/7 on `a0a82fce`); after the change it is 12/12, and adding a private copy or a
  content-anchored copy under `scripts/init/*.mjs` fails the definition/signer/JWT rules
  (mutation-checked).

## 3. Behaviour reconciliation (deliberate, not incidental)

- The canonical diff uses `specValueEqual`. For a well-formed JSON spec this is the same answer as
  `JSON.stringify` for "did it change", except that a reordered props object is now correctly *not* an
  edit, and unchanged branches compare in O(1). This is the client's documented rule
  (`2026-09-05/CLEANUP-PLAN.md` §4.4); the server copy had simply never received it. Server collab
  tests were fixtures-only, so no test encoded the stringify behaviour.
- Parameters are `object` rather than `Record<string, unknown>`: json-render's `Spec` is an **interface**
  (no index signature), so a `Record` signature would need a cast at every editor call site.
  `automergeDocToSpec<T>` returns the caller's own tree type.
- The server's `safePushLocalSpecChange` fallback was **not** preserved: it had no production caller
  (the room and the editor both apply through `applyLocalSpecToDraft` inside `handle.change`), and
  keeping an untested fallback path would have been dead surface. Its only test exercised the
  non-fallback branch, so nothing pinned the fallback either. `pushLocalSpecChange` remains as the
  tested non-draft primitive, not package API.
- `createServiceAccountToken` keeps eval's contract: project audience, 600 s default assertion TTL,
  cache per `keyId:projectId`, `{ accessToken, userId }`, same failure message. The **cache lifetime**
  is now the token's own `expires_in` (falling back to the requested TTL when the IdP omits it) rather
  than the requested TTL — a token the IdP says lives 60 s is no longer reused for 600 s. Boundary
  tests cover both the 30-second margin and the fallback.
- `serviceAccountToken` keeps the typed error split (a 2xx without a token stays a `ContractError`; a
  >=400 stays `ZitadelTokenError`) and now restores the observability the in-kernel parser had: when the
  error body is not JSON the kernel calls `noteSwallowed("platform.zitadel-error-body", …)` again, fed
  by `bodyDecoded: false` from the shared request.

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
transport shape is shared, the policy stays with the caller. The only other service-account assertion in
the repo is **FCM's** Google one (`packages/server/src/domains/notifications/adapters/push/fcm.ts`) — a
different provider, scoped to its own audience and endpoint, and deliberately left as its own adapter;
the guard names it as the one allowed non-ZITADEL signer.

## 5. Rollback

- Revert the commit(s): the two `automerge-spec.ts` copies and the eval/script token helpers are restored
  by the same revert, and the guard is deleted with them. The guard is the only new enforcement, so a
  revert cannot leave a half-enforced seam.
- If only the collab package must be undone: repoint the imports (client `use-layout-collab`, server
  `layout-room`, server domain barrel) at a restored copy — no data-format change was made, so a merge in
  progress is unaffected.
- The auth subpath is additive; removing it only requires re-inlining the helper, and no stored format
  or wire protocol changed.

## 6. What this does not prove

- `pnpm -r build` and the production `tsc` emit could **not** run in this lane's sandbox: the native
  TypeScript/Biome binaries are denied file writes (`TS5033 … Access is denied`), independent of this
  change. Read-only `tsc --noEmit` is green for every touched package; the workspace run is green except
  the client's pre-existing missing `packages/browser-sdk/dist` declaration artifact.
- **Container images are a handoff, not an edit.** `deploy/app/server.Containerfile` and
  `deploy/client/Containerfile` copy an explicit list of workspace manifests before installing. That list
  already omits several packages and relies on the `|| pnpm install` fallback, so the new
  `packages/collab` manifest is probably benign there; the integrator should add
  `COPY packages/collab/package.json packages/collab/` (and it is needed for the frozen-lockfile attempt
  to succeed rather than fall through), and the root `package.json` now declares `@noname/auth` for the
  init scripts.
- No live collab session was driven (lane rule: the coordinator owns the stack and the browser). The
  walk that would cover this change is a two-tab editor session on one layout: reorder a block in tab A,
  see it in tab B, then move a block between columns and see no duplicate element — i.e. the list-CRDT
  ops still merge through the single protocol module.
