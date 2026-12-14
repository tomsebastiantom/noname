import { isJsonObject } from "../../../core/workflows/json-schema";
import { type DraftStep, stepParamsObject } from "../../../core/workflows/model";
import { fillWorkflowLabel as fill, type TemplatePreviewLabels } from "./workflows-admin-labels";

/**
 * The read-only send preview (WORKFLOW-BUILD-SEQUENCE P4): the variables a `send` step hands to the comms template.
 *
 * The workflow grammar does not carry template text — `send` names a comms `trigger`, and comms resolves the template
 * and renders it. So there is no honest client-side "render the email". What the workflow *does* decide, and what this
 * preview shows, is the `notify()` input the runner builds: the trigger, the channel, the recipient the step resolves,
 * and the variables the template receives.
 *
 * Dot paths resolve against the same documented scope the runner uses (`{ input, facts }`). This is a preview of a
 * sample, not a claim about a live run: an unresolved path is shown as unresolved rather than guessed.
 */
export interface SendPreviewVariable {
  name: string;
  value: string;
  source: "step" | "sample";
}

export interface SendPreview {
  stepId: string;
  trigger: string;
  channel: string | null;
  locale: string | null;
  /** `to` is a dot path in the grammar, so it is always resolved against the sample scope. */
  to: { raw: string | null; resolved: string | null };
  /** Shown as authored: the runner at this revision takes the subject from the run's input/facts. */
  userId: string | null;
  variables: SendPreviewVariable[];
  unresolved: string[];
}

export interface PreviewSample {
  input: Record<string, unknown>;
  facts: Record<string, unknown>;
}

const DOT_PATH = /^[a-z][a-zA-Z0-9_]*(?:\.[a-z][a-zA-Z0-9_]*)*$/;

/** Resolve a dot path in `{ input, facts }` without inventing defaulting the runner does not do. */
export function resolveScopePath(scope: PreviewSample, path: string): unknown {
  const segments = path.split(".");
  let current: unknown = scope;
  for (const segment of segments) {
    if (!isJsonObject(current)) return undefined;
    current = current[segment];
    if (current === undefined) return undefined;
  }
  return current;
}

function literal(value: unknown): string | null {
  if (typeof value === "string") return value.trim() ? value.trim() : null;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return null;
}

/**
 * The preview, or null when the step is not a `send`.
 *
 * The recipient follows the runner's own rule: `to` is a dot path into `{ input, facts }`. There is no literal-address
 * branch, because the grammar rejects an address (no `@` allowed) — a value that is not a path is a definition the
 * server already refused, so the preview reports it unresolved rather than guessing.
 */
export function previewSend(
  step: DraftStep,
  sample: PreviewSample,
  labels: TemplatePreviewLabels,
): SendPreview | null {
  if (step.kind !== "send") return null;
  const params = stepParamsObject(step);
  const trigger = literal(params.trigger) ?? labels.noTriggerLabel;
  const channel = literal(params.channel);
  const locale = literal(params.locale);
  const unresolved: string[] = [];

  const rawTo = literal(params.to);
  let resolvedTo: string | null = null;
  if (rawTo) {
    if (DOT_PATH.test(rawTo)) {
      resolvedTo = literal(resolveScopePath(sample, rawTo));
      if (resolvedTo === null) {
        unresolved.push(fill(labels.unresolvedFieldTemplate, { field: "to", path: rawTo }));
      }
    } else {
      unresolved.push(fill(labels.unresolvedNotDotPathTemplate, { field: "to", path: rawTo }));
    }
  }

  const variables: SendPreviewVariable[] = [];
  const rawVariables = isJsonObject(params.variables) ? params.variables : {};
  for (const [name, value] of Object.entries(rawVariables)) {
    const text = literal(value);
    if (text === null) continue;
    variables.push({ name, value: text, source: "step" });
  }

  return {
    stepId: step.id,
    trigger,
    channel,
    locale,
    to: { raw: rawTo, resolved: resolvedTo },
    userId: literal(params.userId),
    variables,
    unresolved,
  };
}

/**
 * Every send preview in a draft, in step order, including the sends nested in a `foreach`.
 *
 * A nested send is still a send: it runs once per item and its `to` usually reads the bound item
 * (`facts.item.email`), so the same sample previews it. Its label names both steps (`each/notify`) because the nested
 * id is only unique inside its loop.
 */
export function previewSends(
  steps: DraftStep[],
  sample: PreviewSample,
  labels: TemplatePreviewLabels,
  prefix = "",
): SendPreview[] {
  return steps.flatMap((step) => {
    const label = prefix ? `${prefix}/${step.id}` : step.id;
    const preview = previewSend(step, sample, labels);
    const out: SendPreview[] = preview ? [{ ...preview, stepId: label }] : [];
    if (step.kind === "foreach") {
      const raw = stepParamsObject(step).steps;
      const nested = Array.isArray(raw)
        ? raw.filter(isJsonObject).map((entry) => entry as unknown as DraftStep)
        : [];
      out.push(...previewSends(nested, sample, labels, label));
    }
    return out;
  });
}

/**
 * What the template receives, as a `{{name}}` view an author can paste into a comms template.
 *
 * A variable the template expects but the step does not supply is not invented; `variables` is exactly what the step
 * declares (the runner passes only those).
 */
export function templateLines(preview: SendPreview): string[] {
  if (preview.variables.length === 0) return [];
  return preview.variables.map((variable) => `{{${variable.name}}} = ${variable.value}`);
}
