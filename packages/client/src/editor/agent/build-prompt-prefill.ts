import type { AgentTargetField } from "../hooks/editor-session";
import type { EditorShellLabels } from "../schemas/components";

export function buildAgentPromptPrefill(
  input: {
    templateName: string;
    componentType: string | null;
    agentTargetField: AgentTargetField | null;
  },
  labels: EditorShellLabels,
): string {
  const parts: string[] = [];
  if (input.templateName) {
    parts.push(labels.agentPromptPageTemplate.replace("{templateName}", input.templateName));
  }
  if (input.componentType) {
    parts.push(
      labels.agentPromptSelectedBlockTemplate.replace("{componentType}", input.componentType),
    );
  }
  if (input.agentTargetField?.fieldType === "richText") {
    parts.push(
      labels.agentPromptFocusRichTextFieldTemplate.replace(
        "{fieldLabel}",
        input.agentTargetField.fieldLabel,
      ),
    );
    if (input.agentTargetField.excerpt) {
      parts.push(
        labels.agentPromptCurrentExcerptTemplate.replace(
          "{excerpt}",
          input.agentTargetField.excerpt,
        ),
      );
    }
  } else if (input.agentTargetField) {
    parts.push(
      labels.agentPromptFocusFieldTemplate.replace(
        "{fieldLabel}",
        input.agentTargetField.fieldLabel,
      ),
    );
  }
  if (parts.length === 0) return "";
  return `${parts.join(" ")}\n\n`;
}

export function buildAgentPromptPlaceholder(
  input: {
    defaultPlaceholder: string;
    templateName: string;
    componentType: string | null;
    richTextTarget: { fieldLabel: string } | null;
    agentLabel: string | null;
  },
  labels: EditorShellLabels,
): string {
  const agent = input.agentLabel ?? labels.agentPromptFallbackAgentLabel;
  if (input.richTextTarget) {
    return labels.agentPromptPlaceholderRichTextTemplate
      .replace("{agent}", agent)
      .replace("{fieldLabel}", input.richTextTarget.fieldLabel);
  }
  if (input.componentType) {
    return labels.agentPromptPlaceholderBlockTemplate
      .replace("{agent}", agent)
      .replace("{componentType}", input.componentType);
  }
  if (input.templateName) {
    return labels.agentPromptPlaceholderPageTemplate
      .replace("{agent}", agent)
      .replace("{templateName}", input.templateName);
  }
  return input.defaultPlaceholder;
}
