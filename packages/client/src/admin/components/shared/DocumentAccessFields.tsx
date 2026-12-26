import type { DocumentFolderFieldLabels } from "./DocumentFolderField";
import { DocumentFolderField } from "./DocumentFolderField";
import type { DocumentShareSlotLabels } from "./DocumentShareField";
import { DocumentShareField } from "./DocumentShareField";
import type { FolderAccessState } from "./ScopeCollectionPicker";

export type DocumentAccessLabels = DocumentFolderFieldLabels & DocumentShareSlotLabels;

export function DocumentAccessFields({
  folderFieldId,
  folderInput,
  onFolderInputChange,
  labels,
  documentId,
  showShare = false,
  folderAccess = "unavailable",
}: {
  folderFieldId: string;
  folderInput: string;
  onFolderInputChange: (value: string) => void;
  labels: DocumentAccessLabels;
  documentId?: string;
  showShare?: boolean;
  folderAccess?: FolderAccessState;
}) {
  return (
    <>
      <DocumentFolderField
        id={folderFieldId}
        value={folderInput}
        onChange={onFolderInputChange}
        labels={labels}
        folderAccess={folderAccess}
      />
      {showShare && documentId ? (
        <div className="flex flex-col gap-4">
          <DocumentShareField documentId={documentId} labels={labels} slot="editor" />
          <DocumentShareField documentId={documentId} labels={labels} slot="publisher" />
        </div>
      ) : null}
    </>
  );
}
