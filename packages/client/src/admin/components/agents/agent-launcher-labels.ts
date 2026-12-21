import type { AgentStartReasonLabels, AuthorityLineLabels } from "./agent-workspace-model";

/** Copy and navigation targets for the dashboard's Create with AI launcher (`AgentLauncher`). */
export type AgentLauncherLabels = AuthorityLineLabels &
  AgentStartReasonLabels & {
    heading: string;
    description: string;
    quickActionLabel: string;
    openComposerLabel: string;
    siteBuilderPrompt: string;
    authorityTitle: string;
    loadingLabel: string;
    errorLabel: string;
    retryLabel: string;
    reviewQueueLabel: string;
    manageAgentsLabel: string;
    createHref: string;
    reviewQueueHref: string;
    agentsSettingsHref: string;
  };
