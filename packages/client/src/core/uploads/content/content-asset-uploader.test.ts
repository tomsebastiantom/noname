import { describe, expect, it, vi } from "vitest";
import { contentAssetUploadPath } from "../../admin-state";
import { createContentAssetUploader } from "./content-asset-uploader";

const file = new File([new Uint8Array([1, 2, 3])], "photo.png", { type: "image/png" });
const asset = {
  id: "asset-1",
  fileName: "photo.png",
  mimeType: "image/png",
  url: "https://assets.test/asset-1",
};

describe("content asset uploader", () => {
  it("uploads through the catalog action and reads the asset keyed by requestId", async () => {
    const execute = vi.fn(async () => {});
    const getState = vi.fn((path: string) =>
      path === contentAssetUploadPath("media-1") ? asset : undefined,
    );
    const uploader = createContentAssetUploader({
      execute,
      getState,
      nextRequestId: () => "media-1",
    });

    await expect(uploader.upload(file)).resolves.toEqual({ ok: true, asset });
    expect(execute).toHaveBeenCalledWith({
      action: "uploadContentAsset",
      params: { file, requestId: "media-1" },
    });
    expect(getState).toHaveBeenCalledWith(contentAssetUploadPath("media-1"));
  });

  it("reports an action refusal as an outcome instead of throwing", async () => {
    const uploader = createContentAssetUploader({
      execute: async () => {
        throw new Error("Upload failed");
      },
      getState: () => undefined,
      nextRequestId: () => "media-2",
    });

    await expect(uploader.upload(file)).resolves.toEqual({
      ok: false,
      failure: { code: "upload_refused", cause: "Upload failed" },
    });
  });

  it("reports a missing asset summary as upload_failed", async () => {
    const uploader = createContentAssetUploader({
      execute: async () => {},
      getState: () => undefined,
      nextRequestId: () => "media-3",
    });

    await expect(uploader.upload(file)).resolves.toEqual({
      ok: false,
      failure: { code: "upload_failed" },
    });
  });
});
