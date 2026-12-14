import { useStateValue } from "@json-render/react";
import { type ReactNode, useMemo } from "react";
import type { ReferenceFieldOptions } from "../../core/actions/content";
import { ADMIN_STATE, contentReferenceOptionsPath } from "../../core/admin-state";
import { useMountAction } from "../../core/components/MountAction";
import {
  type ContentEntryRow,
  type ContentTypeSchema,
  documentIdFromFieldValue,
  entryLabel,
} from "../../documents/content-entries";
import { Button } from "../ui/button";
import { Label } from "../ui/label";

export type ReferenceFieldLabels = {
  entriesLoadingLabel: string;
  emptyLabel: string;
  selectedPrefix: string;
  clearLabel: string;
  missingTargetMessage: string;
};

type LoadedReferenceOptions = ReferenceFieldOptions & {
  contentType: string;
  loadedAt: number;
  error: string | null;
};

function entryPickerBody(options: {
  loading: boolean;
  entries: ContentEntryRow[];
  targetContentType: string;
  targetSchema: ContentTypeSchema | null;
  locale: string;
  selectedDocumentId: string | null;
  labels: ReferenceFieldLabels;
  onChange: (value: string) => void;
}): ReactNode {
  if (options.loading) {
    return <p className="text-sm text-muted-foreground">{options.labels.entriesLoadingLabel}</p>;
  }
  if (options.entries.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        {options.labels.emptyLabel.replace("{type}", options.targetContentType)}
      </p>
    );
  }
  return (
    <div className="flex max-h-40 flex-col gap-1 overflow-y-auto rounded-md border p-2">
      {options.entries.map((entry) => (
        <button
          key={entry.id}
          type="button"
          onClick={() => options.onChange(JSON.stringify({ documentId: entry.id }))}
          className={
            options.selectedDocumentId === entry.id
              ? "rounded bg-muted px-2 py-1.5 text-left text-sm font-medium"
              : "rounded px-2 py-1.5 text-left text-sm text-muted-foreground hover:bg-muted/60"
          }
        >
          {options.targetSchema
            ? entryLabel(entry, options.targetSchema, options.locale)
            : entry.id}
          <span className="ml-2 text-xs uppercase">{entry.status}</span>
        </button>
      ))}
    </div>
  );
}

export function ReferenceFieldInput({
  label,
  required,
  requiredSuffix,
  targetContentType,
  locale,
  value,
  onChange,
  labels,
  referenceOptions,
}: Readonly<{
  label: string;
  required: boolean;
  requiredSuffix: string;
  targetContentType: string;
  locale: string;
  value: string;
  onChange: (value: string) => void;
  labels: ReferenceFieldLabels;
  referenceOptions?: ReferenceFieldOptions;
}>) {
  const loadParams = useMemo(
    () => (referenceOptions ? null : { contentType: targetContentType }),
    [referenceOptions, targetContentType],
  );
  useMountAction("loadContentReferenceOptions", loadParams);
  const loaded = useStateValue(
    targetContentType
      ? contentReferenceOptionsPath(targetContentType)
      : ADMIN_STATE.content.referenceOptions,
  ) as LoadedReferenceOptions | undefined;
  const activeLoaded = loaded?.contentType === targetContentType ? loaded : undefined;
  const entries = referenceOptions?.entries ?? activeLoaded?.entries ?? [];
  const targetSchema = referenceOptions?.schema ?? activeLoaded?.schema ?? null;
  const loading = !referenceOptions && targetContentType !== "" && activeLoaded === undefined;
  const error = referenceOptions ? null : (activeLoaded?.error ?? null);

  const selectedDocumentId = documentIdFromFieldValue(value);
  const selectedEntry = selectedDocumentId
    ? entries.find((entry) => entry.id === selectedDocumentId)
    : undefined;

  if (!targetContentType) {
    return (
      <p className="text-sm text-destructive">
        {labels.missingTargetMessage.replace("{label}", label)}
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <Label>
        {label}
        {required ? requiredSuffix : ""}
        <span className="ml-2 text-xs font-normal text-muted-foreground">
          → {targetContentType}
        </span>
      </Label>

      {selectedEntry && targetSchema && (
        <p className="text-sm text-muted-foreground">
          {labels.selectedPrefix} {entryLabel(selectedEntry, targetSchema, locale)}
        </p>
      )}

      {entryPickerBody({
        loading,
        entries,
        targetContentType,
        targetSchema,
        locale,
        selectedDocumentId,
        labels,
        onChange,
      })}

      {selectedDocumentId && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="self-start"
          onClick={() => onChange("")}
        >
          {labels.clearLabel}
        </Button>
      )}

      {error && <p className="text-sm text-destructive">{error}</p>}
    </div>
  );
}
