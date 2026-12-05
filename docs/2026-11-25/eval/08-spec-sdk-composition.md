> **CLOSED AUDIT — deprecated 2026-12-04.** This document belongs to the code-quality audit programme, now closed.
> Do not pick work from it, do not reopen findings, and do not treat its status as current.
> Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.

---

# 08 — JSON spec and code SDK: can they compose without drift?

**Date:** 2026-11-25 · **Question:** the platform is declarative (UI is JSON, rendered by `@json-render`). Can we also expose an SDK for developers — and do the spec and the SDK work together correctly, or do they become two sources of truth?

**Answer in one line:** they compose **if the SDK is a facade and a pack format over the existing catalog IR, and is never a second runtime**. The architecture already supports this; the missing pieces are a written contract, a version-pinning rule, and a security boundary — not a new subsystem.

---

## 1. What "the spec" actually is here — five distinct things

Most drift comes from calling all of these "the spec". They are separate artefacts with separate owners:

| Layer | Artefact | Stored in | Written by | Resolved by |
|---|---|---|---|---|
| Structure | layout document (element tree) | `layout` document per org | editor, agent, seed | edge → client `<Renderer>` |
| Vocabulary | component types + host-only validation | `@noname/catalog` | platform / pack author | `validateCatalogElement` |
| Verbs | action names + param schemas + contracts | `@noname/catalog/actions` | platform / pack author | `executeAction` handler map |
| Logic | machine definitions (JSON) | `machines` domain, `*.json` | platform / vertical | XState runner |
| Content | entries bound through `$state` | `content` documents | CMS / import / agent | edge `$state` merge |

Evidence: the catalog package calls itself "the single node-safe definition of what a block is", explicitly because the client, the catalog bundler, and the eval service must not disagree (`packages/catalog/src/index.ts:7-16`). Component schemas and action schemas are merged into `catalogComponentSchemas` / `catalogActionSchemas` (`packages/catalog/src/index.ts:31-36`, `packages/catalog/src/actions.ts:13-25`). Layout keys are enumerated in `packages/layout-defaults/src/index.ts:2-7`; a key not listed there is tenant-owned.

That is already an IR with three consumers. It is the reason an SDK *can* be additive rather than parallel.

---

## 2. Where the two doors meet — three seams, not one

```
   agent / editor  ──writes──►  layout document  ──validated against──►  catalog (Zod)
                                                                          ▲
   developer SDK  ──writes──►  layout document  ──────────────────────────┘
                  ──ships───►  catalog pack (components + actions) ───────┘
                                        │
                                        ▼
                              Renderer resolves type → registry entry
```

1. **Authoring seam (spec SDK).** A typed builder emits the *same* layout documents the editor writes, validated by the *same* Zod schemas. No new format, no second validator. `validateCatalogElement` (`packages/catalog/src/index.ts:95-111`) is the server-side answer to "is this block legal", and the eval service reuses the identical function (`packages/eval/src/checks/manifest.ts:51-141`, `packages/eval/src/checks/actions.ts:74`).
2. **Capability seam (pack SDK).** A developer ships new types/verbs as a pack. This machinery exists and is running: `POST /api/tenants/:id/components` accepts source, enqueues a build, and compiles it to a module-federation remote (`packages/server/src/domains/tenant/routes/components.ts:11-24`, `packages/server/src/domains/tenant/adapters/bundler.ts:63-77`). The client merges packs into one registry at load (`packages/client/src/catalog-loader.ts:150-197`), including `extensions`, `marketplace[]` and `private` remotes from the manifest (`packages/server/src/domains/tenant/ports.ts:8-15`).
3. **Versioning seam (release).** The catalog URL is projected from the release artifact rather than the stored manifest when a pointer exists: `GET /:id/catalog` overrides `private.url/hash/version` from the release's `client_bundle` (`packages/server/src/domains/tenant/routes/catalog.ts:17-30`, `packages/server/src/domains/release/pointer-service.ts:128-147`). That is exactly the mechanism needed to pin spec ↔ catalog versions per tenant, and it is already wired.

---

## 3. What is genuinely missing (and it is not architecture)

### 3.1 The pinning rule is implicit, not enforced
Seeded layouts already carry `catalogueVersion` in `meta.seed` (`packages/server/src/domains/documents/services/layout-defaults.ts:26-67`), and the catalog manifest carries `platform.version/hash`. But a layout document does not *require* the catalog version it was authored against, so a spec built for pack v1 can render on v3 with no error. **Rule to adopt:** every persisted layout carries `catalogVersion` and, for marketplace blocks, `packVersions`; publish fails if a referenced type is absent at that version.

### 3.2 Unknown types fail silently
`mergeRegistries` warns on overwrite (`packages/client/src/catalog-loader.ts:70-84`) and `loadRemoteRegistry` returns `null` on failure (`:94-107`), so a missing pack degrades a page instead of failing a publish. For a developer SDK this is the wrong default: a typo in a block name must be a build error, not a blank section in production.

### 3.3 Two validator paths, one contract
Client validation and eval validation share the catalog, which is good. But the *publish* path does not run the eval vocabulary check before a layout goes live; the check exists and is opt-in (`packages/eval/src/checks/manifest.ts:51-141`). Promoting `M5.vocabulary` + `actionChecks` to a mandatory publish gate is the single cheapest correctness win available.

### 3.4 The security boundary is the real blocker
Tenant-supplied component source is checked by a **regex denylist** — `child_process`, `node:fs`, `eval(`, `Function(` — plus a 100 KB cap and a 120 s build timeout (`packages/server/src/domains/tenant/adapters/bundler.ts:9-31`). The compiled remote is uploaded to a **public** S3/R2 base URL (`packages/server/src/domains/tenant/adapters/r2.ts:37-53`) and executed inside the storefront page origin via module federation. A repo-wide search for `Content-Security-Policy`, `script-src`, `frame-ancestors` returns **zero matches**.

Consequence: today, anyone who can publish a component gets **arbitrary JavaScript with full DOM, cookie and token access on every visitor's session** of that tenant. A regex denylist is not a sandbox (`fetch`, `WebSocket`, `document.cookie`, `localStorage` are all permitted). Before an SDK is sold or documented, one of these must be true:

- **CSP with nonce/hash + `script-src` limited to the platform and a signed pack origin**, plus `connect-src` allowlist; or
- packs execute in a **sandboxed iframe / worker** and talk to the host through a narrow message protocol; or
- packs are **reviewed and signed** centrally, with `integrity`/signature verification before `registerRemotes` (the `signing` package already exists in-repo).

Shipping a "developer SDK" without one of these converts a product gap into a supply-chain incident.

---

## 4. The contract I would write down (v1, one page)

```ts
// Pack manifest — what a developer publishes
type PackManifest = {
  name: string;            // npm-style, scoped: @acme/storefront
  version: string;         // semver
  peer: { "noname.catalog": "^1" };  // the IR version it was built against
  components: Array<{ type: string; props: ZodType; slots?: string[] }>;
  actions: Array<{ name: string; params: ZodType; contract: ActionContract }>;
  capabilities?: string[];  // what the pack may call; enforced server-side
  integrity: string;        // digest of the built remote
};
```

```ts
// Spec header — what the editor and SDK both write
type LayoutDoc = {
  catalogVersion: number;
  packVersions?: Record<string, string>;
  elements: Record<string, { type: string; props: unknown; children?: string[] }>;
};
```

Four rules make drift impossible:

1. **One writer per artefact.** The SDK never touches Postgres or the model layer; it calls the same HTTP API the editor and agent call (`PUT /api/tenants/:id/catalog`, layout/content endpoints). Otherwise permissions, audit and release pinning are bypassed.
2. **Publish-time vocabulary check.** A layout referencing a type absent from the pinned catalog fails publish, not render.
3. **Additive-only pack changes within a major.** Removing/renaming a type is a major bump; tenants pin majors.
4. **Unknown type = explicit placeholder.** Render a visible "block unavailable (pack x@y)" node in preview, and fail the publish gate.

---

## 5. Verdict

| Question | Answer | Confidence |
|---|---|---|
| Can a code SDK and the JSON spec coexist? | Yes — same IR, same renderer, same validators | High |
| Does the machinery exist today? | ~80%: catalog schemas, pack compilation, MF loading, manifest, release pinning | High |
| Can we expose a *public* SDK today? | No — no auth/scopes for third-party code, no signing, no CSP, no published contract | High |
| What is the hardest part? | The execution sandbox for pack code, not the API surface | High |
| What is the cheapest first release? | Spec-authoring SDK (typed builders + validators) that emits existing documents; zero new runtime | High |

The developer SDK is not a second platform. It is the **catalog pack format plus a typed facade over the existing API** — and the platform already built most of both. The part that is genuinely new is the trust boundary around executing other people's code.

---

## Evidence index

| Claim | Where |
|---|---|
| Catalog is the single IR for client, bundler, eval | `packages/catalog/src/index.ts:7-16` |
| Component + action schema registries | `packages/catalog/src/index.ts:31-36`, `packages/catalog/src/actions.ts:13-25` |
| Server-side element validation | `packages/catalog/src/index.ts:95-111` |
| Layout catalogue keys / tenant-owned rule | `packages/layout-defaults/src/index.ts:2-7` |
| Tenant source compile → MF remote | `packages/server/src/domains/tenant/adapters/bundler.ts:63-77` |
| Source denylist, 100 KB, 120 s | `packages/server/src/domains/tenant/adapters/bundler.ts:9-31` |
| Compiled bundle on public R2 base | `packages/server/src/domains/tenant/adapters/r2.ts:37-53` |
| Client merges extensions/marketplace/private | `packages/client/src/catalog-loader.ts:150-197` |
| Manifest shape | `packages/server/src/domains/tenant/ports.ts:8-15` |
| Release-projected catalog bundle | `packages/server/src/domains/tenant/routes/catalog.ts:17-30` |
| Per-tenant pointer + channels | `packages/server/src/domains/release/pointer-service.ts:128-147` |
| `catalogueVersion` on seeded layouts | `packages/server/src/domains/documents/services/layout-defaults.ts:26-67` |
| Eval reuses catalog for vocabulary | `packages/eval/src/checks/manifest.ts:51-141` |
| Component publish requires TENANT_MANAGE | `packages/server/src/domains/tenant/routes/components.ts:11-14` |
| No CSP anywhere in repo | repo-wide grep for `Content-Security-Policy` → 0 matches |
