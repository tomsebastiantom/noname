import { useBoundProp } from "@json-render/react";
import type { FormField } from "@noname/documents";
import { useState } from "react";
import { requestUploadTicket } from "../../forms-api";
import type { ComponentCtx } from "../types";
import { fieldLabel, maxFilesOf, uploadPolicyOf } from "./capture-model";
import {
  formatBytes,
  type UploadFailure,
  type UploadFileLike,
  type UploadTransport,
  uploadFile,
} from "./upload-client";

/**
 * `FieldFile` — the visible half of the signed-upload flow (RFC-FORM-003 §3.2).
 *
 * The component owns three things and delegates everything else:
 *
 * - the file picker and its **courtesy** checks (the server re-checks size, type and single use);
 * - the upload, through `uploadFile`, which asks for a ticket and PUTs straight to storage;
 * - the answer it binds: `{ assets: [{ assetKey }] }` — a reference, never bytes.
 *
 * A refusal is rendered beside the field, not thrown: an upload error thrown into a form loses the other answers.
 * `formId`/`formVersion`/`clientKey` arrive as props because a json-render prop must be serializable — a transport
 * function could not be one.
 */

type FileAnswer = {
  assets: Array<{ assetKey: string; fileName?: string; bytes?: number }>;
};

export type FieldFileProps = {
  name: string;
  label: string;
  required?: boolean | null;
  helper?: string | null;
  /** The pinned per-file ceiling and allowlist, from the published definition. */
  maxBytes?: number | null;
  allowedMimes?: string[] | null;
  maxFiles?: number | null;
  formId: string;
  formVersion: number;
  clientKey?: string | null;
  value?: FileAnswer | null;
};

/** The default transport: the ticket capability, then a plain PUT to the presigned URL. */
export function browserUploadTransport(options: {
  formId: string;
  formVersion: number;
  clientKey?: string;
}): UploadTransport {
  return {
    requestTicket: (input) =>
      requestUploadTicket({
        ...input,
        formId: options.formId,
        formVersion: options.formVersion,
        ...(options.clientKey === undefined ? {} : { clientKey: options.clientKey }),
      }),
    put: async (url, headers, body) => {
      const response = await fetch(url, {
        method: "PUT",
        headers,
        body: new Blob([await body.arrayBuffer()], { type: body.type }),
      });
      return { ok: response.ok, status: response.status };
    },
  };
}

export function FieldFile({ props, bindings }: ComponentCtx<FieldFileProps>) {
  const [answer, setAnswer] = useBoundProp<FileAnswer>(props.value ?? undefined, bindings?.value);
  const [failure, setFailure] = useState<UploadFailure | null>(null);
  const [busy, setBusy] = useState(false);
  const policy = {
    maxBytes: props.maxBytes ?? 20 * 1024 * 1024,
    allowedMimes: props.allowedMimes ?? [
      "image/png",
      "image/jpeg",
      "image/webp",
      "application/pdf",
    ],
  };
  const maxFiles = props.maxFiles ?? 25;
  const assets = answer?.assets ?? [];

  async function onPick(file: UploadFileLike | null) {
    if (!file) return;
    setFailure(null);
    if (assets.length >= maxFiles) {
      setFailure({ code: "too_large", message: `At most ${maxFiles} files.` });
      return;
    }
    setBusy(true);
    try {
      const outcome = await uploadFile(
        {
          file,
          formId: props.formId,
          formVersion: props.formVersion,
          fieldKey: props.name,
          policy,
          ...(props.clientKey ? { clientKey: props.clientKey } : {}),
        },
        browserUploadTransport({
          formId: props.formId,
          formVersion: props.formVersion,
          ...(props.clientKey ? { clientKey: props.clientKey } : {}),
        }),
      );
      if (outcome.ok) {
        setAnswer({
          assets: [
            ...assets,
            { assetKey: outcome.assetKey, fileName: file.name, bytes: file.size },
          ],
        });
      } else {
        setFailure(outcome.failure);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-1" id={props.name}>
      <label className="text-sm font-medium" htmlFor={`${props.name}-file`}>
        {props.label}
        {props.required ? <span className="text-red-600"> *</span> : null}
      </label>
      {props.helper ? <p className="text-xs text-muted-foreground">{props.helper}</p> : null}
      <input
        id={`${props.name}-file`}
        type="file"
        multiple={maxFiles > 1}
        accept={policy.allowedMimes.join(",")}
        disabled={busy}
        onChange={(event) => {
          const picked = event.currentTarget.files?.[0];
          void onPick(
            picked
              ? {
                  name: picked.name,
                  size: picked.size,
                  type: picked.type,
                  arrayBuffer: () => picked.arrayBuffer(),
                }
              : null,
          );
          event.currentTarget.value = "";
        }}
      />
      <p className="text-xs text-muted-foreground">
        Up to {formatBytes(policy.maxBytes)} per file · {policy.allowedMimes.join(", ")}
      </p>
      {busy ? <p className="text-xs">Uploading…</p> : null}
      {failure ? (
        <p className="text-xs text-red-600" role="alert">
          {failure.message}
        </p>
      ) : null}
      {assets.length > 0 ? (
        <ul className="text-xs">
          {assets.map((asset) => (
            <li key={asset.assetKey}>
              {asset.fileName ?? asset.assetKey}
              {typeof asset.bytes === "number" ? ` (${formatBytes(asset.bytes)})` : ""}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** The catalog block's props, derived from the published field so the renderer and the contract agree. */
export function fileFieldProps(field: FormField, formId: string, formVersion: number) {
  const policy = uploadPolicyOf(field);
  return {
    name: field.key,
    label: fieldLabel(field),
    required: field.required === true,
    helper: field.helper ?? null,
    maxBytes: policy.maxBytes,
    allowedMimes: [...policy.allowedMimes],
    maxFiles: maxFilesOf(field),
    formId,
    formVersion,
  };
}
