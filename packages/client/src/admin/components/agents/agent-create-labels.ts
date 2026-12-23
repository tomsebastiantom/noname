import type { AgentStartReasonLabels, AuthorityLineLabels } from "./agent-workspace-model";

/** Copy and targets for the `/admin/agents/create` composer (`AgentCreateComposer`). */
export type AgentCreateComposerLabels = AuthorityLineLabels &
  AgentStartReasonLabels & {
    title: string;
    description: string | null;
    loadingLabel: string;
    errorLabel: string;
    retryLabel: string;
    authorityTitle: string;
    authorityCannotTitle: string;
    backToDashboardLabel: string;
    reviewQueueLabel: string;
    agentsSettingsLabel: string;
    promptLabel: string;
    promptPlaceholder: string;
    promptHint: string;
    pageAddressLabel: string;
    pageAddressPlaceholder: string;
    pageAddressHint: string;
    pageAddressLanguageLabel: string;
    pageAddressRequiredLabel: string;
    pageAddressInvalidLabel: string;
    pageAddressTakenLabel: string;
    pageAddressCheckingLabel: string;
    pageAddressCheckFailedLabel: string;
    quickActionLabel: string;
    siteBuilderPrompt: string;
    modeLabel: string;
    modeDraftsLabel: string;
    modeDraftsHint: string;
    modeRequestReviewLabel: string;
    modeRequestReviewHint: string;
    startLabel: string;
    startingLabel: string;
    agentLabel: string;
    startBlockedPromptLabel: string;
    startBlockedAgentMissingLabel: string;
    createHref: string;
    reviewQueueHref: string;
    agentsSettingsHref: string;
    dashboardHref: string;
  };
