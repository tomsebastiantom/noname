import type { GeneratedWorkflowDto } from "@noname/contracts/ai";
import { useState } from "react";
import type { WorkflowsAdminLabels } from "./workflows-admin-labels";
import { fillWorkflowLabel } from "./workflows-admin-labels";

/**
 * The AI proposal panel (DECISION-WORKFLOW-AUTHORING-UX D7).
 *
 * A prompt box that asks `generateWorkflowProposal` for a server-validated document and offers "Apply to draft".
 * The proposal is never applied automatically and never saved by this view: `onApply` hands the document to the
 * panel's ordinary draft state, and the operator saves and publishes through the existing definitions route.
 * `mode: "mock"` is shown as a sample and the apply control is disabled for it, mirroring the forms generation rule
 * (a no-credentials double is not a generated draft).
 */
export function WorkflowAiPanel({
  labels,
  proposal,
  error,
  loading,
  hasDraft,
  onGenerate,
  onApply,
}: {
  labels: WorkflowsAdminLabels;
  proposal: GeneratedWorkflowDto | null;
  error: string | null;
  loading: boolean;
  hasDraft: boolean;
  onGenerate: (prompt: string) => void;
  onApply: () => void;
}) {
  const [prompt, setPrompt] = useState("");
  return (
    <section className="rounded border border-border p-3">
      <details>
        <summary className="cursor-pointer text-sm font-semibold">{labels.aiTitle}</summary>
        <p className="mt-1 text-xs text-muted-foreground">{labels.aiDescription}</p>
        <label className="mt-2 block text-xs">
          <span className="block text-muted-foreground">{labels.aiPromptLabel}</span>
          <textarea
            className="mt-1 h-20 w-full rounded border border-border px-2 py-1 text-sm"
            value={prompt}
            placeholder={labels.aiPromptPlaceholder}
            onChange={(event) => setPrompt(event.target.value)}
          />
        </label>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="rounded border border-border px-3 py-1 text-sm"
            disabled={loading || !prompt.trim()}
            onClick={() => onGenerate(prompt.trim())}
          >
            {loading ? labels.aiRegeneratingLabel : labels.aiGenerateLabel}
          </button>
          {error ? (
            <p className="text-xs text-destructive">
              {fillWorkflowLabel(labels.aiErrorTemplate, { error })}
            </p>
          ) : null}
        </div>
        {proposal ? (
          <div className="mt-2 rounded border border-border p-2 text-xs">
            <p className="text-muted-foreground">
              {fillWorkflowLabel(labels.aiProposalSummaryTemplate, {
                steps: proposal.summary.steps,
                event: proposal.summary.event,
              })}
            </p>
            {proposal.mode === "mock" ? (
              <p className="mt-1 text-amber-600">{labels.aiSampleLabel}</p>
            ) : null}
            <div className="mt-2">
              <button
                type="button"
                className="rounded border border-border px-3 py-1 text-sm"
                disabled={proposal.mode === "mock"}
                onClick={onApply}
              >
                {labels.aiApplyLabel}
              </button>
              {hasDraft && proposal.mode !== "mock" ? (
                <span className="ml-2 text-muted-foreground">{labels.aiIncludesDraftNote}</span>
              ) : null}
            </div>
          </div>
        ) : null}
      </details>
    </section>
  );
}
