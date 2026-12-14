import { useState } from "react";
import type { DraftStep } from "../../../core/workflows/model";
import { previewSends, templateLines } from "./preview";
import type { TemplatePreviewLabels } from "./workflows-admin-labels";

/**
 * The read-only send preview (P4).
 *
 * It shows what the workflow hands the comms template: the trigger, the channel, the recipient the step resolves from
 * the sample, and the variables the template receives. The template body itself belongs to comms and is not rendered
 * here — saying that is more useful than an invented email.
 */

const DEFAULT_SAMPLE = JSON.stringify(
  {
    input: { to: "sam@example.com", email: "sam@example.com", userId: "user-42" },
    facts: { item: { email: "friend@example.com" }, repeatBuyer: { member: true } },
  },
  null,
  2,
);

function parseSample(
  text: string,
  invalidJsonLabel: string,
): {
  sample: { input: Record<string, unknown>; facts: Record<string, unknown> };
  problem: string | null;
} {
  try {
    const parsed = JSON.parse(text) as unknown;
    const object =
      typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
    const input =
      typeof object.input === "object" && object.input !== null
        ? (object.input as Record<string, unknown>)
        : {};
    const facts =
      typeof object.facts === "object" && object.facts !== null
        ? (object.facts as Record<string, unknown>)
        : {};
    return { sample: { input, facts }, problem: null };
  } catch (cause) {
    return {
      sample: { input: {}, facts: {} },
      problem: cause instanceof Error ? cause.message : invalidJsonLabel,
    };
  }
}

export function TemplatePreview({
  steps,
  labels,
}: Readonly<{ steps: DraftStep[]; labels: TemplatePreviewLabels }>) {
  const [sampleText, setSampleText] = useState(DEFAULT_SAMPLE);
  const { sample, problem } = parseSample(sampleText, labels.invalidJsonLabel);
  const previews = previewSends(steps, sample, labels);

  return (
    <section className="space-y-3">
      <header>
        <h3 className="text-sm font-semibold">{labels.templatePreviewTitle}</h3>
        <p className="text-xs text-muted-foreground">{labels.templatePreviewDescription}</p>
      </header>

      <label className="block text-xs font-medium">
        {labels.sampleDataLabel}
        <textarea
          className="mt-1 h-28 w-full rounded border border-border px-2 py-1 font-mono text-xs"
          value={sampleText}
          onChange={(event) => setSampleText(event.target.value)}
        />
      </label>
      {problem ? <p className="text-xs text-destructive">{problem}</p> : null}

      {previews.length === 0 ? (
        <p className="text-xs text-muted-foreground">{labels.emptyPreviewLabel}</p>
      ) : (
        <div className="space-y-2">
          {previews.map((preview) => (
            <article key={preview.stepId} className="rounded border border-border p-2 text-xs">
              <div className="flex flex-wrap items-baseline gap-2">
                <span className="font-mono font-medium">{preview.stepId}</span>
                <span className="text-muted-foreground">{labels.triggerFieldLabel}</span>
                <code>{preview.trigger}</code>
                {preview.channel ? (
                  <>
                    <span className="text-muted-foreground">{labels.channelFieldLabel}</span>
                    <code>{preview.channel}</code>
                  </>
                ) : null}
                {preview.locale ? (
                  <>
                    <span className="text-muted-foreground">{labels.localeFieldLabel}</span>
                    <code>{preview.locale}</code>
                  </>
                ) : null}
              </div>
              <p className="mt-1">
                <span className="text-muted-foreground">{labels.recipientFieldLabel}</span>{" "}
                {preview.to.raw ? (
                  <>
                    <code>{preview.to.raw}</code> →{" "}
                    <code>{preview.to.resolved ?? labels.unresolvedInSampleLabel}</code>
                  </>
                ) : (
                  <span className="text-muted-foreground">{labels.subjectHint}</span>
                )}
                {preview.userId ? (
                  <>
                    {" · "}
                    <span className="text-muted-foreground">{labels.userIdFieldLabel}</span>{" "}
                    <code>{preview.userId}</code> {labels.userIdHint}
                  </>
                ) : null}
              </p>
              {preview.variables.length === 0 ? (
                <p className="text-muted-foreground">{labels.noVariablesLabel}</p>
              ) : (
                <ul className="mt-1 space-y-0.5 font-mono">
                  {templateLines(preview).map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              )}
              {preview.unresolved.length > 0 ? (
                <p className="mt-1 text-destructive">
                  {labels.unresolvedListTemplate.replace("{list}", preview.unresolved.join(", "))}
                </p>
              ) : null}
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
