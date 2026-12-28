import type { EvaluationRecord } from "@noname/contracts";
import type { FlagRow } from "../../../data/flags";
import { fillLabelTemplate } from "../../../lib/label-template";
import type { FeatureFlagsAdminLabels } from "./flags-labels";

/** Render a flag value for operators: booleans use the localized On/Off words, others use JSON. */
export function flagValueText(
  value: unknown,
  labels: Pick<FeatureFlagsAdminLabels, "onLabel" | "offLabel">,
): string {
  if (typeof value === "boolean") return value ? labels.onLabel : labels.offLabel;
  try {
    return JSON.stringify(value ?? null) ?? "null";
  } catch {
    return "null";
  }
}

export function flagTypeText(
  type: FlagRow["type"],
  labels: Pick<
    FeatureFlagsAdminLabels,
    "typeBooleanLabel" | "typeMultivariateLabel" | "typePercentageLabel"
  >,
): string {
  switch (type) {
    case "boolean":
      return labels.typeBooleanLabel;
    case "multivariate":
      return labels.typeMultivariateLabel;
    case "percentage":
      return labels.typePercentageLabel;
    default:
      return type;
  }
}

/** The evaluation endpoint reports a zero-based index; operators count rules from 1. */
export function flagMatchedRuleText(
  matchedRule: number | null,
  labels: Pick<FeatureFlagsAdminLabels, "matchedRuleTemplate" | "noMatchedRuleLabel">,
): string {
  if (matchedRule === null) return labels.noMatchedRuleLabel;
  return fillLabelTemplate(labels.matchedRuleTemplate, { index: matchedRule + 1 });
}

/**
 * Localized explanation for a server reason code. Unknown/future codes fall back to the raw code.
 * Callers that need the real code (audit fidelity) render it separately next to this text.
 */
export function flagReasonText(
  reason: string,
  labels: Pick<
    FeatureFlagsAdminLabels,
    | "reasonDefaultValueLabel"
    | "reasonFlagInactiveLabel"
    | "reasonScopeMismatchLabel"
    | "reasonTargetingRuleTemplate"
  >,
): string {
  if (reason === "default_value") return labels.reasonDefaultValueLabel;
  if (reason === "flag_inactive") return labels.reasonFlagInactiveLabel;
  if (reason === "scope_mismatch") return labels.reasonScopeMismatchLabel;
  const targetingRule = /^targeting_rule_(\d+)$/.exec(reason);
  if (targetingRule) {
    return fillLabelTemplate(labels.reasonTargetingRuleTemplate, {
      index: Number(targetingRule[1]) + 1,
    });
  }
  return reason;
}

export function flagStatusText(
  status: FlagRow["status"],
  labels: Pick<
    FeatureFlagsAdminLabels,
    "statusActiveLabel" | "statusInactiveLabel" | "statusArchivedLabel"
  >,
): string {
  switch (status) {
    case "active":
      return labels.statusActiveLabel;
    case "inactive":
      return labels.statusInactiveLabel;
    case "archived":
      return labels.statusArchivedLabel;
    default:
      return status;
  }
}

export function flagSubjectText(
  kind: EvaluationRecord["subjectKind"],
  labels: Pick<
    FeatureFlagsAdminLabels,
    "subjectAccountLabel" | "subjectSessionLabel" | "subjectGlobalLabel" | "subjectUnknownLabel"
  >,
): string {
  switch (kind) {
    case "account":
      return labels.subjectAccountLabel;
    case "session":
      return labels.subjectSessionLabel;
    case "global":
      return labels.subjectGlobalLabel;
    case null:
      return labels.subjectUnknownLabel;
    default:
      return kind;
  }
}
