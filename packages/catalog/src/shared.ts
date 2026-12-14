import { z } from "zod";

/** Layout spec props — flat props only (all copy and behavior at the top level). See skills/spec-driven-ui/props-contract.md */
export const draftPublishLabelsSchema = z.object({
  saveLabel: z.string(),
  savingLabel: z.string(),
  publishLabel: z.string(),
  publishingLabel: z.string(),
});

export const mediaFieldLabelsSchema = z.object({
  uploadFileLabel: z.string(),
  uploadingLabel: z.string(),
  pickExistingLabel: z.string(),
  loadingAssetsLabel: z.string(),
  clearLabel: z.string(),
});

export const referenceFieldLabelsSchema = z.object({
  entriesLoadingLabel: z.string(),
  emptyLabel: z.string(),
  selectedPrefix: z.string(),
  clearLabel: z.string(),
  missingTargetMessage: z.string(),
});

export const documentFolderLabelsSchema = z.object({
  folderLabel: z.string(),
  folderPlaceholder: z.string(),
  folderHint: z.string(),
  folderNoneLabel: z.string(),
});

export const documentShareLabelsSchema = z.object({
  shareTitle: z.string(),
  shareHint: z.string(),
  shareUserLabel: z.string(),
  shareGrantLabel: z.string(),
  shareGrantingLabel: z.string(),
  shareRevokeLabel: z.string(),
  shareRevokingLabel: z.string(),
  shareGrantSuccessMessage: z.string(),
  shareRevokeSuccessMessage: z.string(),
  shareEmptyMessage: z.string(),
  shareLoadingLabel: z.string(),
  shareSelectPlaceholder: z.string(),
});

export const documentPublisherShareLabelsSchema = z.object({
  publisherShareTitle: z.string(),
  publisherShareHint: z.string(),
  publisherShareUserLabel: z.string(),
  publisherShareGrantLabel: z.string(),
  publisherShareGrantingLabel: z.string(),
  publisherShareRevokeLabel: z.string(),
  publisherShareRevokingLabel: z.string(),
  publisherShareGrantSuccessMessage: z.string(),
  publisherShareRevokeSuccessMessage: z.string(),
  publisherShareEmptyMessage: z.string(),
  publisherShareLoadingLabel: z.string(),
  publisherShareSelectPlaceholder: z.string(),
});

/** Copy for the CMS entry field controls (plain fields, JSON lists, and the email-spec editor). */
export const contentFieldLabelsSchema = z.object({
  fieldRequiredSuffix: z.string(),
  fieldLocalizedSuffix: z.string(),
  fieldChooseOptionLabel: z.string(),
  fieldEmptyOptionLabel: z.string(),
  fieldJsonArrayPlaceholder: z.string(),
  fieldMediaListPlaceholder: z.string(),
  fieldJsonListHint: z.string(),
  emailSpecHint: z.string(),
  emailSpecPreviewHeading: z.string(),
  emailSpecPreviewTitle: z.string(),
  emailSpecInvalidMessage: z.string(),
  emailSpecPreviewName: z.string(),
  emailSpecPreviewStoreName: z.string(),
  emailSpecPreviewTaskName: z.string(),
  emailSpecPreviewSummary: z.string(),
});

/** Copy for the rich-text toolbar, pickers and collaboration status. */
export const richTextEditorLabelsSchema = z.object({
  richTextPlaceholder: z.string(),
  richTextLinkPrompt: z.string(),
  richTextLinkDefault: z.string(),
  richTextBoldLabel: z.string(),
  richTextItalicLabel: z.string(),
  richTextUnderlineLabel: z.string(),
  richTextHeading2Label: z.string(),
  richTextBulletListLabel: z.string(),
  richTextOrderedListLabel: z.string(),
  richTextQuoteLabel: z.string(),
  richTextCodeLabel: z.string(),
  richTextLinkLabel: z.string(),
  richTextHorizontalRuleLabel: z.string(),
  richTextTableLabel: z.string(),
  richTextAssetBlockLabel: z.string(),
  richTextAssetInlineLabel: z.string(),
  richTextEntryBlockLabel: z.string(),
  richTextEntryInlineLabel: z.string(),
  richTextVideoBlockLabel: z.string(),
  richTextInsertAssetBlockTitle: z.string(),
  richTextInsertInlineAssetTitle: z.string(),
  richTextInsertVideoBlockTitle: z.string(),
  richTextInsertEntryBlockTitle: z.string(),
  richTextInsertInlineEntryTitle: z.string(),
  richTextCloseLabel: z.string(),
  richTextEntryTypePlaceholder: z.string(),
  richTextCollabOfflineNote: z.string(),
  richTextCollabConnectingLabel: z.string(),
  richTextCollabLiveNote: z.string(),
  richTextCollabSyncingNote: z.string(),
});

/** Copy for the content-admin list/entry views beyond the entry form itself. */
export const contentAdminExtraLabelsSchema = z.object({
  allContentTypesLinkLabel: z.string(),
  contentTypeNotFoundTemplate: z.string(),
  newEntryLabel: z.string(),
  cancelLabel: z.string(),
  foldersTitle: z.string(),
  foldersAllLabel: z.string(),
  newEntryDescriptionTemplate: z.string(),
  entryCardDescriptionTemplate: z.string(),
  entryEmptyStateLabel: z.string(),
  entryNewStateLabel: z.string(),
  contentTypeMetaTemplate: z.string(),
  notEditableFieldsTemplate: z.string(),
  contentTypesEmptyMessage: z.string(),
  contentTypesTypeColumnHeader: z.string(),
  contentTypesFieldsColumnHeader: z.string(),
  entryNewActionLabel: z.string(),
  entriesEmptyMessage: z.string(),
  entryColumnHeader: z.string(),
  entryStatusColumnHeader: z.string(),
  deleteBackrefsHeadingTemplate: z.string(),
  deleteBackrefsMoreTemplate: z.string(),
});

/** Copy for the form-builder AI authoring view. */
export const formAiLabelsSchema = z.object({
  aiCreateTitle: z.string(),
  aiRegenerateTitle: z.string(),
  aiCreateIntro: z.string(),
  aiRegenerateIntro: z.string(),
  aiPromptLabel: z.string(),
  aiPromptPlaceholder: z.string(),
  aiPromptHint: z.string(),
  aiContextSummary: z.string(),
  aiVerticalLabel: z.string(),
  aiVerticalPlaceholder: z.string(),
  aiLocalesLabel: z.string(),
  aiLocalesPresent: z.string(),
  aiLocalesMissing: z.string(),
  aiFieldTypesLabel: z.string(),
  aiFieldTypesHint: z.string(),
  aiCreateAction: z.string(),
  aiRegenerateAction: z.string(),
  aiBackToForms: z.string(),
  aiBackToDraft: z.string(),
  aiLoading: z.string(),
  aiSampleTitle: z.string(),
  aiSampleBody: z.string(),
  aiUnavailableHint: z.string(),
  aiModelLabel: z.string(),
  aiDraftProposalNote: z.string(),
  aiSampleNotSavedNote: z.string(),
  aiApplyDefinition: z.string(),
  aiApplyPatch: z.string(),
  aiPatchNeedsBase: z.string(),
  aiStaleNote: z.string(),
  aiTemplatesTitle: z.string(),
  aiTemplatesIntro: z.string(),
  aiTemplatesInRegenerate: z.string(),
  aiUseTemplate: z.string(),
  aiDefinitionDiffTitleTemplate: z.string(),
  aiPatchDiffTitleTemplate: z.string(),
  aiFieldWordOneLabel: z.string(),
  aiFieldWordManyLabel: z.string(),
  aiEditWordOneLabel: z.string(),
  aiEditWordManyLabel: z.string(),
  aiModelLineTemplate: z.string(),
  aiTokensWordLabel: z.string(),
  aiAttemptOneLabel: z.string(),
  aiAttemptManyLabel: z.string(),
  aiTemplateStatsTemplate: z.string(),
});

/** Copy for the retention + storage panel inside the form submissions view. */
export const formRetentionLabelsSchema = z.object({
  retentionTitle: z.string(),
  retentionDescription: z.string(),
  retentionStoredBytesLabel: z.string(),
  retentionStorageCapLabel: z.string(),
  retentionFilesLabel: z.string(),
  retentionRowsLabel: z.string(),
  retentionArchivedSuffixTemplate: z.string(),
  retentionOldestResponseLabel: z.string(),
  retentionNextPurgeLabel: z.string(),
  retentionNothingScheduledLabel: z.string(),
  retentionCompletedLabel: z.string(),
  retentionPartialLabel: z.string(),
  retentionPartialDaysTemplate: z.string(),
  retentionNotCapturingLabel: z.string(),
  retentionDeploymentDefaultLabel: z.string(),
  retentionDaysTemplate: z.string(),
  retentionUsagePercentTemplate: z.string(),
  retentionUsageUnavailableTemplate: z.string(),
  retentionDaysInputLabel: z.string(),
  retentionDaysPlaceholder: z.string(),
  retentionSavingLabel: z.string(),
  retentionSaveLabel: z.string(),
  retentionEmptyHint: z.string(),
  retentionInvalidTemplate: z.string(),
  retentionFrozenHint: z.string(),
  retentionSavedMessage: z.string(),
  retentionPurgeInDaysTemplate: z.string(),
  retentionPurgeTomorrowLabel: z.string(),
  retentionPurgeTodayLabel: z.string(),
  retentionPurgeOverdueTemplate: z.string(),
  retentionMissingValueLabel: z.string(),
});

/** Copy for the form share panel inside the form-builder share view. */
export const formSharePanelLabelsSchema = z.object({
  formShareTitleFallback: z.string(),
  formShareLoadingLabel: z.string(),
  formShareDraftMessage: z.string(),
  formShareMetaTemplate: z.string(),
  formShareLinkLabel: z.string(),
  formShareEmbedLabel: z.string(),
  formSharePopupLabel: z.string(),
  formShareQrAltTemplate: z.string(),
  formShareQrCaption: z.string(),
  formSharePasteHint: z.string(),
  formShareEmbedScriptLabel: z.string(),
  formShareInlineEmbedLabel: z.string(),
  formSharePopupTriggerLabel: z.string(),
  formShareEmbedNotePrefix: z.string(),
  formShareEmbedNoteMiddle: z.string(),
  formShareEmbedNoteMiddle2: z.string(),
  formShareEmbedNoteSuffix: z.string(),
  formShareCopyLabel: z.string(),
  formShareCopiedLabel: z.string(),
});

/** Copy for the submission bulk action bar. */
export const submissionBulkBarLabelsSchema = z.object({
  bulkNoRowsSelectedLabel: z.string(),
  bulkSelectedTemplate: z.string(),
  bulkMarkSpamLabel: z.string(),
  bulkArchiveLabel: z.string(),
  bulkDeletePermanentlyLabel: z.string(),
  bulkIncludePaidLabel: z.string(),
  bulkIncludePaidAriaLabel: z.string(),
  bulkClearLabel: z.string(),
  bulkTagSelectionLabel: z.string(),
  bulkTagPlaceholder: z.string(),
  bulkTagActionLabel: z.string(),
  bulkUntagActionLabel: z.string(),
  bulkInvalidTagsTemplate: z.string(),
  bulkTooManyTagsTemplate: z.string(),
  bulkDeleteConfirmOneTemplate: z.string(),
  bulkDeleteConfirmManyTemplate: z.string(),
  bulkDeleteConfirmExtraLabel: z.string(),
  bulkAuditMissingTemplate: z.string(),
  bulkSkippedTemplate: z.string(),
  bulkOutcomeDeleteTemplate: z.string(),
  bulkOutcomeSpamTemplate: z.string(),
  bulkOutcomeArchiveTemplate: z.string(),
  bulkOutcomeTagTemplate: z.string(),
  bulkOutcomeUntagTemplate: z.string(),
  bulkOutcomeDefaultTemplate: z.string(),
});

/** Copy for the public form's password gate. */
export const formPasswordGateLabelsSchema = z.object({
  formPasswordProtectedMessage: z.string(),
  formPasswordLabel: z.string(),
  formPasswordTooShortTemplate: z.string(),
  formPasswordCheckingLabel: z.string(),
  formPasswordUnlockLabel: z.string(),
});

/** Copy for the public form's file field. */
export const formFieldFileLabelsSchema = z.object({
  formFileTooManyTemplate: z.string(),
  formFilePolicyTemplate: z.string(),
  formFileUploadingLabel: z.string(),
  formFileEmptyFailureMessage: z.string(),
  formFileTooLargeFailureTemplate: z.string(),
  formFileTypeFailureTemplate: z.string(),
  formFileUnknownTypeLabel: z.string(),
  formFileHashUnavailableFailureMessage: z.string(),
  formFileTicketRefusedFailureFallback: z.string(),
  formFilePutFailedStatusTemplate: z.string(),
  formFilePutFailedMessage: z.string(),
});

/** Copy for the public form's payment field. */
export const formPaymentLabelsSchema = z.object({
  formPaymentStateAwaitingLabel: z.string(),
  formPaymentStatePaidLabel: z.string(),
  formPaymentStateFailedLabel: z.string(),
  formPaymentStateRefundedLabel: z.string(),
  formPaymentContinueLabel: z.string(),
});

/** Copy for the shared form field controls (honeypot/url/select). */
export const formFieldControlLabelsSchema = z.object({
  formHoneypotLabel: z.string(),
  formUrlPlaceholder: z.string(),
  formSelectPlaceholder: z.string(),
});

/** Nav row structure — display name in labels.nav[id] */
export const navItemConfigSchema = z.object({
  id: z.string(),
  href: z.string(),
});

export const adminLinkConfigSchema = z.object({
  id: z.string(),
  href: z.string(),
});
