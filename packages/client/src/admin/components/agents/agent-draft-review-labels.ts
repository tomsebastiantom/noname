import type { AgentDraftKindLabels, AgentDraftStatusLabels } from "./agent-workspace-model";

/**
 * Copy shared by every grouped draft-review surface (run workspace and reviewer queue). The component takes
 * flat props from the layout; this type is the list of those prop names.
 */
export type AgentDraftReviewLabels = AgentDraftKindLabels &
  AgentDraftStatusLabels & {
    unknownUserLabel: string;
    draftsEmptyLabel: string;
    draftTargetLabel: string;
    draftLocaleLabel: string;
    draftGeneratedLabel: string;
    draftAppliedByLabel: string;
    draftValidationLabel: string;
    draftValidatedLabel: string;
    draftInvalidLabel: string;
    draftOperationLabel: string;
    draftDiffLabel: string;
    draftNoDiffLabel: string;
    draftDiffTruncatedLabel: string;
    draftDiffPathLabel: string;
    draftDiffChangeLabel: string;
    draftDiffBeforeLabel: string;
    draftDiffAfterLabel: string;
    draftChangeAddedLabel: string;
    draftChangeRemovedLabel: string;
    draftChangeChangedLabel: string;
    draftDriftedLabel: string;
    applyAuthorityPrefix: string;
    applyAuthorityAllowedMark: string;
    applyAuthorityDeniedMark: string;
    applyAuthorityNeedsTemplate: string;
    applyAuthorityNotWiredLabel: string;
    approveAndApplyLabel: string;
    approveOnlyLabel: string;
    applyOnlyLabel: string;
    rejectDraftLabel: string;
    bulkApplyLabel: string;
    bulkApplyCountTemplate: string;
    bulkApplyDisabledLabel: string;
    approveDisabledLabel: string;
    rejectDisabledLabel: string;
    approveAndApplyAriaTemplate: string;
    approveOnlyAriaTemplate: string;
    applyAriaTemplate: string;
    rejectDraftAriaTemplate: string;
    applyDisabledNeedsTemplate: string;
    applyDisabledNotWiredLabel: string;
    draftAppliedMessage: string;
    draftApprovedMessage: string;
    draftRejectedMessage: string;
  };
