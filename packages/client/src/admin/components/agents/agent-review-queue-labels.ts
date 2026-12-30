import type { AgentDraftReviewLabels } from "./agent-draft-review-labels";
import type { AgentRunStatusLabels } from "./agent-workspace-model";

/** Flat copy for the `/admin/settings/agents/review` reviewer queue (`AgentReviewQueue`). */
export type AgentReviewQueueLabels = AgentDraftReviewLabels &
  AgentRunStatusLabels & {
    unknownUserLabel: string;
    title: string;
    description: string | null;
    loadingLabel: string;
    errorLabel: string;
    retryLabel: string;
    emptyLabel: string;
    reviewRequestTitle: string;
    runLabel: string;
    requestedByTemplate: string;
    requestedAtLabel: string;
    noteLabel: string;
    openRunLabel: string;
    canReviewLabel: string;
    applyBlockedLabel: string;
    waitingOnSomeoneElseLabel: string;
    refreshLabel: string;
    refreshingLabel: string;
    previousLabel: string;
    nextLabel: string;
    sectionsAriaLabel: string;
    needsMyReviewSectionLabel: string;
    waitingOnSomeoneElseSectionLabel: string;
    readyToApplySectionLabel: string;
    sectionEmptyLabel: string;
    previewAriaLabel: string;
    draftCountTemplate: string;
    provenanceTitle: string;
    provenanceAgentLabel: string;
    provenanceModelLabel: string;
    provenanceSourcesLabel: string;
    provenanceNotRecordedLabel: string;
    requestChangesLabel: string;
    requestChangesHint: string;
    requestChangesReasonLabel: string;
    requestChangesReasonPlaceholder: string;
    requestChangesSubmitLabel: string;
    requestChangesCancelLabel: string;
    requestChangesMessage: string;
  };
