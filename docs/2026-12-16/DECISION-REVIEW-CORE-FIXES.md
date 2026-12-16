# Decision: independent-review P0/P1 core fixes (content namespace, content list, route refs, shared-only publish)

**Date:** 2026-12-16
**Status:** implemented in the working tree (owner-approved round; no commit/push/stack/full gates)
**Scope:** documents/content admin, routes, localized publishing, legacy Routes URL alias.

## 1. Reserved content-type names are the non-schema platform kinds only

**Mechanism.** `PLATFORM_DOCUMENT_TYPES` is the platform's closed document vocabulary and includes
`auth_provider` and `notification_email`, which are platform-seeded **schema content types**. Aliasing
`RESERVED_CONTENT_TYPE_NAMES` to that list made `POST /api/documents/content-types` reject them while the
platform seed registers them; admin projection also excluded their live rows.

**Decision.** `RESERVED_CONTENT_TYPE_NAMES` is now its own explicit list (`content`, `content_type`, `route`,
retired `page_tree`, `tenant_settings`, `asset`, `layout`, `backend-logic`, `form`, `form_version`, `redirect`).
`PLATFORM_DOCUMENT_TYPES` remains the vocabulary and additionally lists `auth_provider` and `notification_email`.
`documentTypeRuleFor` still answers only for platform documents whose whole data shape is rule-driven
(`redirect`); `auth_provider`/`notification_email` keep their schema validation and specialised
auth-provider/notification runtime. Registration, namespace guard and the Content entries projection share
the single `RESERVED_CONTENT_TYPE_NAMES` list.

**Alternatives.** (a) Remove `auth_provider`/`notification_email` from the seed/registration path and make
them rule-driven singletons: rejected — they are authored per-entry content with schema fields and runtime
readers. (b) Allow content types to shadow the whole `PLATFORM_DOCUMENT_TYPES` list: rejected — it recreates
the routing/content collision for `route`, `layout` and `redirect`. Precedent: CMS type namespaces reserve
system-only names but allow code-registered content models (Strapi reserved names are storage-level; Payload
keeps collections as content).

## 2. `GET /api/documents/:type` is a standard cursor page; no offset compatibility

**Mechanism.** The generic per-type list returned a bare array with a silent `limit` default 200/max 500 and
`offset`, plus `x-content-limit/offset/truncated` headers. The admin Entries API is a separate slim read
model; full-row callers (auth provider settings, editor prefs, seeding) still needed the full rows.

**Decision.**
- Contract: `GET /api/documents/:type?limit&cursor` → `{ items, nextCursor }`, strict query (a retired
  `offset` is a 400, not ignored), default limit 50, max 200. `contentEntriesPageDtoSchema` replaces the
  array `contentEntriesDtoSchema`. No old headers or fields remain.
- Server: `ContentDocumentService.listEntriesPage` uses the shared opaque cursor codec bound to the collection
  kind and content type, `limit + 1` store query, and a new `ContentEntryListStore.listContentEntryRows`
  keyset read on live rows ordered `created_at DESC, id ASC` using the existing
  `documents_org_type_created_id_idx`. The cursor is self-contained (exact microseconds + id). Internal
  `findByType` stays as an array reader for notifications, redirects, auth providers and agents, with
  `limit` only (no offset).
- Clients: `listEntriesPage` is the only full-row client helper. auth settings and editor prefs follow the
  cursor pages; the seeding upsert helper passes `listPage: true`, and the Keto document collector follows
  cursors (seed script only). Reference and rich-text pickers now call the **admin Content entries** list
  directly with server search and Previous/Next, instead of prefetching every entry. `listEntries`,
  `loadContentAdmin`, `listContentEntries`, `loadContentReferenceOptions`, `loadContentPickerOptions` and
  their catalog actions/states are removed.

**Alternatives.** Retiring the endpoint entirely would need new full-row endpoints for auth settings and
editor prefs; converting it to the shared contract removes the legacy shape now and keeps those callers
working. Precedent: AIP-158 opaque page tokens; the repo's existing admin/layout/route list contract.

## 3. Route targets are validated on write; one path canonicalisation

**Mechanism.** `createRoute`/`updateRoute` accepted any `layoutRef`/`contentRef` string, so a route could
point at a missing, wrong-type, draft or archived target. `canonicalRoutePath` collapsed `//` at write while
`normalizeRoutePath` used by lookup did not, so `/a//b` missed a stored `/a/b`.

**Decision.**
- `normalizeRoutePath` now collapses duplicate slashes too (total: still safe for arbitrary request URLs).
  `canonicalRoutePath` validates, trims and delegates to that one normaliser; writes and
  `/api/documents/routes/resolve` therefore share one spelling.
- On create and update a route's `layoutRef` must be a build-owned catalogue layout, or a live, published
  `layout` row for the default segment. `contentRef` must be `<type>:<id>` and the row must exist in the
  org with that type, `environment: live` and `status: published`. Failures are typed `ValidationError`
  (`details.field` = `layoutRef` or `contentRef`).
- Retirement is not cascaded. Deleting/archiving/unpublishing a target later leaves the route row unchanged;
  `resolveByUrl` still returns the stored binding and the edge resolves the missing layout as absent (or the
  optional content merge as absent). A later route update re-runs validation, so it must repair the
  reference first. This is documented in `routes.service.ts` and pinned by tests.

**Alternatives.** Cascading deletes or hiding unresolved routes were rejected: a route is an independent
record and deleting a target must not silently delete URL history; read-time target filtering would hide the
misconfiguration. Precedent: referential validation at write with dangling references tolerated at read is
the usual CMS/router split.

## 4. Explicit shared-only publish

**Mechanism.** Shared (non-localizable) fields are one entry-wide slice. The client treated an unchanged
locale as a carrier because the publish contract required `locales` or `all`, so a shared-only change forced
a locale choice.

**Decision.** `PUT /api/documents/:type/:id/publish` accepts exactly one of `locales`, `all: true`, or the
new `shared: true`, plus `expectedRevision`. Shared-only validates the shared required fields and shared
schema values, writes only the shared slice (no locale slice), returns `publishedLocales: []` and the
resulting `sharedPublished` flag. The dialog has an explicit "Shared fields only" scope and no longer marks
unchanged locales as carriers/selectable for shared changes. A locale publish with pending shared changes
still carries those shared changes, as its confirmation label states.

**Alternatives.** Making `locales: []` mean shared-only was rejected: an empty list is ambiguous between
"nothing selected" and "shared only" and existing validation treats it as invalid. A synthetic field
`publishSharedOnly` or overloaded `all` was rejected for clarity. Precedent: explicit publish-scope
operations (Contentful publishes per locale; Strapi's shared fields have separate lifecycle actions).

## 5. Name sort and page size

**Decision.** Admin entries sort now includes `label` (`Name A–Z`) with the same keyset predicate and id
tie-breaker, backed by the new `0014_content_admin_label_sort_indexes.sql` indexes on
`(org_id,label,document_id)`, `(org_id,type,label,document_id)` and `(org_id,status,label,document_id)`.
The list's rows-per-page control offers 25/50/100; the page size is part of the pager query identity so a
change clears cursor history and fetches page one. The URL carries `limit` only when it differs from 50.

**Alternatives.** Sorting labels in the browser was rejected (it would only sort one page and break the
keyset contract). Keeping a fixed 50 with no control was rejected because the review flagged the documented
rows-per-page control.

## 6. Retired URL-tree view

`PageTreeAdmin`, its catalog component entry/schema, registry mapping, capability entry and labels are
deleted. The legacy `/admin/pages/tree` URL remains as an alias layout whose spec is the same `adminPagesSpec`
(Routes workspace using `PageEntryAdmin`); there is no URL-tree navigation or component.
