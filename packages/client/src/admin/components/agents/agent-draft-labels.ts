/**
 * Copy for the draft review panel (`AgentDraftsAdmin`).
 *
 * Every string is supplied by the layout spec (`adminAgentReviewSpec`); the component never carries copy of its own
 * (props-contract). Grouped by the section that renders it.
 */
export type AgentDraftsAdminLabels = {
  title: string;
  description: string | null;
  loadingLabel: string;
  previousLabel: string;
  nextLabel: string;
  forbiddenLabel: string;

  draftsSectionTitle: string;
  draftsSectionDescription: string;
  emptyDraftsLabel: string;
  agentColumnHeader: string;
  kindColumnHeader: string;
  statusColumnHeader: string;
  driftColumnHeader: string;
  summaryColumnHeader: string;
  createdColumnHeader: string;
  reviewLabel: string;
  closeDraftLabel: string;

  driftNewLabel: string;
  driftCurrentLabel: string;
  driftDriftedLabel: string;
  driftUnknownLabel: string;

  reviewSectionTitle: string;
  baseHashLabel: string;
  currentHashLabel: string;
  noBaseLabel: string;
  diffTruncatedLabel: string;
  noDiffLabel: string;
  diffPathColumnHeader: string;
  diffChangeColumnHeader: string;
  diffBeforeColumnHeader: string;
  diffAfterColumnHeader: string;
  changeAddedLabel: string;
  changeRemovedLabel: string;
  changeChangedLabel: string;

  approveDraftLabel: string;
  applyDraftLabel: string;
  rejectDraftLabel: string;
  draftApprovedMessage: string;
  draftAppliedMessage: string;
  draftRejectedMessage: string;
  driftBlocksApplyLabel: string;

  approvalsSectionTitle: string;
  approvalsSectionDescription: string;
  approvalsForbiddenLabel: string;
  emptyApprovalsLabel: string;
  approvalRunLabel: string;
  approvalToolColumnHeader: string;
  approvalDecisionColumnHeader: string;
  approveToolLabel: string;
  rejectToolLabel: string;
  toolApprovedMessage: string;
  toolRejectedMessage: string;
  toolDecisionPendingLabel: string;
  loadMoreApprovalsLabel: string;
  runResumesLabel: string;
};
