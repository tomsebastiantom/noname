# Implementation — localized draft/published content (L3 LOCALE)

**Status:** implemented in the lane working tree, uncommitted; no stack, browser, reset, seed or full-suite gate was run by this lane.
**Date:** 2026-12-16 (America/New_York).
**Baseline:** `main @ 068c36ca`; the workflow-runs commit `75d78c45` landed while this lane worked (it took migration `0006`, so L3 is `0007`).
**Approval:** owner-approved scope from [the evaluation](./EVALUATION-LOCALIZED-PUBLISHING.md) and [master plan](./MASTER-EXECUTION-PLAN.md) L3.

## Model

- **One logical entry.** `documents.id`/`key`/references/collection/shared fields stay one row. `documents.data`
  remains the **editable draft** with the existing shape (`{field: {locale: value}}` for localizable fields and a
  plain value otherwise).
- **`documents.revision`** is a new optimistic draft revision (integer, default 1). Every `updateDocument`
  increments it. Publishing does not change the draft, so it does not increment the revision.
- **`document_publications`** is the live projection, one row per `(document, scope, locale)`:
  - `scope = 'shared'`, `locale = ''`: the entry's non-localizable fields, once.
  - `scope = 'locale'`, `locale = 'fr-FR'` (etc.): only that locale's localizable values.
  - `data` is the slice payload; `source_version` is the reviewed draft revision; `published_at` / `published_by`
    record when/who went live for that slice.
  - `document_id` has `ON DELETE CASCADE`; selecting a locale again replaces only that locale's row.
- **Entry-level `documents.status`** is now only a derived lifecycle summary for lists/counts: `draft` until any
  locale is published, `published` afterwards (set in the same transaction as the slices). It is no longer the
  source of truth for a locale's state.
- **Public reads compose published slices only**: shared slice + requested locale slice +, only for missing
  localizable fields, the **published default-locale** slice. A draft is never a fallback. A locale with no
  published locale/default slice is not served; an entry published only in another non-default locale is filtered
  out of lists with `is not null` checks so required localized fields cannot be silently missing.

## Published state (admin contract)

`GET /api/documents/:type/:id` and the admin list/search responses attach `publication`:

- `revision` — the draft revision the states describe.
- `locales[]`: `{locale, enabled, state, published, hasDraftChanges, canPublish, changedFields,
  missingRequiredFields, errors, publishedAt, publishedRevision}`.
  `state` is one of `never_published | published | draft_changes | disabled | invalid`.
  Locales listed = all enabled tenant locales (settings order) plus any locale that has draft values or a
  published slice (shown disabled when no longer enabled).
- `shared`: `{published, hasDraftChanges, changedFields, missingRequiredFields, errors, publishedAt,
  publishedRevision}`.

Entry-level labels for the master list can derive "Published · N locales have changes" from this; the current
UI does not yet render it (L11 ENTRIES-UI).

## Publish API

`PUT /api/documents/:type/:id/publish` (same path/method, now requires a JSON body):

```json
{ "locales": ["fr-FR"], "expectedRevision": 7 }
{ "all": true, "expectedRevision": 7 }
```

- Exactly one of `locales` / `all` is accepted (`contentPublishRequestSchema`); `expectedRevision` is required.
- `all` expands the tenant's **enabled** locales in settings order, deterministically.
- Every requested locale is canonicalized and must be enabled; unknown/disabled locales reject the whole request
  (400) and are never silently dropped.
- Per-locale validation before any write: all required localizable fields present in the draft for that locale,
  shared required fields present, and the would-be locale values validate against the content-type schema.
  Invalid requested locales reject atomically with the locale/field names in the message.
- **Shared-field rule:** shared/non-localizable values are one slice. If the draft's shared values differ from
  the published shared slice, publishing any selected locale publishes the changed shared slice once for all
  published locales (the response's `sharedPublished: true`). Selected locale slices are written atomically;
  unselected locale slices are untouched. There is no "publish shared only" operation.
- The write is one Postgres transaction: conditional `UPDATE documents ... WHERE revision = expectedRevision`
  (stale publish → 409 `ConflictError`) then upserts of the shared and selected locale slices. Validation was
  computed from the same revision; a concurrent draft save makes the conditional update fail.
- Response: `{ entry: <content entry with publication>, publishedLocales: string[], sharedPublished: boolean }`
  (`contentPublishResultDtoSchema`).
- Existing `CONTENT_PUBLISH` permission and document-publish guard are unchanged. Platform document types
  (redirect map) keep the historical whole-row publish lifecycle; they have no localized slices.

## Save semantics and locale settings

- `POST /api/documents/:type` and `PUT /api/documents/:type/:id` remain **draft** writes; they never touch
  `document_publications` and never change live output. `documents.revision` increments.
- A write with `?locale=` is rejected if that locale is not enabled. Stored draft values in a locale later
  disabled stay in place (so saving other locales still works) but the locale is `disabled`, cannot be published
  and is not served by the public read paths.
- `GET /api/documents/:type/:id/resolve` (admin editor read) now explicitly asks the service for
  `source: "draft"`. Live public resolves (`content.resolve`, storefront/edge/notifications) read published slices
  only; preview sessions keep their snapshot/preview draft seam.
- Storefront listing and the edge product list state use the published projection; the admin list still uses
  `findByType` (drafts) as before.

## Migration

`packages/server/drizzle/0007_localized_publishing.sql` + `meta/0007_snapshot.json`:

- adds `documents.revision integer NOT NULL DEFAULT 1`;
- creates `document_publications` with its unique/index and FK;
- **clean-cutover step, not a backfill:** published rows whose `type` is registered as a tenant content type are
  demoted to `draft`, because no published slices exist for them yet. Existing pre-release content must be
  republished through the new API (or the dev database reset/reseeded as allowed). Platform rows (layouts/routes)
  are untouched. No legacy content shape is converted.

The workflow-runs lane took `0006` while this lane worked; `0007`'s generated SQL was trimmed to content-only
statements (it does not re-create workflow indexes). The `0007` snapshot reflects the full schema at generation
time (including the committed workflow indexes).

## Client / seed changes

- `packages/client/src/documents/content-entries.ts`: `ContentEntryRow` carries `revision` + optional
  `publication`; new `getContentEntry`; `saveContentEntry` returns the saved entry (its revision);
  `publishContentEntry(type, id, {locales?|all?, expectedRevision})` returns the publish result and sends the
  required body.
- `core/actions/content.ts` publish action forwards the selection/revision. The admin editor/visual editor now
  save first, then publish with the fresh revision (admin/editor publish uses `all: true` for now). The admin
  `onSave` no longer lies with a hard-coded `"draft"` status; it reads the server status from the refreshed list.
- `packages/seeding/src/upsert-published.ts` supports `publishBody` + `alwaysPublish`; email, auth-provider,
  page and product seeds publish `locales: ["en-US"]` with the row's revision (always re-publishing on rerun).
- Contracts: `contentPublicationDtoSchema`, locale/shared publication schemas, `contentPublishRequestSchema`,
  `contentPublishResultDtoSchema`; content entries require `revision`; publish response changed to the result.

## Remaining / debt (explicit)

- **L11 ENTRIES-UI:** `ContentEntryAdmin` still renders a single `locale=props.locale || en-US` editor. There are
  no locale tabs, per-locale status badges, shared-field warning, validation preview, or scoped publish dialog.
  The wire/action layer supports them; current publish uses `all: true` after saving, which can fail if another
  enabled locale lacks required fields (server rejects rather than silently drops).
- L10 SEARCH/ENTRIES-API still owns the admin list/search query and slim DTO; list/search here attach
  publication by loading slices per page.
- No HTTP route test was added for the publish request body; the service + contract schemas are tested.
- No live stack/browser, full test suite, seed-run or DB reset was executed by this lane (per instructions). The
  coordinator must apply `0007`, reset/reseed dev data, and run the live locale walk after merging.

## Precedents / alternatives

- Contentful models one entry with localized fields and publishable per-locale content; Sanity keeps drafts and a
  separate published document id. We keep one entry row and split only the published projection into
  shared/locale slices because shared fields must stay once per entry and independent locale activation is
  required.
- Alternatives rejected: (A) keep row-level status and publish everything together — cannot publish one ready
  locale; (C) duplicate entries per locale — duplicates shared fields/references; (D) persist a full snapshot per
  publish and diff — heavier reads and still needs per-locale activation; (E) copy mutable draft values into the
  public read with filtering — leaks unpublished edits.
