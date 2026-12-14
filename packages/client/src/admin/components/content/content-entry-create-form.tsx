import type { ContentFieldLabels } from "../../../components/content/content-entry-field-input";
import { ContentEntryFieldInput } from "../../../components/content/content-entry-field-input";
import type { MediaFieldLabels } from "../../../components/content/MediaFieldInput";
import type { ReferenceFieldLabels } from "../../../components/content/ReferenceFieldInput";
import type { RichTextEditorLabels } from "../../../components/rich-text/RichTextTipTapEditor";
import { Alert, AlertDescription } from "../../../components/ui/alert";
import { Button } from "../../../components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "../../../components/ui/card";
import type { ReferenceFieldOptions } from "../../../core/actions/content";
import type { ContentFieldSchema } from "../../content-entries";
import type { DocumentAccessLabels } from "../shared/DocumentAccessFields";
import { DocumentAccessFields } from "../shared/DocumentAccessFields";

export function ContentEntryCreateForm({
  entryCount,
  isNewEntry,
  description,
  editableFields,
  values,
  folderInput,
  locale,
  contentType,
  mediaLabels,
  referenceLabels,
  contentFieldLabels,
  richTextLabels,
  referenceOptions,
  error,
  success,
  creating,
  labels,
  onValuesChange,
  onFolderInputChange,
  onSubmit,
  onCancel,
}: {
  entryCount: number;
  isNewEntry: boolean;
  description: string;
  editableFields: ContentFieldSchema[];
  values: Record<string, string>;
  folderInput: string;
  locale: string;
  contentType?: string;
  mediaLabels: MediaFieldLabels;
  referenceLabels: ReferenceFieldLabels;
  contentFieldLabels: ContentFieldLabels;
  richTextLabels: RichTextEditorLabels;
  referenceOptions?: Record<string, ReferenceFieldOptions>;
  error: string | null;
  success: string | null;
  creating: boolean;
  labels: DocumentAccessLabels & {
    title: string;
    createDraftLabel: string;
    creatingLabel: string;
    allContentTypesLinkLabel: string;
    newEntryLabel: string;
    cancelLabel: string;
  };
  onValuesChange: (values: Record<string, string>) => void;
  onFolderInputChange: (value: string) => void;
  onSubmit: () => void;
  onCancel?: () => void;
}) {
  return (
    <div className="flex max-w-2xl flex-col gap-4">
      <a href="/admin/content" className="text-sm text-muted-foreground hover:text-foreground">
        {labels.allContentTypesLinkLabel}
      </a>
      <Card>
        <CardHeader>
          <CardTitle>
            {isNewEntry && entryCount > 0 ? labels.newEntryLabel : labels.title}
          </CardTitle>
          <CardDescription>{description}</CardDescription>
        </CardHeader>
        <CardContent>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void onSubmit();
            }}
            className="flex flex-col gap-4"
          >
            {editableFields.map((field) => (
              <ContentEntryFieldInput
                key={field.key}
                field={field}
                contentType={contentType}
                locale={locale}
                value={values[field.key] ?? ""}
                onChange={(v) => onValuesChange({ ...values, [field.key]: v })}
                mediaLabels={mediaLabels}
                referenceLabels={referenceLabels}
                contentFieldLabels={contentFieldLabels}
                richTextLabels={richTextLabels}
                referenceOptions={referenceOptions}
              />
            ))}

            <DocumentAccessFields
              folderFieldId="content-create-tags"
              folderInput={folderInput}
              onFolderInputChange={onFolderInputChange}
              labels={labels}
            />

            {error && (
              <Alert variant="destructive">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}

            {success && (
              <Alert>
                <AlertDescription>{success}</AlertDescription>
              </Alert>
            )}

            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={creating}>
                {creating ? labels.creatingLabel : labels.createDraftLabel}
              </Button>
              {onCancel && (
                <Button type="button" variant="outline" onClick={onCancel}>
                  {labels.cancelLabel}
                </Button>
              )}
            </div>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
