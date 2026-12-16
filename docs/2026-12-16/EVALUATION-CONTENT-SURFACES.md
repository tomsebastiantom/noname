# Evaluation — Pages, Layout templates and Content entries

**Status:** **Evaluation only. No implementation approval; no product code changed for this assessment.**
**Date:** 2026-12-16 (America/New_York).
**Verified baseline:** `main @ a6542179`, clean working tree at evaluation time.
**Related:** [Content UX review](./UX-REVIEW-CONTENT-ENTRIES.md), [Pagination RFC](./RFC-API-PAGINATION.md), [Implementation sequence](./IMPLEMENTATION-SEQUENCE.md).

## Question

Do Layout templates and Pages have the same problem as Content entries? Are they all different kinds of content that should be merged into one `All content` panel? What is the best way forward?

## Bottom line

**They are related, but they are not one kind of content and should not be merged into one record table.** They should share the same UX system and, where a list can grow, the same server-side pagination contract. Their data models, columns, actions and editors remain distinct.

There is, however, a real underlying model collision today: **routing Pages and CMS `page` content entries are both stored as documents with type `page`**. That ambiguity should be removed before building a unified content search index or a polished entries list. The right direction is:

> **Keep one shared `documents` store, but give each document family its own dedicated `type` and owning contract. Present separate Entries, Routes and Layouts workspaces that share the shell, patterns and primitives — not one heterogeneous row list. The operator vocabulary is three words: a Content entry is authored data, a Layout is presentation, and a Route is a public path + locale that renders through them.**

## Canonical naming — simpler than the earlier draft

The earlier “page target” wording put an internal implementation split into the operator model. That was too confusing. Moving forward, use one clear vocabulary:

| Term | Plain meaning | What it is not |
|---|---|---|
| **Content entry** (or **Entry** in the Content workspace) | One authored record validated by a content type schema. `Page` is one content type inside Entries. | It is not a URL and not a layout. |
| **Layout** | One presentation template/spec, versioned and published. | It is not authored content or a route. |
| **Route** | One public path in a locale, with what renders there: a Layout and optional Content entry. | It is not a separate content type, not a second “Pages” panel and not a raw tree node. |

**The product should not show “URL tree”, “routing page”, “page target” or “page binding” as separate destinations.** Those are implementation words describing how the current two-layer storage is wired. The operator sees **Routes**: for example, `/products/demo-sneakers` in `en-US` uses the `product-detail` Layout and the Blue Sneakers Content entry. A page key can remain an internal identifier; it is not something an editor should have to type or understand.

**Storage still uses the shared document model.** A Route should be a platform-owned reserved document type (for example, a `route` record) with its path/locale and layout/content references. The existing `page_tree/main` array and the binding-shaped `type:"page"` rows are legacy shapes to replace in the clean cutover, not concepts to expose in the new UI. If multiple paths need to share one binding, that can remain an internal optimisation; it must not add a “page targets” workspace or another term to the main navigation unless a real product need proves it. Tenant content types still get separate reserved-name protection.

### Scalability and flexibility check — one Route record per path/locale

**It does not remove the capabilities the current model has.** Multiple paths can still render the same Layout/content; different locales can resolve different content or layout; a Route can render without a Content entry; Layouts and Content entries keep their own draft/publish/version/ownership rules. Per-route records actually remove today's coarse constraints: the single `page_tree/main` array must be loaded and scanned in memory for path resolution, rewritten in full for any edit, and has no per-route concurrency control. One addressed record per path/locale allows a direct indexed lookup, independent edits, per-route status/history, and cursor-paged admin lists.

There is no inherent architectural ceiling that makes this less flexible than the current array. The conditions that must be designed, rather than assumed from the `route` type name alone:

- **Hot-path lookup and uniqueness.** The route resolver must query by `(org_id, locale/path, environment/status)` through a matching unique/partial index; it must not list documents and filter them in application memory. Canonicalise path/locale consistently (leading/trailing slash, case, translation behavior) before enforcing uniqueness. In the shared documents table that can be an expression/index over route JSON fields, or a route-specific schema/table if constraints or volume justify it. The document kind alone does not create the index or constraint.
- **Publish and edit atomicity.** The old tree is one document: one save changes all mappings together. With individual Routes, define whether each Route publishes independently or a site-wide routing change is one reviewed batch. Per-route immediate publication is simpler and supports independent edits; if the product needs an all-or-nothing site routing snapshot, use an explicit versioned publish batch rather than reverting to one giant document. Existing document versioning/snapshots remain available.
- **Shared layout/content references.** If two routes or locales point at the same Layout or entry, a change to that Layout/entry applies to both by reference. There is no content duplication unless the operator intentionally creates a different binding. If a shared reusable binding becomes a product requirement, it can be an internal target referenced by routes; it need not leak into the operator vocabulary. Validate that referenced Layout/content exist and handle retire/unpublish explicitly; this is reference integrity, not a limitation introduced by per-route storage.
- **More advanced routing later.** Query/param segments, wildcards, domains, devices, A/B experiments or redirects need route-specific fields and a resolver algorithm. Storing each Route as its own typed record makes adding fields, validation and precedence rules easier than extending an untyped array inside one document. Redirects remain their own resource; do not overload them as a route status.
- **Very large route counts/high read volume.** Postgres can index and keyset-page a large route table. If storefront resolution later reaches very high QPS, cache resolved routes at the edge/CDN or add a derived lookup table; the shared document record remains the source of truth. A separate microservice/database would only be considered on measured need, not because routes are separate records.
- **Flexible shapes must remain validated.** JSON-backed document storage gives extensibility, but each reserved type still needs one validator/owner. Do not expose arbitrary `data` editing as the route UI. This is a discipline requirement, not a loss of flexibility from the document split.

**Verdict:** for the expected product direction, one Route record per path/locale in the shared document store is more scalable and at least as flexible as the current single-array model. It becomes a poor choice only if implemented as generic unfiltered document listing/writing without path indexes and uniqueness constraints, or if multiple URLs must always share one editable binding and that reuse cannot be represented by references. Both are solvable design details, not reasons to keep the overloaded `page` type or the monolithic array.

## Shared store, dedicated type — what “split” means

The original polymorphic-document idea is the right long-term foundation: **one document envelope/infrastructure, with each `type` identifying one clearly owned shape**. We do not need a new database, a new document subsystem, or a table per content type. For this product the best default is:

- keep the existing shared `documents` row and its shared identity/org/version/status/placement machinery;
- use distinct type names for distinct document families — for example schema-driven content `page` / `product`, presentation `layout`, and a platform-owned `route` carrying its path/locale and layout/content references;
- let each type have one owning service/validator/read DTO/editor; only that owner writes its `data`;
- reserve platform-owned type names so a tenant content type registration can never claim `route`, `layout`, or another system type.

In this vocabulary, `route` is **not a new infrastructure “document type layer”**; it is one reserved value in the existing `documents.type` discriminator, with its own small definition and owner. The split we recommend is therefore about **semantic ownership**, not physical separation. A dedicated relational table is an optional future choice only if routing gains enough relational constraints to justify it; it is not required for the long-term model. The earlier “or its own first-class table” wording was an option, not the recommendation.

## What the four things actually are

| Operator surface | What it really represents | Shape / expected scale | Editing job |
|---|---|---|---|
| **Content entries** (`/admin/content`) | Authorable content records whose fields come from a content type schema (`page`, `product`, `auth_provider`, etc.) | Many types and potentially millions of rows | Find, create, edit, publish arbitrary schema-driven fields |
| **Layout templates** (`/admin/layout`) | Presentation documents with a json-render `spec`, optional content reference, segment/version and draft/publish state | Usually a smaller set of templates/variants, but still an unbounded API list | Edit a layout spec and publish it |
| **Routes** (currently split across **Pages** `/admin/pages` and **URL tree** `/admin/pages/tree`) | In the target vocabulary: public path + locale, its Layout and optional Content entry. Today implemented as one `page_tree/main` array mapping paths to binding rows keyed by an internal page key. | Define what renders at which URL, and open its Layout or Content entry. |

A storefront URL resolves today through **path → URL tree entry → binding row → layoutRef + contentRef**. Those two middle hops are internal storage. The target user model collapses them into one **Route**: path + locale, with a Layout and optional Content entry. They are related resources, not rows of one content type.

### A Route is the URL mapping

**A Route is the complete operator concept.** A complete row shows Path, Locale, Layout, optional Content entry, Status and Updated. Example: `/products/demo-sneakers` (`en-US`) is a Route using the product-detail Layout and the Blue Sneakers Content entry. Internally it may resolve via a page key, but the key is not a user-facing column or form field. Do not split the visible model into “Routes” plus “page targets”.

## Important finding: the current storage model conflates two of them

This is static-code evidence, not just naming:

- `packages/server/src/domains/documents/services/pages.service.ts:77-82` lists **all** documents with `type: "page"` and keeps rows whose `data.layoutRef` is a string as routing pages.
- `upsertPage` writes a document with `type: "page"` and only `{ layoutRef, contentRef }` data (`pages.service.ts:133-176`).
- `upsertMainTree` writes the separate single document typed `page_tree` (`pages.service.ts:91-131`).
- The generic content routes and the registered `page` content type also store CMS page entries as documents of type `page`; comments in `packages/server/src/domains/documents/http/routes/pages.ts:57-60` explicitly say a routing row is its own resource and previously collided with content updates.
- The seed confirms the intended relationship: it creates a `page` content entry with title/body, then a routing row keyed `home` whose `contentRef` is `page:<content-entry-id>` (`packages/seeding/src/profiles/platform/index.ts:616-638`). Those are two different rows and should stay two concepts.

**Consequences of the shared type:** the Content entries screen for type `page` can include routing-only rows that do not match the page content schema (their label falls back to the key, and title/body are absent). A new content search projection indexed by content type would mix route metadata into content search unless explicitly excluded. More seriously, the routing upsert replaces the row's `data` with only `{layoutRef, contentRef}`; if a routing key ever equals a content row key, the same row can be read or written through the wrong concept. The generic content save is likewise not shaped for routing metadata. These are structural risks in code; no live corruption or data loss was observed in this evaluation.

### Recommendation: split the model first, not the UI only

- Make a Route its own reserved platform document kind in the existing shared `documents` store — for example `route` — carrying the URL path/locale, `layoutRef`, optional content reference and status/ownership. Replace both the current `page` binding rows and the single `page_tree/main` array; reserve content type `page` strictly for authored Page entries. Do not create a parallel table/service unless a later requirement justifies it.
- Update the storefront path resolver, route/layout/content APIs, seeds, contracts and tests together. Remove the old shapes. The owner has already ruled out compatibility shims or backfill for this pre-release dev work: a forward migration with deliberate dev reset/recreate and seed is acceptable.
- Build the Content search projection after this split, so it indexes only real content entries. Do not special-case away routing rows inside the search query; fix the ownership.
- A later route editor should use layout/content pickers instead of a raw text `layoutRef`/`contentRef` input. That is a separate UX improvement, not required to establish the model boundary.

## What is wrong in the current panels

They do have a shared family of problems, although they are not the same severity as Content entries:

| Surface | Observed static-code issues |
|---|---|
| **Content entries** | Type picker instead of entry master list, narrow `max-w-2xl` / `max-w-4xl`, split list/form, no real paging/search/filter/sort, schema/save collision described above. Fully covered by the Content UX review. |
| **Pages / routing bindings** | List cap `max-w-3xl` (768 px), create form placed above the table, raw key/layout/content-ref columns, lower-case status badges, `window.location.href` row navigation, no search/filter/sort/pagination. `listRoutingPages` fetches all `type:"page"` documents, filters and sorts by key in memory. The detail form is `max-w-xl` and accepts free-text layout/content refs. |
| **Layout templates** | List in a `Card max-w-2xl` (672 px) with Template, Status and yes/no Content ref. `listLayouts` loads the server list and then de-duplicates/sorts client-side; no server page contract. Detail is capped at `max-w-4xl` and exposes raw JSON in a textarea — a list/IA issue is separable from the bigger future question of layout authoring UX. |
| **URL tree** | Entire map edited as a stack of full-width cards in `max-w-3xl`; every entry is added/removed locally and the whole tree is saved in one request. Entry ids are exposed as editable fields, and many URL mappings would make the page very long and hard to scan. It is not a paginated list of independent records and should not be forced into that shape. |

All three list views also repeat at least some title/description chrome that the admin shell already owns. Content UX proposed full-canvas, one-header patterns that can be reused for Routes and Layouts, but the domain-specific differences above still matter.

## Options considered

| Option | What it means | Verdict |
|---|---|---|
| **A. Merge Content entries, Pages and Layouts into one `All content` table** | One heterogeneous list of content rows, routing bindings and layout specs; one create action | **Reject.** Rows have different identities, data shapes, publish rules, validation, actions and editor destinations. Mixed columns would be empty for most rows, mixed sort/search would be misleading, and it would put the existing model collision into the main UI. Common “type” filters cannot fix different resource kinds. |
| **B. Leave everything as separate legacy panels and only redesign Content entries** | The three panels remain unrelated; Pages and Layouts keep their narrow cards and raw inputs | **Reject as end state.** It misses shared chrome, naming and list problems and makes operators jump between inconsistent admin experiences. It also delays resolving the `page` model collision. It can be an internal ordering, not the product end state. |
| **C. One Content-style area, separate workspaces for Entries / Routes / Layouts, shared interaction system (recommended)** | A coherent navigation area with clear labels; each workspace shows its own resource and editor; common list/paging/toolbar patterns and cross-links between related records | **Recommended.** Keeps domain boundaries and truthful controls while giving operators one mental model and one visual language. |
| **D. Rename only, no model split** | Call the current Pages panel “Routing” but keep storing under type `page` | Not sufficient. Naming helps users but search, content listing and write ownership remain conflated. |

## Recommended information architecture

**Navigation area:** group these under one Content-oriented area with distinct subviews/tabs: **Entries**, **Routes**, **Layouts**. The exact top-level label can be settled in a small naming pass; `Content` is the natural umbrella for editors.

1. **Entries** — the full-width searchable cursor-paged master list from the Content UX review. `page` content is one type here; routing rows are not content entries and must not appear here.
2. **Routes** — replace both the operator-facing **URL tree** and the binding-only **Pages** screen. A route row shows Path, Locale, Layout, optional Content entry, Status and Updated. Search path/layout/content and filter status/layout; apply the shared cursor pager when the list grows. Opening a route gives a full-width editor for path/locale, Layout and optional Content entry using selectors, not a raw key. There is no separate page-target navigation item.
3. **Layouts** — keep separate from content search. Use the shared page shell and table conventions, with a real list DTO/page contract when it grows, but do not add content-only filters merely for symmetry. Template name, segment, status, used-by-route count, updated are more useful columns than the current yes/no “Content ref”. Raw JSON authoring is a separate design track.
4. **Do not present the path map as an entry table.** A Route list is not a Content entries table. It must not paginate a single `page_tree/main` document as though each row were independently stored and saved. For long-term scale, one individually addressable Route record per route is the clean target: it can have a unique path constraint, per-route ownership/status, cursor indexes and safe concurrent edits. If the route count remains small, the current single-document save may be an accepted interim implementation limitation — but calling it Routes does not change that data shape.

**Cross-links:** From a route, open its layout and referenced content entry; from a layout or entry, show where it is used (or a simple “Used by routes” link). This is more useful than flattening the models because it preserves the relationship the editor is actually trying to understand.

**Shared UI principles, domain-owned screens:** one header from the shell, full canvas, compact tabs or subnavigation, status/draft-publish clarity, common loading/empty/error states, same table typography/hover/focus, same client cursor paging helper. Columns, filters, validation, actions and editors remain specific to the resource.

## What to include in the scope and sequence

- **Before Content backend/search build:** approve and perform the routing-row model split. Treat it as a prerequisite of the Content Postgres projection and entries list, not as a CSS task after they ship. It can run alongside the shared pagination foundation once decisions are frozen, but the Content list/search lane depends on it.
- **Content UX RFC:** remains the workstream for the Entries workspace (D1–D6). Do not silently add Routes and Layouts redesign into an already proposed content scope; either extend it explicitly or approve a sibling UX review for site-structure workspaces. The pagination foundation applies to their APIs when their lists can grow.
- **Layouts and Routes:** can be separate lanes with their own editors/contracts after the model split and shared pagination/client helper exist. Do not let them edit the Content entries schema or page-route files concurrently.
- **No compatibility/backfill:** if the model split is approved, change the document kind/API/seed directly. Do not keep reading old `type:"page"` routing rows in production code or add dual read/write. Dev data may be recreated/seeded.

## Suggested decision

1. **Do not merge the records into one table.** Only Content entries are schema-driven content; Routes are URL bindings, Layouts are presentation specs.
2. **First fix the model collision** between content `page` and routing `Pages`, direct clean migration/reset, no shim.
3. **Then present one coherent Content-area UX with Entries, Routes and Layouts as three distinct workspaces sharing the same primitives. Do not expose page targets or URL tree as additional concepts.**
4. **Run a dedicated UX review for Routes/Layouts** if the owner wants their visual redesign included; this document is only an evaluation and does not approve implementation or expand the current RFCs automatically.

## Why this is the long-term recommendation

### Why the collision existed

`documents` is a deliberately polymorphic store: one table and shared version/status/event plumbing hold layouts, platform settings, content entries, assets and other document kinds (`docs/2026-11-28/AUDIT-190-RECONCILIATION.md`, SRV-CX-02 notes content, layouts, pages, assets and forms all write through the shared row). That was useful early: one persistence/versioning path avoided a table per feature. Routing pages were modelled as platform documents of type `page` before/alongside tenant content types, and a later registered content type also called `page` reused the same `type` value. The HTTP path collision was fixed in L56 by moving route writes to `/routing/pages/:pageKey`, but the underlying rows remained the same kind.

The problem is therefore not “polymorphic tables are bad”. It is that **one discriminator value maps to two incompatible shapes, owners and write rules**. A discriminator must identify one invariant, not two concepts that happen to share an English word.

### Why separating routing rows is best for long-term scalability

- **Search quality and cost:** the Content search projection can index every row whose type is a registered content type. Routing bindings are neither content fields nor searchable copy. Keeping them in type `page` requires an exclusion rule (`layoutRef` absence/presence) that every query must remember and that can silently pollute results, ranking, counts and indexes.
- **Correct writes and permissions:** content entries use schema validation and draft/publish workflows; routing bindings currently use a different write scope and an overwrite/auto-publish path. Separate document kinds let each handler own its data, validators, audit, events and cache invalidation. Generic content updates cannot target a routing row just because its key matches.
- **Truthful APIs and pagination:** a Content list can promise that every row belongs to its content type and has a label. A route list can have its own stable row (`route key/path -> layout -> content -> status -> updated`) with route-specific filters and keyset indexes. Separate types mean the shared pagination/client machinery is actually shared; the domain contract is not bent to fit two shapes.
- **Lower long-term complexity:** one conditional filter is cheap today, but every future consumer (search, webhooks, bulk actions, references, usage reports, exports, permissions, AI tools) must know the hidden rule. Making the type boundary correct once removes that cross-cutting special case. Indexes/partitions can also target the high-volume content kinds independently from the small routing set.
- **Cost now versus later:** this is pre-release, and the owner has ruled out compatibility layers/backfill. A direct new kind or a dedicated table with dev reset/reseed is much cheaper now than after external clients, saved URLs, search indexes or integrations depend on the overloaded type. This is a correctness prerequisite to the new Content backend, not a scalability micro-optimisation.

**Scope of the split:** keep the shared `documents` table and its proven machinery if it fits. “Split” first means a reserved `route` document kind with its own validated data shape; a separate relational table is warranted only if routes acquire enough relational constraints/query needs to justify leaving the document plumbing. We do not recommend a new service, database or microservice.

**Guardrail to prevent a repeat:** platform-owned document kinds and tenant-defined content type names must occupy separate namespaces, or content-type registration must reject reserved names. A new reserved route type still collides if a tenant can later register a type with the same string. The long-term invariant is “a document type name has one owner” enforced at registration/migration, not a list of hard-coded exclusions in UI code.

### Why the UI grouping is a separate, lower-risk decision

Sharing navigation and interaction patterns is an information-architecture choice, not required for database correctness. One Content-style area with **Entries / Routes / Layouts** reduces discovery cost and gives editors consistent behaviours, which is good for a growing product. But if user testing shows these are different jobs owned by different roles, keeping Routes/Layouts as adjacent top-level areas with the same design system is also valid. The durable rule is: **share the shell, table/pager primitives and language; do not share a record list or force common columns.**

### Alternatives and confidence

| Alternative | Why it loses or when it wins |
|---|---|
| Keep both shapes under type `page`, rely on every caller filtering `layoutRef` | Cheapest diff, but preserves the ambiguity in content APIs, search, indexes and future consumers. Reject as long-term state. |
| Add an internal `kind` discriminator and keep the same public type | Better than implicit shape checks, but all generic content paths must still know to filter and validate; it is mostly relabelling the same collision. Only consider as an interim step if a typed route document kind is somehow blocked. |
| Separate reserved document kind (recommended starting point) | Clears type ownership while retaining document version/status/event infrastructure and minimal migration. Best balance now. |
| Dedicated relational table for routes | Strongest typed columns/FKs/queries; more plumbing and may duplicate version/event work. Choose it if route modelling becomes relationally rich, not merely for aesthetics. |
| Model routes as ordinary content-type entries | Reuses authoring but gives structural runtime bindings the wrong schema/lifecycle and lets content editors change routing fields freely. Reject. |
| Merge all records in one UX/API | Mixes unrelated invariants; see Options A–D above. Reject. |

**Confidence:** high that route records must not remain indistinguishable from schema-defined `page` content, and high that separating them before a search projection is cheaper and safer. Medium on the exact persistence shape (`route` document kind first, dedicated table only if justified) and on the exact navigation grouping/name. Those are refinable after approval; the ownership boundary is the important long-term decision.

## Evidence and limits

- Static inspection at clean `main @ a6542179` (`packages/client/src/admin/components/{pages/PageEntryAdmin.tsx,pages/PageTreeAdmin.tsx,layout/LayoutEntryAdmin.tsx}`, their actions/data clients, labels/specs; `packages/server/src/domains/documents/services/pages.service.ts`, routes/pages.ts, content routes; seeds in `packages/seeding/src/profiles/{platform,commerce}/index.ts`; contracts/documents.ts).
- No runtime walk, mutation or data inspection was performed for this assessment. Width values are Tailwind maxima from the source, not screenshot measurements. Structural collision is inferred directly from the shared document type and write paths; no data corruption is claimed.
- No product code, schema, migration, test or RFC approval was changed for this evaluation.
