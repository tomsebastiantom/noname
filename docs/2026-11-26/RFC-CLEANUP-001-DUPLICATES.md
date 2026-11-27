# RFC — CLEANUP-001: three duplicates, one rule

**Status:** **Implemented (2026-11-26).** All three items done; §3's prescription was corrected while building it —
see §8. Each item is independently shippable.
**Date:** 2026-11-26
**Kind:** hygiene RFC. No product behaviour changes; the risk is in the type move (§3), not the deletions.
**Found by:** [eval/01-ui](../2026-11-25/eval/01-ui.md) §14, [eval/05-sdk](../2026-11-25/eval/05-sdk-extensibility.md) §7,
and this week's preview work (which nearly added a fourth copy of the audience-key regex).

---

## 1. The rule

> **One definition, one import.** A type, a regex or a component that exists twice is not "duplication debt" to be
> tracked — it is a second source of truth, and the two copies are already diverging or will be. Delete or unify in
> the change that touches it, not "later".

The three items below are the whole backlog that the eval audit named. They are small on purpose: the point is to
make the rule enforceable, not to run a refactor week.

**Added by §9 (2026-11-26):** a type that crosses HTTP has exactly one home — `@noname/contracts` — and it is written as
a **zod schema** with its type inferred, so drift fails a test rather than a page. A cast (`as EdgeSchemaResponse`) is
the smell that a contract is duplicated or unchecked.

## 2. Item A — the dead duplicate component set

**What:** [`packages/client/src/components/index.tsx`](../../packages/client/src/components/index.tsx) (161 lines)
re-implements `Hero`, `ProductCard`, `TextBase` and `Button` with hard-coded hex colours, outside the catalog.

**Verified today:**
- no importer: `grep` for `from "../components"` / `from "./components"` / `components/index` across
  `packages/client/src` returns **zero**;
- the real implementations are catalog components, resolved through `@noname/catalog`;
- it carries a null-unsafe `props.price.toFixed(2)` ([line 56](../../packages/client/src/components/index.tsx#L56))
  that the catalog version does not.

**Why it matters:** it is tree-shaken, so it costs nothing at runtime — and that is exactly why it is dangerous. The
next reader (or agent) finds a `components/` directory, assumes it is the component set, edits it, and sees nothing
change.

**Fix:** delete `index.tsx` only. The sibling directories (`content/`, `rich-text/`, `ui/`) are live — do not delete
the directory.

**Proof:** `grep` still returns zero importers; `pnpm typecheck` and `pnpm test` pass; the built client bundle hash
changes only by removing the unreachable module.

**Do not:** port the hard-coded colours or the unguarded price into the catalog. The catalog version is correct.

## 3. Item B — the hand-duplicated contract types

Two contract types exist twice, and one copy has already lost a field.

### B1 — `CapabilityContext`

| Copy | Fields |
|---|---|
| [`server/domains/capabilities/registry.ts:4-16`](../../packages/server/src/domains/capabilities/registry.ts#L4-L16) | `orgId`, `actorId?`, `requestId`, `idempotencyKey`, **`clientAddress?`** |
| [`verticals/src/commerce/types.ts:3-8`](../../packages/verticals/src/commerce/types.ts#L3-L8) | the same four, **no `clientAddress`** |

The two handlers therefore disagree about what a capability receives. A vertical handler typed against the second
copy cannot see the address the server passes, and nothing fails: the field is simply absent from the type, so the
rate-limiting path that needs it is invisible at the type level. This is the divergence, not a hypothetical.

### B2 — `CatalogManifestRemote`

| Copy | Location |
|---|---|
| client | [`client/src/catalog-loader.ts:12-18`](../../packages/client/src/catalog-loader.ts#L12-L18) |
| server | [`server/src/domains/tenant/ports.ts`](../../packages/server/src/domains/tenant/ports.ts) (`CatalogManifestRemote`) |

Near-verbatim today. The wire shape between the manifest endpoint and the client loader is one contract with two
declarations; the first field added on one side becomes a silent mismatch on the other.

### The fix

1. Move both **contract** types into `@noname/shared` (the package both sides already depend on; `@noname/verticals`
   must **not** depend on `@noname/server` — its own source says so, and `package.json` is wrong about it today).
2. Re-export from the existing modules so no import site changes in the same commit:
   `export type { CapabilityContext } from "@noname/shared";`
3. Reconcile the divergence deliberately: the shared `CapabilityContext` keeps `clientAddress?`, and a vertical
   handler that ignores it still type-checks. Add one test that a vertical handler **receives** `clientAddress` when
   the server supplies it.
4. Then a follow-up — separate commit — removes the now-unused `@noname/server` dependency from `@noname/verticals`
   `package.json`.

**Risk and why it is still worth it:** this is the only item that can surface a real type error, which is the point —
the copies have already diverged. Do it as a **type-only** change (no logic) so the diff is reviewable line by line.

**Proof:** `pnpm typecheck`; `pnpm test`; `grep` shows exactly one `interface CapabilityContext` and one
`interface CatalogManifestRemote` in the repo (the re-exports are `export type { … }`).

### Precedent set this week (do not repeat it)

`previewAudience` needed the audience-key regex. Instead of copying `^[a-z][a-z0-9_-]{1,63}$` a second time, the
pattern now lives once in [`audiences/audience-key.ts`](../../packages/server/src/domains/audiences/audience-key.ts)
and both definition creation and the preview route import it. That is the shape every item here should take.

## 4. Item C — the stray `packages/e2e` directory

**What:** `packages/e2e/` contains only `node_modules/`. No `package.json`, no source, **nothing tracked by git**
(`git ls-files packages/e2e` → 0).

**Why it matters:** the workspace glob is `packages/*`, so a directory that looks like a package but is not one is
exactly the kind of thing that makes a newcomer (or an agent) believe an e2e package exists. The plan's "e2e tests"
language then has no home, and the next person creates a second one.

**Fix:** delete the directory. If an e2e package is wanted later, scaffold it with a `package.json` and a tracked
test in the same commit — not as an empty shell.

**Proof:** `packages/e2e` no longer exists; `pnpm install --frozen-lockfile` and `pnpm test` are unaffected.

## 5. Order

| # | Item | Why first/last | Est. |
|---|---|---|---|
| 1 | A — delete the dead component file | zero risk, zero imports to update | 10 min |
| 2 | C — delete the stray directory | zero risk, not tracked | 5 min |
| 3 | B — unify the contract types | the only behavioural surface; needs a careful type-only diff + one new test | 2–3 h |

A and C can land together; B gets its own commit so a bisect can find it.

## 6. Non-goals

- **Not** a general type-consolidation project. Only the two named contracts.
- **Not** merging `@noname/verticals` into the server, or the reverse.
- **Not** deleting the live `components/` subdirectories (`content`, `rich-text`, `ui`) — only `index.tsx`.
- **Not** renaming public exports; the re-export keeps every import path valid.

## 7. What "done" means

- `grep -r "interface CapabilityContext"` → **1**; `grep -r "interface CatalogManifestRemote"` → **1**.
- `packages/client/src/components/index.tsx` and `packages/e2e/` are gone.
- `pnpm check && pnpm typecheck && pnpm test` green.
- [`BUILD-STATUS`](./BUILD-STATUS.md) records this RFC as **BUILT** with the grep counts as evidence.

## 8. Implementation record — and a correction to §3 (2026-11-26)

**All three items are done, and the grep counts above are met:** one `interface CapabilityContext` (in
`@noname/verticals/src/commerce/types.ts`) and one `interface CatalogManifestRemote` (in
`@noname/documents/src/manifest.ts`); `components/index.tsx` and `packages/e2e/` deleted; a test proves a vertical
handler now receives `clientAddress`; `@noname/verticals` no longer declares `@noname/server` (it never imported it).

**The correction:** §3 said "move both contracts into `@noname/shared`". That is **wrong for this repo** — the shared
package's own README forbids domain types and DTOs, and requires **3+** consumers before anything moves there. Each
contract has two consumers, so shared was the wrong home on both counts. The corrected rule is *the owning package*:

| Contract | Canonical home | Why there |
|---|---|---|
| `CapabilityContext` | `@noname/verticals` (the capability contract: handlers, descriptors) | the server already depends on verticals; the dependency direction is server → contract, never the reverse |
| `CatalogManifestRemote` | `@noname/documents` (the wire types both runtimes share) | client and server already depend on it; it is a wire shape, not a helper |

Both consumers re-export, so no import path changed. The divergence was real: the verticals copy lacked
`clientAddress`, which hid the rate-limit path from typed handlers — the test added here would have failed before.

**A second finding:** the client resolves `@noname/browser-sdk` through `dist/*.d.ts` (recorded in RFC-PREVIEW-002 §8).
The same class of trap applies to type moves across packages: source exports are only seen after the owning package's
declarations exist. Here both owning packages are source-exported (`".": "./src/index.ts"`), so no build step was
needed — but that is a property to check, not to assume.

## 9. A third contract, found after this RFC (2026-11-26)

The preview-host work ran into a duplication this RFC did **not** list: the **edge schema response** existed twice —
`EdgeSchemaResponse` in `server/src/domains/edge/ports.ts` and a hand-written copy in
`client/src/platform/use-app-page-loader.ts`, applied with an unchecked `as` cast:

```ts
return res.json() as Promise<{ data?: EdgeSchemaResponse }>;
```

Adding `previewMode` on the server made the client copy one field stale, and the compiler only noticed because client
code happened to reference the new field. In the other direction it is worse: a removed or renamed server field still
compiles, and the failure becomes a runtime `undefined`.

**It does not belong in the two homes this RFC chose.** `@noname/verticals` owns capability handlers; `@noname/documents`
owns CMS wire types; neither owns the transport envelope of the edge API. `@noname/shared` still forbids DTOs. So the
third home is its own package:

| Contract | Home | Form |
|---|---|---|
| `EdgeSchemaResponse` (+ its nested `ExperienceAttribution` / `ExperiencePreview` / `LayoutRenderAs`) | **`@noname/contracts`** | **zod schema** with types inferred (`z.infer`) |

Why a **schema**, not just an interface: an interface fixes compile-time only, and the client's problem was that it
*cast* rather than checked. `z.infer` generates the type from the same source, and `edgeSchemaResponseSchema.safeParse`
turns "the server changed the shape" into a failing test instead of a blank section. Both `layout` and `shell` stay
`z.unknown()` on purpose — the renderer spec is the catalog's model, not transport's; the envelope is the contract.

**Why not codegen (OpenAPI/SDK generation):** both sides are TypeScript in one repo with one client. Codegen adds a build
artifact and a "regenerate first" failure mode without adding type safety; `z.infer` already is the generation. If the
edge API ever gets a non-TypeScript consumer or becomes a public API, this same zod schema is what `zod-to-openapi`
would publish — an additive step, not a rewrite.

**Evidence of done:** the client's copy is deleted (it imports and re-exports the contract), the server re-exports it
from `edge/ports.ts`, `packages/contracts/src/edge.test.ts` rejects drifted shapes, and the edge service test parses a
**real** response with the schema — so a server/client drift fails a test rather than a page.

**Rule going forward, added to §1:** a type that crosses HTTP has exactly one home — `@noname/contracts` — and it is
written as a schema so it can be checked at runtime as well as compile time.
