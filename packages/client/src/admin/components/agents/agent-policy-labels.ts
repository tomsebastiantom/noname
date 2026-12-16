/**
 * Copy for the per-agent policy and kill-switch panel (`AgentPolicyForm`).
 *
 * Every string is supplied by the layout spec (`adminAgentPolicySpec`); the component never carries copy of its own
 * (props-contract).
 */
export type AgentPolicyAdminLabels = {
  /** Cursor pager for the kill-switch table. */
  previousLabel: string;
  nextLabel: string;
  title: string;
  description: string | null;
  loadingLabel: string;
  forbiddenLabel: string;

  spendSectionTitle: string;
  spendLabel: string;
  budgetStateLabel: string;
  periodStartLabel: string;

  policySectionTitle: string;
  policySectionDescription: string;
  agentColumnHeader: string;
  typeColumnHeader: string;
  draftKindsColumnHeader: string;
  noDraftKindsLabel: string;
  toolsColumnHeader: string;
  runCeilingColumnHeader: string;
  monthlyBudgetColumnHeader: string;
  actionsPerRunColumnHeader: string;
  runsPerMinuteColumnHeader: string;
  overrideColumnHeader: string;
  overrideOnLabel: string;
  overrideOffLabel: string;
  killStateColumnHeader: string;
  killTenantLabel: string;
  killAgentLabel: string;
  killOffLabel: string;
  editPolicyLabel: string;
  savePolicyLabel: string;
  savingPolicyLabel: string;
  cancelLabel: string;
  clearOverrideLabel: string;
  invalidPolicyNumberLabel: string;
  policySavedMessage: string;
  overrideClearedMessage: string;
  policyForbiddenLabel: string;

  killSwitchesSectionTitle: string;
  killSwitchesSectionDescription: string;
  killSwitchesForbiddenLabel: string;
  emptyKillSwitchesLabel: string;
  killSwitchScopeColumnHeader: string;
  killSwitchStateColumnHeader: string;
  killSwitchOnLabel: string;
  killSwitchOffLabel: string;
  killSwitchReasonColumnHeader: string;
  killSwitchUpdatedColumnHeader: string;
  enableSwitchLabel: string;
  clearSwitchLabel: string;
  killSwitchEnabledMessage: string;
  killSwitchClearedMessage: string;
};
