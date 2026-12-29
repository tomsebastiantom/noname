# L158 — Slice D gaps: decisions and review resolutions

Date: 2026-12-29
RFC: [RFC-SLICE-D-TRUST-AND-LIFECYCLE](../2026-12-28/RFC-SLICE-D-TRUST-AND-LIFECYCLE.md)
Walk: [WALK-SLICE-D.md](WALK-SLICE-D.md) (remaining gaps)

## Decisions

### Content archive is a domain-owned content route

`PUT /api/documents/:type/:id/archive` is in `contentRouteTable.archive` and is handled by the
documents content route (`packages/server/src/domains/documents/http/routes/content.ts`). It reuses
the content document edit guard (`CONTENT_DRAFT_WRITE`), `requireActorPermission`, actor attribution,
auth-provider secret redaction, and `parseWire` with `contentEntryDtoSchema`, matching the existing
content publish/delete routes. The generic unarchive route
`POST /api/documents/document/:id/unarchive` is unchanged and returns `archived -> draft`; the layout
archive path stays `PUT /api/layout/:id/archive` because the layout document service owns its
published-only archive rule.

### Archived means not served; unarchive does not resume serving

A live content read (`content.resolve` with a content-type schema and neither preview nor
`source: "draft"`) returns `null` unless the document row's status is `published`. Live layout
resolution (`layouts.service.resolve`) likewise refuses an unpublished row. The visual editor and
signed page preview pass `allowUnpublished` explicitly so they can still edit/preview a draft row.
`listPublishedContent` already filters `status = published`; `content_ops` and
`document_publications` keep the last published slices for history, so the row status is the single
gate that keeps archived content and unarchived drafts from returning to visitors.

### Permission for content entries is unified

The generic trust routes (`ops`, `lifecycle`, `owner`, `unarchive`) derive their write permission
from the stored document type. `layout` remains `LAYOUT_DRAFT_WRITE`; every tenant content type,
including authored `page` entries, uses `CONTENT_DRAFT_WRITE` through `ContentEntryAdmin`. The old
`page -> PAGE_DRAFT_WRITE` special case split the lifecycle for content editors (archive allowed,
history/unarchive refused) and was removed.

### Generic unarchive responses are not platform-only

The live walk found that unarchiving a tenant content entry (`product`) committed `archived -> draft`
but returned HTTP 500: the generic unarchive route validated its response against
`documentDtoSchema`, whose `type` is the platform-only enum. `documentOpRouteTable.documentUnarchive`
now uses `documentRecordDtoSchema` (any stored document row: tenant content type allowed, optional
`revision`/`publication`), and the client `unarchiveDocument` returns that type. A route test covers a
`product`-type entry. This was fixed in `b421ccee`, merged as `388465cc`; the stack must be restarted
for the API to load the contracts change because `bun --watch` does not watch `packages/contracts`.

### Shared panel, shared labels, shared publish payload

`DocumentHistoryPanel` is the shared owner of document history/lifecycle reads and mutations for
Content and Layout; `ResourceHistoryPanel` stays presentational. The content and layout admin
components follow the existing admin convention of calling client domain helpers from the editor
component (the flags surface uses catalog actions); no catalog action/state layer was added for the
two existing editors in this lane.

`resourceHistoryLabels` stays the generic flags/content history bundle. Document-only copy
(`documentHistoryLabels`: archive/confirm/notice + published-scope words) is a separate extension
used by the content and layout admin labels, catalog schemas, and client types, so the flags bundle
and its fr-CA pack do not carry document scope keys. The publish scope payload is a contract schema
(`documentPublishOpPayloadSchema`) used by both the content writer and the history reader.

### Layout archive affordance matches the published-only rule

The UI offers Archive only for a clean, published layout (`status === "published"`). No legacy
build-owned leftover cleanup affordance was added to this lane.

### Encoding guard timeout

The pre-existing whole-tree source encoding guard reads more than 1,000 files. Measured standalone it
passes in about 0.9–1.1 s; under the full parallel `bun run verify` it exceeded the default 30 s
test budget once (32 s) while the scan itself found no offenders. The guard's per-test budget is
120 s; the scan and its marker set are unchanged. This is a flake mitigation for an existing
whole-tree scanner, not a change to the encoding rule.

## Review resolution

Three fresh-context reviewers ran against the fixed point `890f63f7`: Standards (with the Fowler
smell baseline), Spec, and spec-driven UI.

- Archived content and layouts were still served through `resolve()`; both live read paths now gate
  on `published`, with regression tests (`content-publication.test.ts`,
  `layouts.resolve.test.ts`).
- Content archive vs generic unarchive/history permission split for authored `page` entries; fixed
  by the unified content draft-write mapping with a unit test.
- Owner changes wiped unsaved edits and showed a draft-save notice; the callback now carries the
  mutation kind, owner changes refresh row metadata only, and layout owner changes do not reload the
  form. Content editor test covers unsaved text surviving an owner assignment.
- Archived editors left fields editable and share controls live; both editors disable their editable
  fieldset while archived (matching the flags fieldset pattern), and hidden handlers also guard.
- Archive/unarchive buttons disappeared while the request was in flight, hiding the progress label;
  buttons stay mounted and disabled, and owner buttons are disabled during mutations.
- Lifecycle state after a mutation relied on `updatedAt` changing; mutations now re-read the
  lifecycle explicitly.
- Duplicate page fetch and mutation-wrapper logic in `DocumentHistoryPanel` was unified into
  `applyPage`/`requestPage`/`mutate`; the repeated lifecycle-op payload moved to
  `documentLifecycleOp` in the document history kernel helper.
- Document-only labels were split out of the flags label bundle; the flags parity source list no
  longer needs the document panel.

Deliberately left out: catalog-action migration of the two existing admin editors (pre-existing
pattern, noted by the UI reviewer as no new route or raw fetch).

## Follow-up fixes (2026-12-29)

### Archived documents are read-only on every update/publish path

`assertDocumentWritable` in `domains/documents/shared/document-status.ts` throws a typed `409
CONFLICT` (`"Archived documents are read-only. Unarchive the document before editing or publishing
it."`) for an archived row. The content service calls it for both tenant content writes and platform
push paths (including the platform upsert) before validation/storage writes, and on publish; the
layout service on update/publish; the route service before its update-and-auto-publish; the asset
service before metadata update or binary promotion; the form service on update, publish, and export
preset writes. Regression tests cover each service; tests assert no storage mutation/promotion
occurs.

### Layout header and history refresh after Save & publish

Root cause: the live json-render store snapshot is nested (`state.admin.layout.loaded`), but the
layout actions read `state[ADMIN_STATE.layout.loaded]` (which only exists in flat unit-test maps).
`saveLayoutEntry`, `publishLayoutEntry`, `refreshLayoutAdminSession`, and the used-by-routes updates
therefore never mirrored their result into loaded state live. They now use the existing
`readStateValue` helper (flat key first, then nested path), which the LLM actions already used for
the same reason. A nested-snapshot regression test pins both save and publish; live Save & publish
now updates the header and history immediately without a reload.

The earlier live-walk observation (header/history stale until reload) is fixed by this follow-up.
