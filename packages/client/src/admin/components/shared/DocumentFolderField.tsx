import { Label } from "../../../components/ui/label";
import {
  type FolderAccessState,
  ScopeCollectionPicker,
  type ScopeCollectionPickerLabels,
} from "./ScopeCollectionPicker";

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
  folderAccess,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  labels: DocumentFolderFieldLabels;
  folderAccess: FolderAccessState;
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
        folderAccess={folderAccess}
      />
      <p className="text-xs text-muted-foreground">{labels.folderHint}</p>
    </div>
  );
}
