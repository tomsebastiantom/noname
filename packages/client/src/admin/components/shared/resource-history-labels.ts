/** Flat label contract shared by the flags and content edit-history/lifecycle panels. */
export type ResourceHistoryLabels = {
  editHistoryTitle: string;
  editHistoryDescription: string;
  editHistoryEmptyLabel: string;
  editHistoryLoadingLabel: string;
  editHistoryTimeLabel: string;
  editHistoryActorLabel: string;
  editHistoryActionLabel: string;
  editHistoryFieldLabel: string;
  editHistoryFromLabel: string;
  editHistoryToLabel: string;
  editHistoryActorFilterLabel: string;
  editHistoryActionFilterLabel: string;
  editHistoryFieldFilterLabel: string;
  editHistoryApplyFiltersLabel: string;
  editHistoryClearFiltersLabel: string;
  editHistoryRevisionLabel: string;
  ownerLabel: string;
  ownerMissingLabel: string;
  assignOwnerLabel: string;
  clearOwnerLabel: string;
  usageLabel: string;
  usageWindowTemplate: string;
  usageNeverLabel: string;
  staleLabel: string;
  staleNotLabel: string;
  staleReasonOwnerMissingLabel: string;
  staleReasonUnusedLabel: string;
  staleReasonNeverPublishedLabel: string;
  staleReasonNotUpdatedLabel: string;
  unarchiveLabel: string;
  unarchivingLabel: string;
};

/** Extra copy for document-backed history panels (content entries and layouts). */
export type DocumentHistoryLabels = ResourceHistoryLabels & {
  archiveLabel: string;
  archivingLabel: string;
  archiveConfirmMessage: string;
  archivedNotice: string;
  editHistoryScopeLabel: string;
  editHistoryScopeSharedLabel: string;
};

/** What the presentational panel reads; flags has no document archive/scope controls, so those stay optional. */
export type ResourceHistoryPanelLabels = ResourceHistoryLabels &
  Partial<
    Pick<
      DocumentHistoryLabels,
      "archiveLabel" | "archivingLabel" | "editHistoryScopeLabel" | "editHistoryScopeSharedLabel"
    >
  >;
