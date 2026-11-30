# RFC — Layout catalogue and ownership (shared chrome vs tenant pages)

> **Status:** **Implemented locally 2026-11-20** · **Date:** 2026-11-16
> **Owner:** platform
> **Supersedes:** the layout data step in [`PERMISSION-PROJECTION-RFC.md`](./PERMISSION-PROJECTION-RFC.md) §9.6 and
> step 5 ("optional seed") of [`TENANT-PROVISIONING-RFC.md`](../2026-11-12/TENANT-PROVISIONING-RFC.md).
> **Removes, on implementation:** `.tools/platform-layouts.sql`, `TENANT_DEFAULT_LAYOUT_ORG_ID`, the
> `defaultLayoutSourceOrgId` parameter, **and every existing layout document** (all orgs, all statuses).
> This is a pre-launch reset, not a data migration: no dump, no archive, no compatibility path. The
> catalogue and the seed are the source of truth for the rebuilt state.
> **Related:** [`PLATFORM-CONSOLE.md`](../2026-11-12/PLATFORM-CONSOLE.md) ·
> [`SCHEDULES-RFC.md`](../2026-11-14/SCHEDULES-RFC.md) · `skills/spec-driven-ui`
>
> **What landed (local):** `@noname/layout-defaults` (catalogue + moved product specs), owner-aware
> `layout.resolve` with surface gating, `ensureLayoutDefaults` (tenant keys only), provisioning switched to
> it (source-org copy and env removed), login branding moved to `tenant_settings` with server-side
> injection and a settings-backed branding form, `seed:demo` writes only `home` + branding, and
> `pnpm layouts:reset` / `pnpm layouts:reconcile`. The reset was run locally: 34 layout documents deleted,
> 3 tenants rebuilt with exactly `home`, platform org zero, `productDocs=0`. `seed:demo:full` then restored
> the demo `home`, commerce pages and branding without writing a single product layout. Browser walk passed:
> storefront, product page, login, admin, an admin panel, layout admin and the platform login page; a
> branding change written to settings rendered on the next login request (then restored).

**In one paragraph.** Every org-facing page is a layout document, and today every layout — including the
admin shell, every admin panel, the login page and `no_access` — is copied into every org. That is why a
new panel has to be backfilled into all tenants, and why the platform org was "repaired" with a SQL file.
The mistake is not that tenant pages are per-org documents; that part is right. The mistake is treating
**product chrome** as tenant data. This RFC gives layout keys an **owner**: product-owned keys resolve from
one shared, versioned core with no per-org copy; tenant-owned keys stay per-org documents; the platform
console uses the same core. A code-owned catalogue defines the required keys, the owner, and the default.
`login` is the one page that *looks* common but carries tenant data; this RFC moves that data to settings
so the page can be shared too. The cutover is a pre-launch reset: the old layout documents are deleted and
rebuilt from the catalogue and the seed, with no migration or compatibility path.

| Decision | This RFC |
|---|---|
| Product chrome (`admin_shell`, admin panels, `no_access`, editor, **login**) | one shared core, no per-org copy |
| Login branding | tenant data in `tenant_settings`, injected into the shared login spec |
| Tenant pages (`home`, tenant-created pages) | per-org documents, materialized defaults, tenant edits |
| Platform console | shared core; platform org holds **zero** layout documents |
| Required set and ownership | code-owned catalogue (`@noname/layout-defaults`) |
| Removed | source-org copy, `TENANT_DEFAULT_LAYOUT_ORG_ID`, `.tools/platform-layouts.sql`, and all existing layout documents (reset) |
| Tenant-page upgrades | versioned defaults + overlays (F) remain the long-term improvement |

---

## 1. Problem

The platform has an **implicit** layout contract and four mechanisms trying to satisfy it: a copy loop in
provisioning, a SQL file for the platform org, `seed:demo` for the demo org, and the edge's hard-coded
`no_access` fallback. None of them states the thing that actually matters:

> **For each layout key, who owns it, and where does a given org get it from?**

Copying a set cannot answer that. Ownership can.

### 1.1 Four failure modes

1. **New tenants inherit a tenant, not a default.** Provisioning copies the published rows of a source org
   (`TENANT_DEFAULT_LAYOUT_ORG_ID`, falling back to `ZITADEL_DEMO_ORG_ID`). The source is the demo tenant:
   a mutable org whose rows a designer can edit or archive. The "default" is whatever that org looks like
   at the moment a tenant is created.
2. **Existing orgs never receive a new key.** A template added to the code reaches the demo org only
   because `seed:demo` re-runs, and the platform org only because someone remembers the SQL file. Existing
   tenants get nothing, and nothing reports the gap.
3. **"Exists" is not "published".** The copy loop treats any row for `(key, segment)` as present, including
   drafts and archived rows. The `documents` unique index is on `(org_id, type, key, segment)`, so a create
   would also fail — the correct operation on a draft/archived row is *publish*, not *create*, and the
   current code does neither.
4. **Common chrome is copied N times.** `admin_shell`, every `admin_*` panel, `no_access` and
   `visual_editor` are product UI. Nothing about them is tenant-specific, yet each is a document inside
   every org. A new panel means a backfill; a fix to the shell means N copies to reconcile; the platform
   org needs a hand-written SQL copy. `login` is copied for a different reason — its branding is tenant
   data trapped in the spec — and is fixed by moving that data to settings (§5.10). This is the failure
   the other three are symptoms of.

### 1.2 What it looks like in practice

```
tenant "acme" created
  provisioning: list(demoOrg, published) → create each in acme → publish
  demo org has no admin_billing (key not invented yet)     → acme has no admin_billing

release adds admin_billing
  seed:demo runs against demo org                          → demo has admin_billing
  platform console /admin/billing                          → 404 (platform org never got it)
  acme /admin/billing                                      → 404 (nothing backfills existing orgs)

designer edits demo org's admin_shell
  next tenant created                                      → gets the edited "default"
  existing tenants                                         → keep their old copies
```

### 1.3 Evidence in the current code

| # | Observation | Where |
|---|---|---|
| 1 | Provisioning copies published base-segment layouts from a source org | `packages/server/src/domains/tenant-registry/provisioning/service.ts:328-373` |
| 2 | The source defaults to the demo org, overridable by env | `provisioning/service.ts:332-336` |
| 3 | No manifest of required keys or ownership exists; the only list is the client route table | `packages/client/src/platform-routes.ts:35-185` |
| 4 | The platform org's set is maintained by hand in SQL | `.tools/platform-layouts.sql` |
| 5 | No reconcile/backfill for layouts exists | `rg "reconcile" packages/server/src` → no layout hits |
| 6 | A draft or archived row satisfies the "already exists" test | `provisioning/service.ts:340-346`; the `layouts.list` call omits the `published` status filter |
| 7 | An empty source is recorded as `done`; the tenant is marked `ready` | `provisioning/service.ts:339-360` |
| 8 | Materialized documents carry no origin | layout `data` holds `spec`/`renderAs`/`shellRef` only |
| 9 | The demo org is both a tenant and the de-facto template store | `packages/seeding/src/profiles/platform/index.ts:289-359` |
| 10 | Every layout key is org-scoped by construction, with no `owner` concept | `packages/server/src/domains/documents/schema.ts:34-92` |
| 11 | Login branding is stored in the login layout spec itself | `packages/client/src/admin/login-branding.ts`; `demo-specs.ts:35-64` |
| 12 | No test asserts that a provisioned org can render every route | provisioning tests assert created rows and step status, never renderability |

### 1.4 The bug is ownership, not just the source

Replacing the demo org with a perfect "template org" fixes failure mode 1 and leaves 2–4 untouched. The
catalogue fixes the required set, but if every entry is still copied into every org, common chrome still
drifts and the platform org still needs a special copy. **The fix has to say which keys are tenant data
and which are product UI.**

---

## 2. What exists today

| Concern | Current mechanism | Gap |
|---|---|---|
| Which template a URL needs | `ROUTE_TABLE` in `packages/client/src/platform-routes.ts` | client-only; server provisioning cannot read it |
| Which shells/fallbacks are mandatory | `shellRef` in layout `meta`; `no_access` hard-coded in the edge | implicit; not enumerable |
| Default content of a key | the demo org's published rows | mutable tenant data; demo copy |
| Materialization | provisioning copy loop | copies the set, cannot verify the set |
| Platform org | `.tools/platform-layouts.sql` | manual, untested, drifts |
| Existing tenants | nothing | new keys never arrive |
| Ownership | no such concept | every layout is a tenant document |
| Readiness | `steps.layouts = done` if the loop did not throw | an empty or incomplete copy is "done" |
| Origin/version | none | cannot answer "which default is this?" |

### 2.1 Three owners, not two

| Owner | Examples | Where it belongs | Edited by |
|---|---|---|---|
| **Tenant** | `home`, CMS pages, tenant-created pages | the org's documents | tenant admin / editor |
| **Product** | `admin_shell`, `admin_*` panels, `no_access`, `visual_editor`, `login`, account pages | one shared, versioned core | deploy |
| **Platform** | `admin_platform` (product UI for operators) | the same core, `platform` surface | deploy |

`login` is product-owned because its **structure** is product UI; its **branding** is tenant data and
lives in `tenant_settings` (§5.10). That is the same split as the provider list, which already comes from
settings rather than from the layout.

"Tenant-specific" is not the same as "everything a tenant sees". A tenant sees the admin shell and admin
panels; those are product UI. Only pages whose content the tenant owns should be per-org documents.

### 2.2 The three layers, kept apart

| Layer | Owns | Changes with |
|---|---|---|
| **Key + owner** | which keys exist, and whether they are product or tenant | code |
| **Default spec** | what a product key looks like; what a tenant key starts as | build artifact |
| **Layout document** | the org's editable, publishable page | tenant editor (tenant keys only) |

### 2.3 Terminology

- **Tenant / org** — the isolation unit (`org_id`). This is what "per client" usually means here.
- **ZITADEL client** — an OIDC application. It has no layouts; it is not a tenant.
- **Product-owned key** — product UI, shared by every org; not tenant data.
- **Tenant-owned key** — a page whose content the tenant owns; one document per org.
- **Shared core** — the versioned, code-owned definition of product-owned keys. Not an org, and not read
  from another tenant.

---

## 3. The contract

| # | Invariant | Consequence |
|---|---|---|
| **C1** | Every **catalogue** key has an owner (`product` or `tenant`) and, for product keys, a surface (`tenant`/`platform`); keys outside the catalogue default to tenant-owned. The required set is code-owned and enumerable | a missing required key or an unclassified catalogue key is a build failure |
| **C2** | Product keys resolve from the shared core; tenant keys must resolve to a **published** document in the org for serving (the editor may preview a draft) | common UI ships once; a tenant that cannot render is not `ready` |
| **C3** | Resolution is org-scoped for tenant keys and core-scoped for product keys; no cross-org reads | tenancy is intact; "shared" means a global artifact, not another tenant's row |
| **C4** | Tenant edits are authoritative. Product keys are read-only unless an explicit fork creates an override; no process overwrites an override | no silent global rollout, no lost tenant work |
| **C5** | Tenant copies and product overrides record their origin (`coreVersion`, content hash) | drift and future upgrades are computable |
| **C6** | The platform console uses the same core with the `platform` surface; it is not a special copy path | the SQL file disappears; platform drift is impossible by construction |
| **C7** | One model only: the old per-org copy path is deleted, not disabled. There is no compatibility flag or dual-read branch | the wrong pattern cannot come back through a config toggle |

C2–C4 are why this is not "read-through defaults for everything" (option E): only product UI is shared;
tenant pages stay documents, and the core cannot silently overwrite an override.

---

## 4. Options

| Option | Where defaults live | Per-org copies | Reaches existing orgs | Verdict |
|---|---|---|---|---|
| **A. Source-org copy** | demo tenant's documents | every key | no | reject — current state |
| **B. Catalogue, copy every key** | code | every key | reconcile | fixes provisioning, still copies chrome |
| **C. Shared core + tenant copies** | code (core) + code (tenant defaults) | tenant keys only | core: deploy; tenant keys: reconcile | **recommend** |
| **D. Template org + reconcile** | a platform-owned org | every key | reconcile | viable later; not now |
| **E. Unversioned read-through** | code / current build | none | automatically at read | reject — global rollout |
| **F. Versioned defaults + overlays** | immutable versioned artifact | overlays only | per-org pinned update | target for tenant pages |

### 4.1 Option A — source-org copy (today)

**How it works.** Provisioning lists the source org's published layouts (base segment), creates each in the
new org, and publishes it. The source is configured by env and defaults to the demo org.

**Good.** No new package, no new data, works today, and the tenant can edit its copy immediately.

**Why it fails.** The source is a tenant (mutable); the set is not the required set; drafts/archived rows
are misread; existing orgs are never updated; the platform org needs a second mechanism; nothing records
origin; common chrome is copied into every org.

### 4.2 Option B — catalogue, copy every required key

**How it works.** A code catalogue defines every required key and its default. Provisioning materializes
all of them; reconcile backfills missing keys; `meta.seed` records origin. This is the previous draft of
this RFC.

**Good.** The required set is executable; the demo org stops being the source; existing orgs can be
backfilled; provisioning fails loudly instead of marking an empty copy `ready`.

**Why it is not enough.** It still treats `admin_shell`, every admin panel, `no_access` and
`visual_editor` as per-org documents. A new panel still needs a backfill into every tenant. A product fix
still means N stale copies. The platform org still needs its own copies (now via reconcile instead of
SQL). It fixes **provisioning** but not **ownership**.

**Verdict.** B is a strict subset of C and survives inside C for tenant-owned keys. Do not ship it alone.

### 4.3 Option C — shared core + tenant-owned copies (recommended)

**How it works.**
1. The catalogue assigns every key an owner. Product-owned keys (`admin_shell`, `admin_*`, `no_access`,
   `visual_editor`, account pages) live **once** in `@noname/layout-defaults`, versioned with the release.
2. `layout.resolve` gains an owner-aware path: a tenant key resolves to the org's document; a product key
   resolves to an **org override if one exists**, otherwise to the shared core.
3. Provisioning materializes only **tenant-owned** keys (`home`). Product keys, including `login`, are not
   written to new orgs at all.
4. Reconcile backfills tenant-owned keys for existing orgs. It does not touch product keys except to report
   legacy copies.
5. The platform org needs **no** layout documents: `admin_shell`, `admin_platform`, `no_access` and `login`
   resolve from the core, and the platform's branding is settings data.

**Good.**
- A new admin panel ships once and appears everywhere on deploy — no backfill, no reconcile.
- The platform SQL file disappears, and the platform org cannot drift from the product.
- Tenant pages remain ordinary documents with publish, audit, permissions and release pointers.
- The model matches how mature platforms separate shared UI from site content (§9).
- The change is smaller than full overlays: one fallback branch and an `owner` field, not a merge engine.

**Cost / limits.**
- Product keys are no longer editable **as layouts** by tenants. That is a product decision: admin chrome
  and `no_access` should not be tenant-editable. Branding stays editable as settings, not as a layout
  (§5.10). Where a tenant genuinely needs a structural variant, it requires an explicit **fork** (C4) — a
  later feature.
- **`login` requires the branding move in the same change**, not later: its branding currently lives in
  the spec, so sharing it without moving branding would drop tenant branding or recreate the copy problem.
  §5.10 is the design; §7 is the reset. This is the one piece of scope that is easy to underestimate.
- The shared core must be versioned with the bundle that renders it. Until release records carry a core
  version, the server's core is the source; the same caveat as B applies, but the surface is smaller
  (product chrome only).
- Existing per-org chrome copies shadow the core until the reset deletes them (§7.2). That is why the reset
  is part of this RFC, not a later cleanup.
- **Login branding and the reset ship together**; there is no half-state to preserve.

### 4.4 Option D — template org + reconcile

**How it works.** A platform-owned org (or reserved org id) holds the canonical default documents;
provisioning copies from it; operators edit defaults in the existing editor.

**Good.** Copy stays in documents; operators can fix defaults without a deploy.

**Why not now.** It needs a non-tenant identity and edit surface, and a data-only default set can diverge
from the catalog bundle. It also does not remove the copies — it only makes their source cleaner. If
"edit product defaults without a deploy" becomes a requirement, this is the path, but the catalogue and
ownership model still come first.

### 4.5 Option E — unversioned read-through

**How it works.** No copies at all: every key resolves from the current build, and an org stores only its
edits. A key appears everywhere the moment it ships.

**Good.** Zero drift; no migration; one place to fix a default.

**Why reject.**
- **A default edit becomes a global rollout.** ZITADEL is the clean example: orgs without an override
  follow the instance default immediately. Layout changes would bypass the release gate.
- **The default comes from the server's build, not the tenant's bundle.** A tenant pinned to an older
  release could receive a default that references a component its bundle does not ship.
- **It changes the read and publish model for tenant pages**, where edits, audit and release pinning are
  real. That is option F, and it needs versioning first.

Unversioned read-through is rejected; **shared core for product keys** is the narrow, safe version of the
same idea, because product keys have no tenant edits to preserve.

### 4.6 Option F — versioned defaults + per-org overlays (tenant-page target)

**How it works.** Defaults are an immutable, versioned artifact; a tenant document stores only its overlay
plus `baseDefaultVersion`; resolution applies the overlay to the org's **pinned** default; a new default
version surfaces as an explicit update with a three-way merge, Shopify-style; reset deletes the overlay.

**Good.** No copies, new default versions are explicit, tenant edits are preserved, and a broken tenant
default can be fixed once.

**Why not now.** It is a different layout domain for tenant pages: overlays, a merge function, a pinned
default version, an editor that distinguishes inherited from local fields, and a publish flow for a patch.
It is the right target for `home` (and tenant-created pages) once tenant-key upgrades matter, and it is
independent of the product-chrome fix.

### 4.7 Recommendation

**Adopt C. Keep F as the tenant-page target. Drop B as a standalone model; its catalogue and
materialization survive inside C for tenant keys. Reject A and E. Keep D as a later option only if
operators need no-deploy edits to product defaults.**

**This is a one-way cutover, not a compatibility layer.** The old pattern — per-org copies of common
keys, a source org as the default, the platform SQL repair — is retired in the same release. There is no
dual-read path, no "legacy mode" flag, and no `until` marker to keep both models alive. The reset (§7)
deletes the old data once; after it, the catalogue + shared core is the only model.

| If the priority is... | Choose | Cost |
|---|---|---|
| Stop copying common chrome, fix the platform org | **C** | owner field, one fallback branch, layout reset |
| Fix provisioning only, ship fastest | **B** | common chrome stays per-org; platform still needs reconcile |
| No copies anywhere, per-tenant default updates | **F** | read/publish model change for tenant pages |
| Edit product defaults without a deploy | **D**, on top of C | a non-tenant org and edit surface |

---

## 5. Design — option C

```
                    @noname/layout-defaults (code)
                     │ owner=product        │ owner=tenant
                     ▼                      ▼
              shared core             default specs
                     │                      │
                     │                 provisioning / reconcile
                     │                      ▼
                     │               org documents (tenant keys)
                     ▼                      │
        layout.resolve(orgId, key) ◀────────┘
          product → org override? → core (pinned)
          tenant  → org document → 404
                     │
                     ▼
        edge schema → permission projection → renderer
```

### 5.1 Package and ownership

New package `@noname/layout-defaults`:

- depends on `@noname/shared`, `@noname/catalog` (login form messages) and `@noname/documents` (`specProps`);
  no server, no client, no seeding. The original "only `@noname/shared`" claim was aspirational and is corrected
  here rather than by moving the helpers, because both are plain data (LAY-05);
- exports `LAYOUT_CATALOGUE`, `LAYOUT_CATALOGUE_VERSION`, `entriesForSurface(surface)`,
  `productEntry(key)`;
- is imported by `@noname/server` (resolution, provisioning, reconcile), `@noname/seeding` (demo seed),
  and a client test that checks route coverage.

It cannot live in `@noname/seeding` (seeding depends on `@noname/server` → cycle) or in
`@noname/catalog` (that package owns component schemas, not page compositions).

`seed:demo` imports tenant defaults from the catalogue and writes **only tenant-owned** keys. It must stop
writing product layouts into the demo org: if the demo needs a customized shell/panel, that is an explicit
override, not a copy. The demo org is a consumer, not the definition.

The catalogue is **not** a seed script. The server imports it to resolve product keys; seeding imports only
the tenant-owned defaults (and the demo's own tenant content). Shared admin chrome is therefore never
"seeded" into an org — not even the demo org. It is resolved from the core, exactly as it is for a new
tenant.

### 5.2 Entry shape

```ts
// packages/layout-defaults/src/catalogue.ts
export const LAYOUT_CATALOGUE_VERSION = 1;

export type LayoutOwner = "product" | "tenant";
export type LayoutSurface = "tenant" | "platform";

export interface LayoutDefault {
  /** Template name used by ROUTE_TABLE, shellRef and the edge fallback. */
  key: string;
  /** Who the layout belongs to. Product keys are shared; tenant keys are per-org documents. */
  owner: LayoutOwner;
  /** Initial document spec (tenant owner) or the shared definition (product owner). */
  spec: Record<string, unknown>;
  renderAs: "standalone" | "shell" | "panel" | "editor";
  shellRef?: string;
  /** Which surfaces require this key. Product keys can serve both. */
  surfaces: readonly LayoutSurface[];
}
```

Rules:

- **`owner` is the important field.** It decides whether the key is a document per org or one shared
  definition.
- The catalogue is exactly the **required** set — not an allowlist. A key that is not in the catalogue is
  treated as tenant-owned and resolves from the org's document (this is how tenant-created layouts keep
  working). Experimental or demo-only layouts stay in seeding.
- `renderAs: "panel"` requires `shellRef`; `renderAs: "shell"` must not set one.
- Every `shellRef` must be a `product` entry with `renderAs: "shell"` on the same surface.
- **No `since`, `until`, or retirement flag.** The catalogue is the current required set. Adding a key is
  an entry plus a reconcile; removing one is a normal release that deletes the entry and migrates or
  deletes its documents. There is nothing to keep alive in the meantime.

### 5.3 Classification (v1)

| Key(s) | Owner | Surfaces | Why |
|---|---|---|---|
| `home` | tenant | tenant | storefront page; tenant content |
| `login` | product | tenant, platform | product structure; branding is tenant settings (§5.10) |
| `admin_shell` | product | tenant, platform | chrome; no tenant content |
| `admin_home`, `admin_dashboard`, `admin_orders`, `admin_users`, `admin_scope`, `admin_agents`, `admin_login`, `admin_content`, `admin_layout`, `admin_pages`, `admin_pages_tree`, `admin_account_security`, `admin_flags`, `admin_audiences`, `admin_replay`, `admin_traces`, `admin_analytics`, `admin_integrations` | product | tenant | product UI; no tenant content |
| `account_security`, `account_notifications`, `account_communication_preferences` | product | tenant | product UI; no tenant content (branding is data, not layout copy) |
| `visual_editor` | product | tenant | editor chrome |
| `no_access` | product | tenant, platform | permission fallback; product copy |
| `admin_platform` | product | platform | operator console panel |

Two classification decisions are deliberate:

- **`login` is product-owned**, with branding moved to `tenant_settings` in the same change (§5.10). The
  login spec becomes a shared structure whose props are overlaid from settings at resolve time; a tenant
  changes a handful of values,
  not a layout. This is the last common page to stop being a per-org copy.
- **Account pages are product-owned.** They contain generic account copy; if a tenant later needs branded
  account pages, that is an override (fork) or a settings-driven prop, not a full copy.

The completeness test derives the required set from `ROUTE_TABLE`, shells and `no_access`, and asserts
every key has exactly one owner and the surfaces are consistent.

The catalogue's `home` is a neutral starter. `seed:demo` may replace the demo org's `home` with demo copy
(the "Summer sale" block, product links) because `home` is tenant-owned; that is a tenant customisation, not
a change to the default.

### 5.4 Resolution

`layout.resolve(orgId, key, segment)` becomes owner-aware:

```
entry = catalogue.byKey(key)
if entry is undefined:
    return org document ?? null                 // tenant-created key: tenant-owned by default

if entry.owner == "tenant":
    return org document ?? null                 // serving uses the published row; editor may read a draft

// product
override = org document for (key, segment)      // serving uses it only when published
if override exists: return override
return sharedCore(key, coreVersionFor(org))     // spec + renderAs + shellRef
```

- The shared core is a global artifact (code), **not** another org's row; C3 holds.
- An unknown key is tenant-owned by default, so a tenant-created layout keeps resolving. If a later
  catalogue entry takes the same key, the catalogue wins and the tenant document becomes an override
  (reported by the reset, not silently ignored).
- The org override is checked first, so a tenant that explicitly forked chrome keeps it (C4). A
  draft override does not serve publicly; the editor's existing draft-aware preview may read it, but the
  published site uses the core until the override is published.
- `segment`: product keys do not support variants in v1. A variant lookup for a product key falls back to
  the base core, and the test asserts no product variant is seeded.
- On the core path, `renderAs` and `shellRef` come from the entry. An override keeps its own metadata, but
  a fork must keep the same `renderAs` (a tenant cannot turn a panel into a shell).
- **Surface gating.** A product entry is eligible only for an org of a matching surface; the edge passes
  `tenant` or `platform` based on the host. A tenant host asking for `admin_platform` resolves to null
  (and then the projection's `no_access` fallback), not to the platform panel.
- The edge's `no_access` fallback resolves through the same path, so it works even in an org with zero
  layout documents.

### 5.5 Materialization (tenant keys only)

```ts
ensureLayoutDefaults(orgId, surface, { dryRun }): Promise<{
  created: string[];
  present: string[];
  conflicts: { key: string; status: "draft" | "archived" }[];
  missing: string[];
}>
```

```
required = entriesForSurface(surface).filter(e => e.owner == "tenant")
rows     = layout.list(orgId)                 // all statuses/segments
for entry in required:
  row = rows[(entry.key, "default")]

  if !row:
      create + publish with meta.seed {catalogueVersion, hash}
  else if row.status == "published":
      present
  else if row.status == "draft" and row.meta.seed.hash == hash(entry.spec):
      publish                                   // resume a crashed materialization
  else:
      conflict                                  // never clobber
```

`missing` (a required tenant key without a published row) and `conflicts` drive readiness. Product keys
are **not** materialized; if a row exists for one, it is an override (or a legacy copy to migrate).

After the login-branding move, the required tenant set is `{ home }` for a tenant and `{}` for the platform
org. A fresh tenant therefore has exactly one layout document, and the platform org has none.

### 5.6 Reconcile

```
pnpm layouts:reconcile --dry-run
pnpm layouts:reconcile --dry-run --org <orgId>
pnpm layouts:reconcile --apply
pnpm layouts:reconcile --apply --org <orgId>
```

- iterates active tenants (excluding the platform org), then the platform org;
- materializes tenant-owned keys only;
- reports, per org: `created`, `present`, `conflicts`, `missing`, and `productDocs` (product-key documents,
  which must always be zero — a non-zero count means the reset or the seed is wrong);
- `--apply` audits `platform.layouts.reconciled` with counts and `dryRun`;
- idempotent; never updates an existing document (C4).

`productDocs` is an invariant check, not a migration signal: after the reset, any product-key document is a
bug, not a tenant's work to preserve.

### 5.7 Provisioning readiness

- the catalogue is imported at boot; "no catalogue configured" is not a runtime state;
- `steps.layouts` is `failed` when `missing` or `conflicts` is non-empty, with the keys in `error`;
- the step carries `detail: { created, present, conflicts, missing }` (jsonb, no migration);
- `unknown` remains only for provisioning rows written before this RFC;
- a tenant is not `ready` until every **tenant-owned** key for its surface is published. Product keys
  cannot block readiness: they come from the core.

### 5.8 Platform org

The platform org is not a special copy path:

- `admin_shell`, `admin_platform`, `no_access` and `login` resolve from the shared core (`platform` surface);
- platform branding is settings data, exactly like tenant branding (§5.10); the platform org holds **zero**
  layout documents and is self-sufficient on a fresh install;
- `.tools/platform-layouts.sql` is deleted; an exact-set test asserts the platform org has no layout
  documents at all, not merely no product copies.

This is what makes the platform console finally symmetrical with a tenant console: both render from the
core, and both keep their own data in settings.

### 5.9 Overrides and forks (C4)

Product keys are read-only in the tenant editor by default. The escape hatch is an explicit fork:

- `POST /api/documents/layout/:key/fork` (platform or tenant admin, audited) creates an org document whose
  spec is the current core spec and records `meta.overrideOfCore {version, hash}`;
- from then on, resolution prefers the org document (C4);
- the editor lists the key as "customized" and offers "reset to product default", which archives the
  override and re-inherits;
- v1 may ship **without** the fork endpoint: all pre-reset copies are deleted (not kept as overrides), and
  no new overrides exist until the endpoint ships. That is deliberate — carrying legacy chrome edits
  forward is the dual-model state this RFC removes.

This is deliberately narrow: no per-node merge, no inherited-field UI. That is F, for tenant pages.

Write paths follow the same rule: the editor, agent patch tools and collab rooms operate on documents. A
product key with no override is read-only — opening it must say "product layout, not editable" rather than
silently creating a draft that would shadow the core.

### 5.10 Login branding is settings, not a layout

Today the branding panel rewrites `AuthLayout` / `LoginForm` props **inside the login spec**
(`packages/client/src/admin/login-branding.ts`). That is the reason `login` is tenant-specific in
practice. Split it:

- **structure** stays in the shared login spec;
- **values** move to `tenant_settings`.

```json
// tenant_settings (per org; the platform org has its own)
{
  "branding": {
    "displayName": "Yoga Store",
    "logoUrl": "https://cdn.example.com/yoga.svg",
    "footerText": "© Yoga Store"
  },
  "auth": {
    "login": {
      "layout": "split",
      "title": "Member sign-in",
      "subtitle": "Use your work account"
    }
  }
}
```

```json
// shared login spec (product defaults; one definition for every org)
{
  "root": "page",
  "elements": {
    "page": {
      "type": "AuthLayout",
      "props": { "layout": "centered", "brandTitle": "Noname", "brandSubtitle": "Platform demo" }
    },
    "form": {
      "type": "LoginForm",
      "props": {
        "logoUrl": null,
        "footerText": null,
        "views": { "login": { "title": "Welcome back" } }
      }
    }
  }
}
```

The edge resolves the shared spec and **overlays the org's settings onto those props before the schema is
returned** — same request, no client fetch, no flash. `undefined` leaves the product default, `null`
clears, a string sets. The schema is already per-tenant, so no global cache is involved.

Why this is the right split:

- Branding is data; it changes per tenant and must not fork a layout.
- It follows the same direction as auth providers: which providers are enabled, their labels and icons
  already live in `tenant_settings.auth`; login branding is the same kind of tenant configuration.
- A login improvement ships once; a branding edit is a settings write, not a draft/publish cycle.
- The platform org uses the same mechanism and keeps **zero** layout documents.

`logoUrl` stays a URL in v1, for parity with today's field; moving it to a media ref (like provider icons)
is a follow-up, not a blocker. `auth.login.layout` is a tenant preference, so it belongs in settings rather
than the shared spec.

Cutover is part of the same change (§7): the existing login documents are deleted along with every other
layout, and login branding starts from settings. There is no backfill from old specs: the demo seed writes
demo branding, every other org gets the product defaults (and can change them), and a structurally edited
old login is simply gone. This is the same reset rule as the rest of the old pattern.

### 5.11 Origin, versioning, and release coupling

Tenant copies and product overrides record:

```json
{ "seed": { "catalogueVersion": 1, "hash": "<canonical-json sha256>" } }
```

- Hash over **canonical JSON** (sorted keys), because `jsonb` does not preserve key order.
- The catalogue test requires `normalizeLayoutSpec(entry.spec)` to be a no-op, so a stored spec still
  matches the recorded hash.
- The shared core is versioned by `LAYOUT_CATALOGUE_VERSION`, shipped with the server/client release.
  Until release records carry the core version, resolution uses the current core; product keys are UI
  chrome and the compatibility risk is contained by the catalogue test (every element `type` is a
  registered component).
- Product overrides record the core version they forked from, so a later "update available" can diff
  them. That is the F mechanism, applied to chrome only if needed.

---

## 6. What this RFC removes

| Removed | Replaced by | Why |
|---|---|---|
| `.tools/platform-layouts.sql` | shared core (`platform` surface) | manual, untested, drifts |
| `TENANT_DEFAULT_LAYOUT_ORG_ID` | the code catalogue | a mutable org as default source |
| `defaultLayoutSourceOrgId` parameter | `ensureLayoutDefaults` | same |
| source-org copy loop (`service.ts:328-373`) | catalogue materialization (tenant keys) | copies a set, cannot verify it |
| **per-org copies of product-owned layouts** (including `login`) | shared core resolution + branding settings | product UI is not tenant data |
| "any row means present" check | published-state machine (§5.5) | draft/archived is a conflict |
| `seed:demo` as the implicit definition of defaults | catalogue + seeding imports it | demo is a consumer, not the source |
| `seed:demo` writing product layouts into the demo org | seeding writes tenant keys only | otherwise a re-seed recreates the copies the reset just removed |
| `layouts: unknown` on the app path | `done`/`failed` with counts | "unknown" hides a broken tenant |

**Not removed:** the `documents` table, `LayoutDocumentService`, `ROUTE_TABLE`, tenant-owned documents,
variants, the permission projection, or the release pointer. This RFC changes **who owns a key** and
where it resolves from, not the document model for tenant pages.

**Not kept:** a compatibility flag, a dual-read branch, a source-org fallback, a dump, or an `until` marker.
The old documents are deleted in the same release; nothing about the old pattern survives in the database
or in the resolver.

**What legitimately remains per-org after this RFC:**

| Document | Why it is per-org | Is it an outlier? |
|---|---|---|
| `home` | tenant content | no — the model |
| tenant-created pages/layouts | tenant content | no — the model |
| a published override of a product key | a tenant explicitly forked it **after** this RFC | no — explicit and recorded; pre-reset copies are not carried over |
| a draft/preview document | authoring state | no — never served publicly |

There is **no common key left in org scope**. A fresh tenant holds `home`; the platform org holds zero
layout documents. "Outlier" would mean a shared key that still needs per-org maintenance — the thing this
RFC removes.

---

## 7. Reset (pre-launch)

> **Assumption.** This is a side project: there are no production tenants whose layout edits must survive.
> The cutover is a **reset**, not a migration. If a real tenant exists, stop and write a migration instead;
> the rest of this RFC still describes the target, only this section changes.

**One release, one model.** The code does not keep a legacy branch for pre-reset data: the only "document
first" rule after this RFC is the **explicit override**, which is part of the new model. The old copy path
is deleted in the same release that introduces the core. There is no dump, no archive, no compatibility
flag.

### 7.1 Build the new model (code only)

1. Add `@noname/layout-defaults`; move product specs out of `demo-specs.ts`; seeding imports tenant
   defaults.
2. Add `owner` / `surfaces`; classification table and completeness test (routes, shells, `no_access`, one
   owner per key, component registry).
3. Add the owner-aware branch to `layout.resolve` (core fallback + override precedence) behind tests.
4. Add `ensureLayoutDefaults` for tenant keys and `meta.seed`.
5. Add `branding` and `auth.login` to the `tenant_settings` schema; keep the login spec on product
   defaults, overlay branding server-side at resolve time, and point the branding form at settings.
6. Delete the old paths: source-org copy, `TENANT_DEFAULT_LAYOUT_ORG_ID`, `defaultLayoutSourceOrgId`,
   product layouts in `seed:demo`, `.tools/platform-layouts.sql`.

### 7.2 Reset the layout data

```bash
pnpm layouts:reset
```

Equivalent SQL, for reference:

```sql
-- all orgs, all statuses, all segments
delete from documents where type = 'layout';
```

No dump, no archive, no backup step: the catalogue and the seed are the source of truth. This includes
tenant-owned layouts (`home`, tenant-created pages): they are rebuilt from the catalogue, so any custom
layout content in them is lost. The platform org ends with zero layouts. If experiments wrote a `branding`
or `auth.login` field under the old schema, reset that row too; the new schema starts from defaults.

A full database reset (drop, init, seed) is also acceptable pre-launch and gives the same result; the
layout-only delete is the minimum needed and keeps tenants/content that do not need re-provisioning.

### 7.3 Rebuild

1. `pnpm layouts:reconcile` (`--dry-run` first) — every active tenant gets `home` (the only tenant-owned
   key).
2. `pnpm seed:demo:full` — the demo org gets its demo `home`, branding settings and content.
3. The platform org gets **no** layouts; its branding is defaults or platform settings.
4. Verify the counts:

```sql
-- one row per tenant, zero for the platform org
select org_id, count(*) from documents where type = 'layout' group by org_id;

-- no product keys anywhere
select count(*) from documents where type = 'layout' and key <> 'home';
```

### 7.4 Verify

- A newly created tenant has a published document for `home` only, and renders `/`, `/login`, `/admin` and
  `/admin/orders` from the core plus `home`.
- The platform host renders `/admin/platform` and `/login` with zero layout documents.
- Login branding comes from settings; no login document exists.
- Any `page` / `page_tree` row whose `layoutRef` points at a key that is not in the catalogue is stale;
  re-seed or delete it before reopening (a tenant-created layout no longer exists after the reset).
- Re-running reconcile and `seed:demo` changes nothing and creates no product layouts.
- `rg "TENANT_DEFAULT_LAYOUT_ORG_ID|platform-layouts"` → no hits.

Rollback is a revert of the release plus the same reset/seed; there is no old data to restore, and none is
kept.

---

## 8. Tests and acceptance

| Test | Asserts |
|---|---|
| catalogue completeness | every route template + shell + `no_access` is covered; one owner per key; every `shellRef` resolves; every element `type` is registered |
| catalogue validation | `normalizeLayoutSpec` is a no-op; panel entries have a shell; shells do not |
| resolution: product | resolves from the core with zero org documents; `renderAs`/`shellRef` come from the entry |
| resolution: override | an org override wins; a missing override falls back to the core; no cross-org read |
| resolution: tenant | resolves only from the org's document; missing → null |
| resolution: unknown key | a tenant-created key outside the catalogue resolves from the org document |
| surface isolation | a tenant host cannot resolve a `platform`-only product key; a platform host cannot resolve a tenant-only key |
| materialization | creates/publishes tenant keys only; product keys are never written; a fresh tenant has exactly one document (`home`) |
| no tenant data in product specs | product entries contain no `brandTitle`/`logoUrl`/login-copy props; those live in settings |
| draft/archived | a draft with matching seed hash resumes; any other draft/archived is a conflict |
| readiness | missing/conflicts → `failed`; product keys cannot block |
| platform org | **zero** layout documents; console and login render from the core + settings |
| login branding | the shared login spec renders each org's `branding` / `auth.login` settings; no login document is read |
| reset | `delete from documents where type = 'layout'` plus rebuild leaves exactly `home` per tenant and zero product documents |
| reconcile | tenant keys only; `--dry-run` writes nothing; idempotent |
| origin | tenant copies and overrides carry `meta.seed` / `meta.overrideOfCore` |
| end-to-end | a fresh tenant renders every route; a new product key appears with no reconcile; a tenant key is added by reconcile |
| seed | a fresh demo seed writes tenant keys only; a re-seed creates no product layout documents |
| no leftovers | no env var, no SQL copy, no source-org reference |

**Definition of done:** C is implemented, the layout reset + rebuild was run, product chrome has no per-org
copies, the platform SQL is gone, and the browser walk from `noname-test` passes for login, storefront,
admin and the platform console.

---

## 9. OSS precedents

The split this RFC proposes — **shared UI artifact + per-site pointer/override, copies only for content
the tenant owns** — is the dominant pattern, not an invention.

| Project | Shared product UI | Per-site state | Tenant-owned content | Lesson |
|---|---|---|---|---|
| **WordPress** | theme files on disk | active-theme pointer in `wp_options`; Customizer values in `theme_mods_<theme>`; DB templates override files | posts/pages | Shared files + explicit per-site overrides; a DB override with no origin freezes the site — record origin |
| **Ghost** | theme ZIP under `content/themes` | `active_theme` setting; theme settings as keyed values | posts/pages | Shared theme, per-site settings; **no fallback theme** — a missing default must be loud |
| **Shopify** | admin/checkout are platform UI | one published storefront theme per shop | storefront theme + settings | Copy the merchant-owned surface; do not copy the platform's own UI |
| **Keycloak** | themes in the server JAR | realm stores only theme names | none (presentation only) | The purest model: shared artifact + pointer; overrides are per-file and extend `base` |
| **ZITADEL** | instance default policy | org override row, absent until customized | none | Fallback to a shared default; customization pins a copy; reset re-inherits |
| **Odoo** | module XML → DB views | DB records, `noupdate` controls reload | tenant-inherited views | Materializing shared UI into the DB needs an update/ownership rule or it rots |

Sources: WordPress [`switch_theme`](https://developer.wordpress.org/reference/functions/switch_theme/),
[`validate_current_theme`](https://developer.wordpress.org/reference/functions/validate_current_theme/),
[templates](https://developer.wordpress.org/themes/templates/templates/),
[child themes](https://developer.wordpress.org/themes/advanced-topics/child-themes/);
Ghost [custom settings](https://docs.ghost.org/themes/custom-settings),
[Admin API themes](https://docs.ghost.org/admin-api/themes/overview);
Shopify [theme architecture](https://shopify.dev/docs/storefronts/themes/architecture),
[updating themes](https://help.shopify.com/en/manual/online-store/themes/managing-themes/updating-themes);
Keycloak [themes guide](https://github.com/keycloak/keycloak/blob/main/docs/guides/ui-customization/themes.adoc),
[`DefaultThemeManager`](https://github.com/keycloak/keycloak/blob/main/services/src/main/java/org/keycloak/theme/DefaultThemeManager.java);
ZITADEL [policies](https://zitadel.com/docs/concepts/structure/policies),
[default settings](https://zitadel.com/docs/guides/manage/console/default-settings),
[login policy projection](https://github.com/zitadel/zitadel/blob/main/internal/query/projection/login_policy.go);
Odoo [view records](https://www.odoo.com/documentation/17.0/developer/reference/user_interface/view_records.html),
[data files](https://www.odoo.com/documentation/17.0/developer/reference/backend/data.html).

### 9.1 What the precedents agree on

1. **Shared UI is an artifact, not a customer row.** WordPress files, Ghost ZIPs, Keycloak JARs, Odoo
   module XML — none copies the product's own chrome into a customer's data store.
2. **The per-site thing is a pointer or an override, not a fork of everything.** A theme name, a settings
   row, a policy row. The heavy copy is reserved for content the site owns.
3. **A shared default can change without a migration; a copied default cannot.** That is the whole reason
   Keycloak needs no upgrade step and Shopify needs an update flow.
4. **Without an origin, drift cannot be detected.** WordPress's DB templates win with no link to the
   version they came from; Odoo keeps `arch_fs` only for recovery. Record the base version.
5. **A missing default must be visible.** WordPress falls back to a core theme; Ghost logs and keeps the
   admin alive but renders nothing. Neither is silent. Our provisioning must fail before `ready`.
6. **Branding and copy knobs are settings, not template forks.** WordPress's Customizer stores per-site
   values in `theme_mods_<theme>`; Ghost's custom theme settings are keyed values injected into a shared
   theme. Our login branding uses exactly that split (§5.10).

### 9.2 What not to copy

- **ZITADEL's fork-on-first-edit for chrome.** Pinning a full copy on first customization is acceptable
  for a policy; it is not acceptable for admin panels that should track the product.
- **Odoo `noupdate="1"` for shared UI.** It guarantees new shared UI never arrives — the bug we are fixing.
- **Odoo `noupdate=0` full overwrite.** It delivers shared UI by destroying tenant edits.
- **WordPress's unversioned override shadowing.** If we keep overrides, they must record their base.
- **Ghost's missing-default log line.** Honest, but not a contract; provisioning must fail first.
- **Shopify-style full copies for platform UI.** Merchant storefronts are tenant-owned; the admin console
  is not. Copying it is what created the platform SQL repair.

### 9.3 Where this RFC sits

- For **product chrome**, C is Keycloak/WordPress: shared artifact, no copy, optional override.
- For **login branding**, C is WordPress Customizer/Ghost theme settings: per-site values, shared template.
- For **tenant pages**, C is Shopify: per-org copy, because the tenant owns the content.
- **F** would make tenant pages Keycloak-like too (versioned default + sparse overlay), but that is a
  separate change and not needed to stop copying chrome.

---

## 10. Risks

| Risk | Mitigation |
|---|---|
| The reset deletes a real tenant's layout edits | Accepted pre-launch. If a production tenant exists, stop and write a migration instead; this section is the only part that changes |
| A reset runs while the old code is still serving | Deploy + reset + rebuild in one maintenance window; verify the SQL counts before reopening |
| A re-seed recreates product layout copies | `seed:demo` is changed in the same release to write tenant keys only; a test asserts a fresh seed produces zero product layouts |
| A partial reset leaves stale documents | One reset + rebuild; SQL verification (`key <> 'home'` = 0, platform = 0); no runtime flag and no dual model |
| Product core references a component the tenant bundle lacks | Catalogue test checks every element `type` against the registry; core version ships with the release |
| Branding resets to defaults for non-demo orgs | Accepted; the demo seed writes demo branding, and any tenant can set its own. No old spec is read |
| A tenant had edited the login structure | Deleted with the rest; accepted pre-launch. There is no old login doc after the reset |
| Overrides become an unmanaged fork fleet | Overrides record `overrideOfCore`; report "customized chrome" per org; reset is one action |
| Platform console breaks because it relied on a copied shell | Resolution test for the platform host with zero layout docs; browser walk |
| Editor shows keys that are no longer documents | The editor hides product keys; layout admin lists org documents only |
| Variants on product keys | v1 rejects/ignores them; test asserts none; F handles tenant-page variants |
| Core version vs pinned release | Same caveat as E, limited to product chrome; release metadata is the follow-up (§11, question 3) |

---

## 11. Open questions

1. **Tenant data hiding in shared chrome.** Login branding was the obvious case; the next audit target is
   every other product spec prop that could vary by tenant (shell title, nav labels, account-page copy,
   empty-state text). The rule is: if a prop can differ per tenant, it is settings, not spec. Add a
   catalogue test that flags `brandTitle`-style props in product entries, so this cannot creep back in.
2. **Fork policy.** Should a tenant be allowed to fork product chrome at all? If yes, who may (tenant
   admin vs platform operator), and does a fork survive product updates (override) or get merged (F)?
   C works without forks; they are an escape hatch.
3. **Core version pinning.** When release records carry `layoutCatalogueVersion`, resolve product keys at
   the tenant's pinned core version. Until then, the current core is used and every core change must stay
   compatible with the oldest bundle still served; the catalogue test is a floor, not a substitute for
   pinning.
4. **Tenant-page upgrades (F).** When does `home` (and tenant-created pages) get versioned defaults +
   overlays? Trigger: the first time a default page fix must reach existing tenants without overwriting
   their edits.
5. **Demo org conversion.** `yogastore` should become a normal provisioned tenant; the seed can still
   target it, and it no longer defines defaults.
6. **Key collision.** If a tenant-created layout key later becomes a product key, the catalogue wins and
   the tenant document becomes an override. Decide whether to rename the tenant key instead; either way,
   the reset/rebuild must report the collision rather than let it sit silently.

---

## 12. Appendix — anchors

| Concern | File |
|---|---|
| Provisioning copy step | `packages/server/src/domains/tenant-registry/provisioning/service.ts:328-373` |
| Source org env fallback | `provisioning/service.ts:332-336` |
| Provisioning layout port | `provisioning/service.ts:25-57` |
| Layouts step type | `provisioning/schema.ts:10-19` |
| Provisioning API (create, backfill, invite) | `provisioning/api.ts:24-116` |
| Documents table + unique indexes | `packages/server/src/domains/documents/schema.ts:34-92` |
| Layout create/update/publish/resolve | `packages/server/src/domains/documents/services/layouts.service.ts:24-249` |
| Published-state guard | `packages/server/src/domains/documents/services/document-guards.ts:35-40` |
| Layout metadata validation | `packages/server/src/domains/documents/services/layout-helpers.ts:43-59` |
| Edge `no_access` fallback | `packages/server/src/domains/edge/service.ts:193-208` |
| Client route table | `packages/client/src/platform-routes.ts:35-185` |
| Login branding lives in the login spec | `packages/client/src/admin/login-branding.ts` |
| Branding form (to move to settings) | `packages/client/src/admin/components/layout/LoginBrandingForm.tsx` |
| Tenant settings shape (`auth`, `seo`, `integrations`) | `packages/server/src/domains/documents/ports.ts:125-146` |
| Tenant settings defaults | `packages/server/src/domains/documents/services/tenant-defaults.ts` |
| Platform layout SQL (deleted) | `.tools/platform-layouts.sql` |
| Demo seed layouts | `packages/seeding/src/profiles/platform/index.ts:289-359` |
| Demo specs | `packages/seeding/src/profiles/platform/demo-specs.ts` |
| Platform panel spec | `demo-specs.ts:816` |
| No-access spec | `demo-specs.ts:833` |
| Permission projection RFC §9.6 (superseded note) | `docs/2026-11-16/PERMISSION-PROJECTION-RFC.md:216-226` |
| Provisioning RFC step 5 | `docs/2026-11-12/TENANT-PROVISIONING-RFC.md:133-148` |
