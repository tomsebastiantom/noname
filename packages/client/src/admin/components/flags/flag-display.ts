import type { EvaluationRecord } from "@noname/contracts";
import type { FlagRow } from "../../../data/flags";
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
