import { useStateValue } from "@json-render/react";
import { useMemo, useState } from "react";
import { useAdminRouteState } from "../../../auth/admin-access";
import type { ContentFieldLabels } from "../../../components/content/content-entry-field-input";
import type { MediaFieldLabels } from "../../../components/content/MediaFieldInput";
import type { ReferenceFieldLabels } from "../../../components/content/ReferenceFieldInput";
import type { RichTextEditorLabels } from "../../../components/rich-text/RichTextTipTapEditor";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "../../../components/ui/card";
import type { ContentAdminLoaded } from "../../../core/actions/content";
import { ADMIN_STATE } from "../../../core/admin-state";
import { useMountAction } from "../../../core/components/MountAction";
import type { ComponentCtx } from "../../../core/components/types";
import { mergeCatalogError, useCatalogSubmit } from "../../../core/use-catalog-submit";
import { emptyValuesForSchema } from "../../../lib/content-entry-values";
import {
  CONTENT_DEFAULT_LOCALE,
  type ContentEntryRow,
  contentTypeFromPath,
  isEditableField,
} from "../../content-entries";
import { folderScopeIds } from "../../folder-tree";
import { AdminWriteScope } from "../shared/AdminWriteScope";
import { ContentEntryCreateForm } from "./content-entry-create-form";
import { ContentEntryEditor } from "./content-entry-editor";
import { ContentEntryTypeList } from "./content-entry-type-list";
import type { ContentEntryFormLabels } from "./content-entry-types";
import { ContentFolderNav } from "./content-folder-nav";
import { useContentEntryAdminActions } from "./use-content-entry-actions";

type ContentEntryConfig = {
  locale: string;
};

type ContentEntryExtraLabels = {
  allContentTypesLinkLabel: string;
  contentTypeNotFoundTemplate: string;
  newEntryLabel: string;
  cancelLabel: string;
  foldersTitle: string;
  foldersAllLabel: string;
  newEntryDescriptionTemplate: string;
  entryCardDescriptionTemplate: string;
  entryEmptyStateLabel: string;
  entryNewStateLabel: string;
  contentTypeMetaTemplate: string;
  notEditableFieldsTemplate: string;
  contentTypesEmptyMessage: string;
  contentTypesTypeColumnHeader: string;
  contentTypesFieldsColumnHeader: string;
  entryNewActionLabel: string;
  entriesEmptyMessage: string;
  entryColumnHeader: string;
  entryStatusColumnHeader: string;
  deleteBackrefsHeadingTemplate: string;
  deleteBackrefsMoreTemplate: string;
};

type ContentEntryLabels = ContentEntryFormLabels &
  ContentFieldLabels &
  RichTextEditorLabels &
  ContentEntryExtraLabels & {
    createDraftLabel: string;
    creatingLabel: string;
    loadingLabel: string;
    entryCreatedMessage: string;
    entrySavedMessage: string;
    entryPublishedMessage: string;
    entryDeletedMessage: string;
    deleteConfirmMessage: string;
    uploadFileLabel: string;
    uploadingLabel: string;
    pickExistingLabel: string;
    loadingAssetsLabel: string;
    clearLabel: string;
    entriesLoadingLabel: string;
    emptyLabel: string;
    selectedPrefix: string;
    missingTargetMessage: string;
    forbiddenLabel: string;
  };

function fillTemplate(template: string, values: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) => values[key] ?? match);
}

function entryCardDescription(
  labels: ContentEntryLabels,
  contentType: string,
  entryCount: number,
  isNewEntry: boolean,
): string {
  if (isNewEntry && entryCount > 0) {
    return fillTemplate(labels.newEntryDescriptionTemplate, { contentType });
  }
  const entryState = entryCount === 0 ? labels.entryEmptyStateLabel : labels.entryNewStateLabel;
  return fillTemplate(labels.entryCardDescriptionTemplate, { contentType, entryState });
}

type ContentEntryAdminProps = ComponentCtx<ContentEntryConfig & ContentEntryLabels>;

type EntriesLoaded = Extract<ContentAdminLoaded, { mode: "entries" }>;

function mediaLabelsFrom(labels: ContentEntryLabels): MediaFieldLabels {
  return {
    uploadFileLabel: labels.uploadFileLabel,
    uploadingLabel: labels.uploadingLabel,
    pickExistingLabel: labels.pickExistingLabel,
    loadingAssetsLabel: labels.loadingAssetsLabel,
    clearLabel: labels.clearLabel,
  };
}

function referenceLabelsFrom(labels: ContentEntryLabels): ReferenceFieldLabels {
  return {
    entriesLoadingLabel: labels.entriesLoadingLabel,
    emptyLabel: labels.emptyLabel,
    selectedPrefix: labels.selectedPrefix,
    clearLabel: labels.clearLabel,
    missingTargetMessage: labels.missingTargetMessage,
  };
}

function ContentEntryEntriesPanel({
  loaded,
  labels,
  loadParams,
  loadError,
}: {
  loaded: EntriesLoaded;
  labels: ContentEntryLabels;
  loadParams: { contentType: string; locale: string };
  loadError: string | null | undefined;
}) {
  const catalog = useCatalogSubmit();
  const contentType = loaded.contentType;
  const locale = loaded.locale;
  const schema = loaded.schema;

  const mediaLabels = mediaLabelsFrom(labels);
  const referenceLabels = referenceLabelsFrom(labels);
  const referenceOptions = loaded.referenceOptions;
  const folders = loaded.folders;

  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(loaded.initialSelectedId);
  const [values, setValues] = useState<Record<string, string>>(loaded.initialValues);
  const [folderInput, setFolderInput] = useState(loaded.initialFolderInput);
  const [status, setStatus] = useState(loaded.initialStatus);
  const [localEntries, setLocalEntries] = useState<ContentEntryRow[]>(loaded.entries);
  const [saving, setSaving] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const filteredEntries = useMemo(() => {
    if (!selectedFolderId) return localEntries;
    const scope = folderScopeIds(folders, selectedFolderId);
    return localEntries.filter((entry) => entry.collectionId && scope.has(entry.collectionId));
  }, [folders, localEntries, selectedFolderId]);

  async function reloadContent() {
    await catalog.executeAction("loadContentAdmin", loadParams);
  }

  function startNewEntry() {
    if (!schema) return;
    setSelectedId(null);
    setValues(emptyValuesForSchema(schema));
    setFolderInput(selectedFolderId ?? "");
    setStatus("draft");
    catalog.reset();
  }

  const { selectEntry, onCreate, onSave, onPublish, onDelete } = useContentEntryAdminActions({
    catalog,
    contentType,
    locale,
    schema,
    values,
    folderInput,
    selectedId,
    localEntries,
    messages: {
      entryCreatedMessage: labels.entryCreatedMessage,
      entrySavedMessage: labels.entrySavedMessage,
      entryPublishedMessage: labels.entryPublishedMessage,
      entryDeletedMessage: labels.entryDeletedMessage,
      deleteConfirmMessage: labels.deleteConfirmMessage,
      deleteBackrefsHeadingTemplate: labels.deleteBackrefsHeadingTemplate,
      deleteBackrefsMoreTemplate: labels.deleteBackrefsMoreTemplate,
    },
    setCreating,
    setSaving,
    setPublishing,
    setDeleting,
    setSelectedId,
    setStatus,
    setLocalEntries,
    setValues,
    setFolderInput,
    reloadContent,
  });

  const displayError = mergeCatalogError(catalog.error, loadError);
  const editableFields = schema!.fields.filter((f) => isEditableField(f.type));
  const isNewEntry = selectedId === null;
  const showFolderNav = folders.length > 0;

  const mainPanel =
    localEntries.length === 0 || isNewEntry ? (
      <ContentEntryCreateForm
        entryCount={filteredEntries.length}
        isNewEntry={isNewEntry}
        description={entryCardDescription(labels, contentType, filteredEntries.length, isNewEntry)}
        editableFields={editableFields}
        values={values}
        folderInput={folderInput}
        locale={locale}
        contentType={contentType}
        mediaLabels={mediaLabels}
        referenceLabels={referenceLabels}
        contentFieldLabels={labels}
        richTextLabels={labels}
        referenceOptions={referenceOptions}
        error={displayError}
        success={catalog.success}
        creating={creating}
        labels={labels}
        onValuesChange={setValues}
        onFolderInputChange={setFolderInput}
        onSubmit={() => void onCreate()}
        onCancel={
          isNewEntry && localEntries.length > 0
            ? () => void selectEntry(localEntries[0]!.id)
            : undefined
        }
      />
    ) : (
      <ContentEntryEditor
        contentType={contentType}
        locale={locale}
        status={status}
        schema={schema!}
        entries={filteredEntries}
        selectedId={selectedId}
        values={values}
        folderInput={folderInput}
        labels={labels}
        mediaLabels={mediaLabels}
        referenceLabels={referenceLabels}
        contentFieldLabels={labels}
        richTextLabels={labels}
        referenceOptions={referenceOptions}
        error={displayError}
        success={catalog.success}
        saving={saving}
        publishing={publishing}
        deleting={deleting}
        canPublish={loaded.canPublish}
        canManageAccess={loaded.canManageAccess}
        onSelectEntry={(id) => void selectEntry(id)}
        onStartNewEntry={startNewEntry}
        onValuesChange={setValues}
        onFolderInputChange={setFolderInput}
        onSave={() => void onSave()}
        onPublish={() => void onPublish()}
        onDelete={() => void onDelete()}
      />
    );

  if (!showFolderNav) {
    return mainPanel;
  }

  return (
    <div className="flex flex-col gap-6 lg:flex-row">
      <ContentFolderNav
        folders={folders}
        selectedFolderId={selectedFolderId}
        onSelectFolder={setSelectedFolderId}
        labels={labels}
      />
      <div className="min-w-0 flex-1">{mainPanel}</div>
    </div>
  );
}

function ContentEntryAdminBody({ props }: ContentEntryAdminProps) {
  const labels = props;
  const locale = props.locale || CONTENT_DEFAULT_LOCALE;
  const contentType = contentTypeFromPath(window.location.pathname);
  const loadParams = useMemo(() => ({ contentType, locale }), [contentType, locale]);
  useMountAction("loadContentAdmin", loadParams);

  const loaded = useStateValue(ADMIN_STATE.content.loaded) as ContentAdminLoaded | null | undefined;
  const loading = (useStateValue(ADMIN_STATE.content.loading) as boolean | undefined) ?? true;
  const loadError = useStateValue(ADMIN_STATE.content.error) as string | null | undefined;

  const types = loaded?.mode === "types" ? loaded.types : [];
  const schema = loaded?.mode === "entries" ? (loaded.schema ?? null) : null;

  if (loading) {
    return <p className="text-muted-foreground">{labels.loadingLabel}</p>;
  }

  if (!contentType) {
    return <ContentEntryTypeList labels={labels} types={types} error={loadError} />;
  }

  if (!schema || loaded?.mode !== "entries") {
    return (
      <Card className="max-w-xl">
        <CardHeader>
          <CardTitle>{labels.title}</CardTitle>
          <CardDescription>
            {labels.contentTypeNotFoundTemplate.split("{contentType}")[0]}
            <strong>{contentType}</strong>
            {labels.contentTypeNotFoundTemplate.split("{contentType}")[1]}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <a
            href="/admin/content"
            className="text-sm text-primary underline-offset-4 hover:underline"
          >
            {labels.allContentTypesLinkLabel}
          </a>
        </CardContent>
      </Card>
    );
  }

  return (
    <ContentEntryEntriesPanel
      key={loaded.loadedAt}
      loaded={loaded}
      labels={labels}
      loadParams={loadParams}
      loadError={loadError}
    />
  );
}

/**
 * The page may open whenever the projection included it; the write scope only narrows the editing surface
 * (ADMIN-ACCESS §5.1). This panel used to render a role message here whenever the second session read failed.
 */
export function ContentEntryAdmin(props: ContentEntryAdminProps) {
  const write = useAdminRouteState("content");
  return (
    <AdminWriteScope state={write.state} onRetry={write.retry}>
      <ContentEntryAdminBody {...props} />
    </AdminWriteScope>
  );
}
