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
    refreshLabel: string;
    refreshingLabel: string;
  };
