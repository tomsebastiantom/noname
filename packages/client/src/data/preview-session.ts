import {
  type PreviewEnvironment,
  type PreviewPageDraft,
  previewRoutes,
  previewSessionMintedSchema,
} from "@noname/contracts/edge";
import { apiFetchDataParsed } from "../lib/api";

/** The whole signed view context: every axis moves together or not at all. */
export type PreviewSessionAxes = {
  environment: PreviewEnvironment;
  snapshotId: string | null;
  audienceKey: string | null;
  locale: string | null;
  /** The unpublished page draft this session previews (creator-only). */
  pageDraft?: PreviewPageDraft | null;
};

/**
 * Mint and activate the view context in one request. The caller reloads (or opens a tab) so the
 * page resolves with it; an existing preview cookie is replaced by this answer.
 */
export async function savePreviewSession(axes: PreviewSessionAxes): Promise<void> {
  await apiFetchDataParsed(previewRoutes.sessions, previewSessionMintedSchema, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(axes),
  });
}
