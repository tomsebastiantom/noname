import type { AssetSummary } from "../../../documents/content-entries";
import { contentAssetUploadPath } from "../../admin-state";
import type { ContentUploadFailure, UploadOutcome } from "../upload-contract";

/**
 * Content/media upload adapter: the `uploadContentAsset` catalog action moves the bytes over the asset endpoint
 * (multipart), unlike the form path's signed ticket + direct storage PUT. It shares the upload outcome/failure
 * model with the form path; the action still owns validation, persistence and writing the asset summary to `$state`.
 */

export type ContentAssetUploadOutcome = UploadOutcome<
  { asset: AssetSummary },
  ContentUploadFailure
>;

export interface ContentAssetUploaderDeps {
  /** Executes the `uploadContentAsset` catalog action with the File and requestId. */
  execute: (binding: {
    action: "uploadContentAsset";
    params: { file: File; requestId: string };
  }) => Promise<unknown>;
  /** Reads the asset summary the action wrote into `$state` at `contentAssetUploadPath(requestId)`. */
  getState: (path: string) => unknown;
  /** Injectable for tests; defaults to a module-local counter shared by all asset uploaders. */
  nextRequestId?: () => string;
}

let mediaRequestCounter = 0;

function nextMediaRequestId(): string {
  mediaRequestCounter += 1;
  return `media-asset-${Date.now()}-${mediaRequestCounter}`;
}

export function createContentAssetUploader(deps: ContentAssetUploaderDeps) {
  const nextRequestId = deps.nextRequestId ?? nextMediaRequestId;
  return {
    upload: async (file: File): Promise<ContentAssetUploadOutcome> => {
      const requestId = nextRequestId();
      let asset: AssetSummary | undefined;
      try {
        await deps.execute({ action: "uploadContentAsset", params: { file, requestId } });
        asset = deps.getState(contentAssetUploadPath(requestId)) as AssetSummary | undefined;
      } catch (error) {
        return {
          ok: false,
          failure: {
            code: "upload_refused",
            cause: error instanceof Error ? error.message : String(error),
          },
        };
      }
      if (!asset) return { ok: false, failure: { code: "upload_failed" } };
      return { ok: true, asset };
    },
  };
}

/** The message the media field renders for a failed content upload; `null` means show nothing (as before). */
export function contentUploadFailureMessage(failure: ContentUploadFailure): string | null {
  return failure.code === "upload_refused" ? failure.cause : null;
}
