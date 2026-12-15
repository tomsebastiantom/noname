# upload-core — shared upload core and storage transport isolation

**State:** gates (lane slice complete; dual review/merge/live walk are the coordinator's)
**Branch / SHA:** `lane/upload-core` @ base `0c44f440`, lane tip = `git log -1`
**Wave:** n/a — owner-approved Option A maintainability lane
**Owns:** `packages/client/src/core/uploads/**`, `packages/client/src/core/components/forms/field-file.tsx`,
`packages/client/src/core/components/forms/capture-model.ts`,
`packages/client/src/core/components/forms/upload-client.test.ts`,
`packages/client/src/components/content/MediaFieldInput.tsx`
**Updated:** 2026-12-14T19:32:48-05:00

## Done

- New `core/uploads/` shared core: `upload-contract.ts` (DOM-free types + outcome/failure model),
  `upload-client.ts` (pure policy check, sha256Hex, checksumBase64, formatBytes, form upload orchestration).
- `core/uploads/form/storage-put.ts` is now the only client module with the raw signed storage `fetch` PUT; it
  consumes only the ticket grant's `uploadUrl` + signed headers and uses `credentials: "omit"`.
- `core/uploads/form/form-ticket-transport.ts` creates the form `UploadTransport`: invokes
  `requestFormUploadTicket`, reads the grant from `formUploadTicketStatePath(requestId)`, and delegates `put` to
  `storage-put.ts`.
- `core/uploads/content/content-asset-uploader.ts` adapter around the existing `uploadContentAsset` action and
  `contentAssetUploadPath`; MediaFieldInput now uses it and keeps its UI/labels/asset selection.
- `field-file.tsx` no longer imports or defines `fetch`/`browserUploadTransport`; it keeps the UI, policy input,
  labels, busy/answer/failure behavior and creates the ticket transport inline.
- Deleted the old `core/components/forms/upload-client.ts`; all imports were migrated (no duplicate logic).
- Added behavior unit tests for the form ticket transport/storage PUT and content asset uploader; existing
  upload-client tests keep pinning the shared flow.

## Decisions

| Date | Decision | Options considered (incl. OSS precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-14 | Shared upload module boundaries | keep transport/types duplicated in components; shared core + separate form/content IO adapters; move raw PUT into a catalog action | shared contract/client + form/content adapters | `File` bytes are not JSON-serializable action params, so the PUT stays a transport; the ticket and policy logic are shared DOM-free rules, while IO adapters isolate action/fetch boundaries (same seam as presigned-upload libraries separating ticket signing from storage PUT) | restore field-file-local transport and forms/upload-client.ts |
| 2026-12-14 | Content failure mapping | throw from adapter and catch in component; return shared failure outcome with `upload_refused` (action rejected) / `upload_failed` (no summary) | return shared outcome | Media field keeps its existing error text and silent missing-asset behavior while sharing the outcome vocabulary; form label codes are unchanged | map errors back in MediaFieldInput |

## Gates

| Gate | Command | Exit | Counts |
|---|---|---|---|
| Client typecheck | `pnpm --filter @noname/client typecheck` | 0 | passed |
| Catalog typecheck | `pnpm --filter @noname/catalog typecheck` | 0 | passed |
| Layout-defaults typecheck | `pnpm --filter @noname/layout-defaults typecheck` | 0 | passed |
| Targeted vitest | `pnpm exec vitest run packages/client/src/core/components/forms packages/client/src/core/components/FormBlock.test.tsx packages/client/src/core/uploads packages/client/src/components/content packages/client/src/components/rich-text packages/client/src/documents/content-entries.test.ts packages/client/src/no-hardcoded-copy.test.ts --testTimeout=120000` | 0 | 22 files, 169 tests passed |
| Biome check changed files | `pnpm exec biome check packages/client/src/core/uploads packages/client/src/core/components/forms/field-file.tsx packages/client/src/core/components/forms/capture-model.ts packages/client/src/core/components/forms/upload-client.test.ts packages/client/src/components/content/MediaFieldInput.tsx` | 0 | 11 files checked |
| Diff whitespace | `git diff --check` | 0 | clean |

## Evidence

- `field-file.tsx` contains no `fetch` and no `browserUploadTransport`; `core/uploads/form/storage-put.ts` is the
  only upload path calling `fetch`.
- Preserved: `requestFormUploadTicket` action/params, `formUploadTicketStatePath` state read, ticket grant
  production, all field-file failure labels and codes (`too_large`, `type_not_allowed`, `hash_unavailable`,
  `ticket_refused`, `put_failed`), and PUT body/headers (`Content-Type`, `x-amz-checksum-sha256`,
  `x-amz-meta-sha256`).
- Preserved: `uploadContentAsset` action/params/state path, MediaField labels and `{ documentId }` selection.
- Server ticket issuance, quotas, signed headers, finalize, and content asset endpoint were not modified.
- Security boundary: storage PUT gets only the server grant URL + signed headers; no app auth headers, and
  `credentials: "omit"` keeps app cookies off the storage request.
- Spec-driven UI: no props/schema/seed changes; flat props and labels unchanged; no fetch in registered
  components; actions/`$state` remain the only data path.
- Not migrated: `RichTextTipTapEditor`'s `AssetPicker` still calls `uploadContentAsset` directly (unchanged; not
  required by this lane's scope).

## Blockers

none

## Resume here

> Branch from `0c44f440`. Read `docs/progress/upload-core.md`. Start at
> `packages/client/src/core/uploads/upload-contract.ts`. Run
> `pnpm --filter @noname/client typecheck` and
> `pnpm exec vitest run packages/client/src/core/components/forms packages/client/src/core/uploads packages/client/src/components/content packages/client/src/components/rich-text packages/client/src/no-hardcoded-copy.test.ts --testTimeout=120000`.
