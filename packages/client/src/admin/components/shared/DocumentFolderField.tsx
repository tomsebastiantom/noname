import { Label } from "../../../components/ui/label";
import { ScopeCollectionPicker, type ScopeCollectionPickerLabels } from "./ScopeCollectionPicker";

export type DocumentFolderFieldLabels = ScopeCollectionPickerLabels & {
  folderLabel: string;
  folderPlaceholder: string;
  folderHint: string;
  folderNoneLabel: string;
};

export function DocumentFolderField({
  id,
  value,
  onChange,
  labels,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  labels: DocumentFolderFieldLabels;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{labels.folderLabel}</Label>
      <ScopeCollectionPicker
        id={id}
        value={value}
        onChange={onChange}
        labels={labels}
        emptyLabel={labels.folderNoneLabel}
      />
      <p className="text-xs text-muted-foreground">{labels.folderHint}</p>
    </div>
  );
}
