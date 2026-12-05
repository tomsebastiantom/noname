> **CLOSED AUDIT — deprecated 2026-12-04.** This document belongs to the code-quality audit programme, now closed.
> Do not pick work from it, do not reopen findings, and do not treat its status as current.
> Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.

---

# 10 — Marketplace trust model: options for the tenant, patterns to adopt

**Date:** 2026-11-26 · **Question:** "Contracts are the enterprise tail — is that how everything works? WordPress works.
I was thinking a marketplace where vendors offer UI packs, like other marketplaces. Do we need a better trust model —
and can we adopt theirs instead of inventing?"

**Short answer:** the contract is the **tail**, not the model. A marketplace scales on **scopes + isolation + review +
revocation**, not on per-vendor contracts. WordPress is not the model to copy for a *hosted* marketplace (it is the
self-host model: no boundary, the site owner carries it). Shopify, Figma, VS Code and Cloudflare each solved a piece of
it publicly, and their primitives are commodity — **adopt the trust model, keep your own IR as the differentiator.**

---

## 1. Why a contract cannot be the marketplace model

A contract works when there are tens of partners and each has a name you can call. A marketplace has thousands of
vendors, self-serve installs, and updates that ship without you. Three things break:

| Contract assumption | Marketplace reality |
|---|---|
| You know the counterparty | You know a publisher account, created last Tuesday |
| You review each release | Vendors ship weekly, unattended |
| Breach has a named defendant | The damage lands on tenants and visitors before anyone reads clause 9 |

So the marketplace model is not "contract with everyone". It is **seven primitives that work without a relationship**:

1. **A permission manifest** — what the pack may do, declared in the artifact, shown to the installer.
2. **A boundary** — where the code runs (isolated origin, worker/VM, or not at all).
3. **Scoped credentials** — the pack never holds ambient authority; it exchanges a narrow token for one capability.
4. **Review + signature** — automated checks, human review for dangerous scopes, signed artifacts, verified hash.
5. **Install-time consent** — the tenant sees the permissions and accepts them for *their* store.
6. **Revocation and kill switch** — you can disable one version, one pack, or one vendor, globally, in minutes.
7. **Monitoring and reputation** — error rates, reports, ratings: a *signal* for ranking, never the *control*.

Everything below is an application of those seven.

---

## 2. What each ecosystem actually solved (adopt, don't invent)

| Ecosystem | What they got right | What to copy | What not to copy |
|---|---|---|---|
| **Shopify App Store** | Apps run on the **partner's origin** with **OAuth scopes**; checkout logic is **Wasm functions**, never merchant JS | Scopes shown at install; server-side apps as the default; Wasm for logic | Requires a full OAuth app platform — heavier than you need at first |
| **Figma Community** | Plugins run in a **minimal JS environment with no DOM**; a reviewed, versioned artifact | Isolated execution + a capability API over `postMessage` | Their VM is tuned for synchronous document editing; your sections are not |
| **VS Code Marketplace** | Says out loud that the extension host is **not** a sandbox; trusts the **publisher**; signs every package, scans for malware, enforces allowed-extension policy | Signing + publisher identity + org-level allowlists | Never claim "sandbox" when it is trust — they don't, and it is why they are credible |
| **Cloudflare Workers for Platforms** | **Untrusted mode is the default**; each customer gets an isolate; trusted mode is an explicit opt-in | Default-secure, opt-in-dangerous; per-tenant isolation | Vendor lock for your first version (unless you want it) |
| **Chrome Web Store** | **Permissions in the manifest**, shown before install, revocable by the user; review + takedown | The permission screen is the product surface for trust | Extension permissions are coarse; yours can be capability-level |
| **WordPress** | Massive ecosystem, **no boundary** — plugins run as PHP with the site's database credentials | Self-hosted: the operator owns the risk, so full power is defensible | For a **hosted** marketplace this is the anti-pattern; you would be carrying every vendor's blast radius |

The consistent shape: **declarative by default → isolated when it needs to run → scoped when it needs data → reviewed
and signed before it reaches a tenant → revocable after.** No ecosystem that succeeded at scale relies on a contract
per vendor, and none lets **unreviewed, unconsented** vendor JS into the host origin. Shopify's opt-in, reviewed app
embeds are the closest exception — and Shopify is actively shrinking that surface (see
[11-shopify-apps-deconstructed.md](11-shopify-apps-deconstructed.md) §3).

---

## 3. The options you give the tenant (this is the product answer)

The tenant should choose a **trust level per pack**, with the safest as the default and a clear warning on upgrade.
This is the screen the marketplace needs:

| Option | What runs | What the pack can reach | Who carries the risk | Default |
|---|---|---|---|---|
| **A. Section pack** (declarative) | Nothing — JSON rendered by platform components | Content the page already shows | Nobody — no execution | ✅ |
| **B. Verified widget** (isolated) | Sandboxed iframe on a per-pack origin | Only what the postMessage API grants, server-checked | Vendor + platform review | ✅ for UI |
| **C. Integration app** (server) | Server-side capability calls with scoped token | Their own tenant's data, through named capabilities | Vendor, under marketplace terms | ✅ for data |
| **D. Private pack** (enterprise) | Same-origin bundle, signed, private registry | Page + API as the tenant's own code | **The tenant**, under contract | ❌ never default |
| **E. Self-hosted** | Anything they want, on their own origin | Everything | **The operator** (them) | n/a |

The tenant-facing copy writes itself: *"This pack can change how your store looks. It cannot see your customers'
details."* That sentence is the trust product — and it is only true if A/B/C are structurally true.

**D is not a marketplace tier.** It is a contract tier. The moment a pack is publicly listed, D is not allowed; if a
vendor needs D, they are an enterprise partner, not a marketplace vendor.

---

## 4. The permission manifest (the artifact that makes it work)

```ts
type PackManifest = {
  name: string;                 // @vendor/size-guide
  version: string;              // semver, immutable
  kind: "section" | "widget" | "integration";
  catalogVersion: number;       // IR it was built against

  display: { title: string; icon?: string; vendor: string; docs?: string };

  // What the tenant agrees to at install. Enumerated, not prose.
  permissions: Array<
    | "content:read"            // read published content of this tenant
    | "content:write"           // create/update entries
    | "cart:write"              // add/remove lines for this visitor
    | "customer:read"           // ⚠️ named customer fields, never the session
    | "capability:commerce.orders.get"
  >;

  // How it executes — the marketplace maps this to a boundary, and refuses illegal combos.
  execution:
    | { mode: "declarative" }
    | { mode: "isolated"; entry: string; protocol: 1 }
    | { mode: "server"; baseUrl: string; capabilities: string[] };

  integrity: { algorithm: "sha256"; digest: string; signature: string };
};
```

Three rules make it a trust model rather than a form:

1. **The execution mode is not self-declared — it is enforced.** A `widget` pack cannot request same-origin execution.
   A `section` pack cannot ship JavaScript at all (the publisher tool strips it and fails the build).
2. **Permissions are checked at the capability boundary, server-side**, against the *tenant's* grant — not against
   what the pack claims. A pack with no `cart:write` gets a 403 from `commerce.cart.add`, every time.
3. **`customer:read` never means "the session".** It means a named projection (`name`, `email`) returned by a
   capability, with the tenant's own consent — never cookies, never `document`, never an admin token.

---

## 5. The pipeline (what the platform runs)

```
publish → build (no network, allowlisted imports, deterministic)
        → static checks (manifest valid, permissions known, catalog version compatible)
        → automated review (dangerous patterns, secrets, obfuscation, size, deps)
        → [human review if permissions include customer:read or capability:*]
        → sign (per version) + store immutable artifact + hash
        → list (category, version pin, changelog)
install → show permissions → tenant accepts → pin version
runtime → load in the boundary for its mode → exchange scoped token → capability checks
        → monitor (error rate, latency, reports) → revoke / roll back in one click
```

**Revocation is the load-bearing control**, and it must be real: one write disables a pack version for every tenant,
with a notice, a reason and a rollback path. A marketplace without revocation is a distribution channel for incidents.

---

## 6. What already exists in the repo

| Piece | State | Notes |
|---|---|---|
| Marketplace slot in the manifest | ✅ **Exists** | `marketplace?: CatalogManifestRemote[]` (`tenant/ports.ts:15`), loaded by the client (`catalog-loader.ts:174-182`) |
| Per-tenant manifest | ✅ Exists | `GET/PUT /api/tenants/:id/catalog` |
| Pack publish + build | ⚠️ Exists, unsafe | source → Rspack → MF remote → **public** R2 (`bundler.ts`, `r2.ts`) |
| Version pinning per tenant | ✅ Exists | release pointer + `client_bundle` projection |
| Signing primitives | ✅ Exists | `packages/signing` (used for release artifacts) |
| Permission catalogue | ✅ Exists | capabilities + Keto + action contracts |
| Review, scopes, consent, revocation, billing | ❌ **Missing** | This is the marketplace work |

So the marketplace is **not** a greenfield build: the slot, the registry, the pinning, the signing key and the
permission catalogue are already there. What is missing is exactly the trust layer described above.

---

## 7. Recommended sequence

| Step | Work | Why first |
|---|---|---|
| 1 | **Section packs (A)** — manifest, validator, CLI, listing | Safe, useful, and 80% of vendor intent; no execution at all |
| 2 | **Scopes + consent** — permission manifest, install screen, server checks | Turns a catalog into a marketplace |
| 3 | **Isolated widget host (B)** — per-pack origin, protocol, preview | The only safe home for novel UI |
| 4 | **Review + signing + revocation** | What makes listing defensible |
| 5 | **Integration apps (C)** — OAuth-style connect, scoped tokens, webhooks | The revenue tier for real vendors |
| 6 | **Billing / payouts / rankings** | Commercial layer, not trust layer — last |
| — | **Private packs (D)** | Contract tier; never listed |

**Do not build D into the marketplace.** It is the one option that re-creates the problem this document exists to
solve.

---

## 8. The strategic point

The trust model is **commodity**: scopes, isolation, review, signature, revocation — every mature marketplace has the
same seven primitives, and copying them is cheaper and safer than inventing a scheme. Your differentiator is not the
marketplace mechanics; it is the **catalog IR**: a vendor's section is a JSON artifact that the editor, the agent and
the storefront all understand, and version pinning already exists per tenant.

That means you can ship a marketplace whose packs are *more portable and more inspectable* than a React bundle — while
using the same trust primitives everyone else uses. **Adopt their model; keep your IR.** That is the whole answer to
"we create everything from scratch": you do not need to create this part from scratch.

---

## Sources

**In-repo:** `docs/2026-11-25/eval/09-pack-trust-model.md` (tiers and the same-origin rule) ·
`docs/2026-07-25/TENANT-MF-SECURITY.md` (the original admission) · `packages/server/src/domains/tenant/ports.ts:15`
(marketplace field) · `packages/client/src/catalog-loader.ts:174-182` (marketplace loading) ·
`packages/signing` · `packages/server/src/domains/capabilities/routes.ts:26-134`.

**External:** [Figma — plugin system](https://www.figma.com/blog/how-we-built-the-figma-plugin-system/) ·
[Shopify — Functions](https://shopify.dev/docs/apps/build/functions) ·
[VS Code — extension runtime security](https://code.visualstudio.com/docs/configure/extensions/extension-runtime-security) ·
[Cloudflare — worker isolation](https://developers.cloudflare.com/cloudflare-for-platforms/workers-for-platforms/reference/worker-isolation/) ·
[Atlassian Forge — runtimes](https://developer.atlassian.com/platform/forge/runtime-reference/).
