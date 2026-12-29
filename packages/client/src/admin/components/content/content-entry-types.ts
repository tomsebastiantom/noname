import type { ContentFieldLabels } from "../../../components/content/content-entry-field-input";
import type { MediaFieldLabels } from "../../../components/content/MediaFieldInput";
import type { ReferenceFieldLabels } from "../../../components/content/ReferenceFieldInput";
import type { RichTextEditorLabels } from "../../../components/rich-text/RichTextTipTapEditor";
import type { DocumentAccessLabels } from "../shared/DocumentAccessFields";
import type { DocumentHistoryLabels } from "../shared/resource-history-labels";

/**
 * Every flat label prop ContentEntryAdmin receives from the layout document.
 *
 * The catalog schema in `packages/catalog/src/shared.ts` and the seeded values in
 * `packages/layout-defaults/src/labels.ts` must carry the same keys: the panel never hardcodes
 * editor-facing copy.
 */
export type ContentEntryAdminLabels = DocumentAccessLabels &
  DocumentHistoryLabels &
  ContentFieldLabels &
  MediaFieldLabels &
  ReferenceFieldLabels &
  RichTextEditorLabels & {
    title: string;
    description: string | null;
    saveLabel: string;
    savingLabel: string;
    publishLabel: string;
    publishingLabel: string;
    deleteLabel: string;
    deletingLabel: string;
    createDraftLabel: string;
    creatingLabel: string;
    loadingLabel: string;
    entryCreatedMessage: string;
    entrySavedMessage: string;
    entryArchivedMessage: string;
    entryPublishedMessage: string;
    entryDeletedMessage: string;
    deleteConfirmMessage: string;
    forbiddenLabel: string;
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
    searchEntriesLabel: string;
    searchEntriesActionLabel: string;
    searchEntriesPlaceholder: string;
    contentTypeFilterLabel: string;
    allContentTypesFilterLabel: string;
    statusFilterLabel: string;
    allStatusesFilterLabel: string;
    folderFilterLabel: string;
    allFoldersFilterLabel: string;
    sortByLabel: string;
    sortRecentlyUpdatedLabel: string;
    sortOldestUpdatedLabel: string;
    sortNewestCreatedLabel: string;
    sortOldestCreatedLabel: string;
    sortContentTypeLabel: string;
    sortNameLabel: string;
    sortRelevanceLabel: string;
    rowsPerPageLabel: string;
    clearAllLabel: string;
    clearFiltersLabel: string;
    noMatchingEntriesLabel: string;
    noContentTypesLabel: string;
    retryLabel: string;
    nameColumnHeader: string;
    contentTypeColumnHeader: string;
    folderColumnHeader: string;
    updatedColumnHeader: string;
    openEntryLabelTemplate: string;
    filterChipRemoveTemplate: string;
    searchFilterChipTemplate: string;
    sortFilterChipTemplate: string;
    previousLabel: string;
    nextLabel: string;
    pageLabelTemplate: string;
    newEntryChooseTitle: string;
    newEntryChooseDescription: string;
    backToEntriesLabel: string;
    saveDraftLabel: string;
    untitledEntryLabel: string;
    localeTabsLabel: string;
    localeStatePublishedLabel: string;
    localeStatePublishedCurrentLabel: string;
    localeStateDraftChangesLabel: string;
    localeStateNeverPublishedLabel: string;
    localeStateInvalidLabel: string;
    localeStateDisabledLabel: string;
    sharedFieldsHeading: string;
    sharedFieldsDescription: string;
    localeFieldsHeadingTemplate: string;
    localeFieldsDescription: string;
    localizableFallbackTemplate: string;
    localizableFallbackEmptyTemplate: string;
    disabledLocalesTemplate: string;
    unsavedChangesConfirm: string;
    editorLoadingLabel: string;
    entryNotFoundLabel: string;
    publishDialogTitle: string;
    publishDialogDescription: string;
    publishDialogCloseLabel: string;
    publishScopeLegend: string;
    publishCurrentLocaleTemplate: string;
    publishSelectedLocalesLabel: string;
    publishAllLocalesLabel: string;
    publishSelectChangedLabel: string;
    publishSharedNoticeTemplate: string;
    publishSharedExplanation: string;
    publishSharedMissingTemplate: string;
    publishNoChangesLabel: string;
    publishConfirmCurrentTemplate: string;
    publishConfirmCurrentSharedTemplate: string;
    publishConfirmSelectedTemplate: string;
    publishConfirmSelectedSharedTemplate: string;
    publishConfirmAllLabel: string;
    publishConfirmAllSharedLabel: string;
    publishSharedScopeLabel: string;
    publishConfirmSharedLabel: string;
    publishResultPublishedTemplate: string;
    publishResultSharedTemplate: string;
    publishResultRemainingTemplate: string;
    publishResultNoRemainingLabel: string;
    localeMissingFieldsTemplate: string;
    localeChangedFieldsTemplate: string;
    publishNoSelectableLocalesLabel: string;
  };

/** Kept as an alias for components that only need the form-facing subset. */
export type ContentEntryFormLabels = ContentEntryAdminLabels;
