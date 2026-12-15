import { useActions, useStateStore, useStateValue } from "@json-render/react";
import { useMemo, useRef, useState } from "react";
import { ADMIN_STATE, contentAssetPreviewPath } from "../../core/admin-state";
import { useMountAction } from "../../core/components/MountAction";
import {
  contentUploadFailureMessage,
  createContentAssetUploader,
} from "../../core/uploads/content/content-asset-uploader";
import { type AssetSummary, documentIdFromFieldValue } from "../../documents/content-entries";
import { Button } from "../ui/button";
import { Label } from "../ui/label";

export type MediaFieldLabels = {
  uploadFileLabel: string;
  uploadingLabel: string;
  pickExistingLabel: string;
  loadingAssetsLabel: string;
  clearLabel: string;
};

export function MediaFieldInput({
  label,
  required,
  requiredSuffix,
  value,
  onChange,
  labels,
}: Readonly<{
  label: string;
  required: boolean;
  requiredSuffix: string;
  value: string;
  onChange: (value: string) => void;
  labels: MediaFieldLabels;
}>) {
  const { execute } = useActions();
  const { get } = useStateStore();
  const fileRef = useRef<HTMLInputElement>(null);
  const [uploadedPreview, setUploadedPreview] = useState<AssetSummary | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const assets =
    (useStateValue(ADMIN_STATE.content.mediaAssets) as AssetSummary[] | undefined) ?? [];
  const loadingAssets =
    (useStateValue(ADMIN_STATE.content.mediaAssetsLoading) as boolean | undefined) ?? false;

  const selectedDocumentId = documentIdFromFieldValue(value);
  const loadParams = useMemo(
    () => (selectedDocumentId ? { assetId: selectedDocumentId } : null),
    [selectedDocumentId],
  );
  useMountAction("loadContentAsset", loadParams);
  const loadedPreview = useStateValue(
    selectedDocumentId
      ? contentAssetPreviewPath(selectedDocumentId)
      : ADMIN_STATE.content.assetPreviews,
  ) as AssetSummary | null | undefined;
  const preview =
    selectedDocumentId === null
      ? null
      : uploadedPreview?.id === selectedDocumentId
        ? uploadedPreview
        : (loadedPreview ?? null);

  async function onUpload(file: File) {
    setUploading(true);
    setError(null);
    try {
      const uploader = createContentAssetUploader({
        execute: ({ action, params }) => execute({ action, params }),
        getState: get,
      });
      const outcome = await uploader.upload(file);
      if (outcome.ok) {
        onChange(JSON.stringify({ documentId: outcome.asset.id }));
        setUploadedPreview(outcome.asset);
      } else {
        const message = contentUploadFailureMessage(outcome.failure);
        if (message !== null) setError(message);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setUploading(false);
    }
  }

  async function loadAssetLibrary() {
    setPickerOpen(true);
    setError(null);
    try {
      await execute({ action: "loadMediaAssets" });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <Label>
        {label}
        {required ? requiredSuffix : ""}
      </Label>

      {preview?.url && (
        <img src={preview.url} alt="" className="h-10 w-10 rounded border object-contain p-1" />
      )}

      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={uploading}
          onClick={() => fileRef.current?.click()}
        >
          {uploading ? labels.uploadingLabel : labels.uploadFileLabel}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={loadingAssets}
          onClick={() => void loadAssetLibrary()}
        >
          {loadingAssets ? labels.loadingAssetsLabel : labels.pickExistingLabel}
        </Button>
        {selectedDocumentId && (
          <Button type="button" variant="ghost" size="sm" onClick={() => onChange("")}>
            {labels.clearLabel}
          </Button>
        )}
      </div>

      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void onUpload(file);
          e.target.value = "";
        }}
      />

      {pickerOpen && assets.length > 0 && (
        <div className="flex max-h-40 flex-wrap gap-2 overflow-y-auto rounded-md border p-2">
          {assets.map((asset) => (
            <button
              key={asset.id}
              type="button"
              title={asset.fileName}
              onClick={() => onChange(JSON.stringify({ documentId: asset.id }))}
              className={
                selectedDocumentId === asset.id
                  ? "rounded border-2 border-primary p-1"
                  : "rounded border p-1 hover:bg-muted/60"
              }
            >
              {asset.url ? (
                <img src={asset.url} alt="" className="h-8 w-8 object-contain" />
              ) : (
                <span className="block px-2 text-xs">{asset.fileName}</span>
              )}
            </button>
          ))}
        </div>
      )}

      {error && <p className="text-sm text-destructive">{error}</p>}
    </div>
  );
}
