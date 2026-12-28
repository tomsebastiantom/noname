import { featureFlagsAdminLabels } from "@noname/layout-defaults";
import { describe, expect, it } from "vitest";
import type { FlagRow } from "../../../data/flags";
import { flagMatchedRuleText, flagReasonText, flagTypeText } from "./flag-display";

describe("flag display localization", () => {
  it("maps flag types and keeps unknown tokens as a fallback", () => {
    const labels = featureFlagsAdminLabels;
    expect(flagTypeText("boolean", labels)).toBe(labels.typeBooleanLabel);
    expect(flagTypeText("multivariate", labels)).toBe(labels.typeMultivariateLabel);
    expect(flagTypeText("percentage", labels)).toBe(labels.typePercentageLabel);
    expect(flagTypeText("future_type" as FlagRow["type"], labels)).toBe("future_type");
  });

  it("renders matchedRule from 1 while None stays None", () => {
    const labels = featureFlagsAdminLabels;
    expect(flagMatchedRuleText(null, labels)).toBe(labels.noMatchedRuleLabel);
    expect(flagMatchedRuleText(0, labels)).toBe(labels.matchedRuleTemplate.replace("{index}", "1"));
    expect(flagMatchedRuleText(1, labels)).toBe(labels.matchedRuleTemplate.replace("{index}", "2"));
  });

  it("localizes known reason codes and falls back to the raw code for unknown ones", () => {
    const labels = featureFlagsAdminLabels;
    expect(flagReasonText("default_value", labels)).toBe(labels.reasonDefaultValueLabel);
    expect(flagReasonText("flag_inactive", labels)).toBe(labels.reasonFlagInactiveLabel);
    expect(flagReasonText("scope_mismatch", labels)).toBe(labels.reasonScopeMismatchLabel);
    expect(flagReasonText("targeting_rule_1", labels)).toBe(
      labels.reasonTargetingRuleTemplate.replace("{index}", "2"),
    );
    expect(flagReasonText("future_reason", labels)).toBe("future_reason");
  });
});
