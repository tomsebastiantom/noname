import {
  type AssetSummary,
  getAsset,
  listAssets,
  uploadAsset,
} from "../../documents/content-entries";
import { ADMIN_STATE, contentAssetPreviewPath, contentAssetUploadPath } from "../admin-state";
import type { CatalogActionHandler } from "./types";

/**
 * Asset reads/writes shared by the admin surface and the visual editor.
 *
 * Both surfaces mount the same `RichTextTipTapEditor`; the handlers live here so the component calls one catalog
 * vocabulary and the editor registry (which does not load the admin action map) still has the same handlers.
 */
export const contentAssetActions = {
  loadMediaAssets: (async (_params, setState) => {
    setState(ADMIN_STATE.content.mediaAssetsLoading, true);
    try {
      const page = await listAssets({ limit: 200 });
      setState(ADMIN_STATE.content.mediaAssets, page.items);
    } catch (err) {
      setState(ADMIN_STATE.content.error, err instanceof Error ? err.message : String(err));
      setState(ADMIN_STATE.content.mediaAssets, [] as AssetSummary[]);
    } finally {
      setState(ADMIN_STATE.content.mediaAssetsLoading, false);
    }
  }) satisfies CatalogActionHandler,

  loadContentAsset: (async (params, setState) => {
    const { assetId = "" } = (params ?? {}) as { assetId?: string };
    if (!assetId) return;
    try {
      setState(contentAssetPreviewPath(assetId), await getAsset(assetId));
    } catch {
      setState(contentAssetPreviewPath(assetId), null);
    }
  }) satisfies CatalogActionHandler,

  uploadContentAsset: (async (params, setState) => {
    const { file, requestId } = (params ?? {}) as { file?: unknown; requestId?: string };
    if (!requestId) throw new Error("uploadContentAsset requires requestId");
    if (
      !file ||
      typeof file !== "object" ||
      typeof (file as { arrayBuffer?: unknown }).arrayBuffer !== "function"
    ) {
      throw new Error("uploadContentAsset requires a file");
    }
    setState(contentAssetUploadPath(requestId), await uploadAsset(file as File));
  }) satisfies CatalogActionHandler,
};
