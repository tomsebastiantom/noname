import type { AdminComponentProps } from "@noname/catalog";

/**
 * The workflow admin panel's flattened copy props.
 *
 * The catalogue schema is the single declaration of the keys (`AdminComponentProps<"WorkflowsAdmin">`); the nested
 * builder / editor / preview / run-history components take typed subsets of the same flat props. Defaults live in
 * `@noname/layout-defaults` (`workflowsAdminLabels`).
 */
export type WorkflowsAdminLabels = AdminComponentProps<"WorkflowsAdmin">;

type ParamEditorLabelKey =
  | "chooseOptionLabel"
  | "followingStepOptionLabel"
  | "itemCountTemplate"
  | "maxItemsSuffixTemplate"
  | "itemLabelTemplate"
  | "removeLabel"
  | "addItemLabel"
  | "scalarInputHint"
  | "addEntryLabel"
  | "amountLabel"
  | "unitLabel"
  | "invalidJsonLabel"
  | "switchCasesHint"
  | "defaultCaseLabel"
  | "caseLabelTemplate"
  | "upLabel"
  | "downLabel"
  | "defaultCaseHint"
  | "emptyConditionHint"
  | "factPathLabel"
  | "factPathPlaceholder"
  | "operatorLabel"
  | "valueLabel"
  | "valueJsonArrayLabel"
  | "valueJsonObjectLabel"
  | "valueTypeLabel"
  | "valueTypeTextLabel"
  | "valueTypeNumberLabel"
  | "valueTypeBooleanLabel"
  | "booleanTrueLabel"
  | "booleanFalseLabel"
  | "addConditionLabel"
  | "gotoLabel"
  | "addCaseLabel"
  | "addDefaultCaseLabel"
  | "chooseAudienceOptionLabel"
  | "addAudienceTestLabel"
  | "audienceNoResolveTemplate"
  | "thatAudienceLabel"
  | "nestedStepsHintTemplate"
  | "stepIdLabel"
  | "stepKindFieldLabel"
  | "addNestedStepLabel";

export type ParamEditorLabels = Pick<WorkflowsAdminLabels, ParamEditorLabelKey>;

type TemplatePreviewLabelKey =
  | "templatePreviewTitle"
  | "templatePreviewDescription"
  | "sampleDataLabel"
  | "invalidJsonLabel"
  | "emptyPreviewLabel"
  | "triggerFieldLabel"
  | "channelFieldLabel"
  | "localeFieldLabel"
  | "recipientFieldLabel"
  | "unresolvedInSampleLabel"
  | "subjectHint"
  | "userIdFieldLabel"
  | "userIdHint"
  | "noVariablesLabel"
  | "unresolvedListTemplate";

export type TemplatePreviewLabels = Pick<WorkflowsAdminLabels, TemplatePreviewLabelKey>;

type WorkflowBuilderLabelKey =
  | "builderTitle"
  | "builderDescription"
  | "validatingLabel"
  | "notValidatedLabel"
  | "publishableLabel"
  | "issueCountTemplate"
  | "validateNowLabel"
  | "nameLabel"
  | "triggerEventLabel"
  | "triggerEventPlaceholder"
  | "descriptionLabel"
  | "nameHint"
  | "stepsTitle"
  | "emptyStepsLabel"
  | "upLabel"
  | "downLabel"
  | "removeLabel"
  | "stepKindLabel"
  | "stepKindParksSuffix"
  | "addStepLabel"
  | "stepLimitReachedTemplate"
  | "selectedStepTitle"
  | "selectStepHint"
  | "stepIdLabel"
  | "stepKindFieldLabel"
  | "userIdParamNote"
  | "nextLabel"
  | "followingStepOptionLabel"
  | "catchLabel"
  | "failRunOptionLabel"
  | "retryAttemptsLabel"
  | "audienceLabel"
  | "chooseAudienceOptionLabel"
  | "audienceHint"
  | "switchAudienceHint"
  | "builderSavingLabel"
  | "saveVersionLabel"
  | "publishingLabel"
  | "saveAndPublishLabel"
  | "fixIssuesHint"
  | "notAvailableTemplate";

export type WorkflowBuilderLabels = Pick<WorkflowsAdminLabels, WorkflowBuilderLabelKey> &
  ParamEditorLabels &
  TemplatePreviewLabels;

type RunHistoryLabelKey =
  | "runHistoryTitle"
  | "runHistoryDescription"
  | "workflowFilterLabel"
  | "workflowFilterPlaceholder"
  | "statusFilterLabel"
  | "anyOptionLabel"
  | "applyLabel"
  | "refreshLabel"
  | "refreshingLabel"
  | "openRunByIdLabel"
  | "openRunIdPlaceholder"
  | "openLabel"
  | "missingRunListTitle"
  | "missingRunListDescription"
  | "showingRunsTemplate"
  | "previousLabel"
  | "nextPageLabel"
  | "noRunsLabel"
  | "statusColumnHeader"
  | "workflowColumnHeader"
  | "stepColumnHeader"
  | "startedColumnHeader"
  | "parkedUntilColumnHeader"
  | "loadingRunLabel"
  | "runResumedMessage"
  | "runCancelledMessage"
  | "startedLabel"
  | "finishedLabel"
  | "currentStepLabel"
  | "stepsCompletedLabel"
  | "nextStepAtLabel"
  | "resumeNowLabel"
  | "cancelRunLabel"
  | "whySkippedTitle"
  | "noSkippedMessage"
  | "triggerFieldLabel"
  | "kindSuffixTemplate"
  | "channelSuffixTemplate"
  | "stepsAndFactsTitle"
  | "kindColumnHeader"
  | "stateColumnHeader"
  | "factColumnHeader"
  | "timelineTitle";

export type RunHistoryLabels = Pick<WorkflowsAdminLabels, RunHistoryLabelKey>;

/** Fill a `{name}` placeholder in a layout-owned sentence. The sentence stays the layout's; the value is data. */
export function fillWorkflowLabel(
  template: string,
  values: Record<string, string | number>,
): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in values ? String(values[key]) : match,
  );
}
