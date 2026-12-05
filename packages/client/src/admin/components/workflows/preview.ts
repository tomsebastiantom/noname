import { isJsonObject } from "./json-schema";
import { type DraftStep, stepParamsObject } from "./model";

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
export function previewSend(step: DraftStep, sample: PreviewSample): SendPreview | null {
  if (step.kind !== "send") return null;
  const params = stepParamsObject(step);
  const trigger = literal(params.trigger) ?? "(no trigger)";
  const channel = literal(params.channel);
  const locale = literal(params.locale);
  const unresolved: string[] = [];

  const rawTo = literal(params.to);
  let resolvedTo: string | null = null;
  if (rawTo) {
    if (DOT_PATH.test(rawTo)) {
      resolvedTo = literal(resolveScopePath(sample, rawTo));
      if (resolvedTo === null) unresolved.push(`to (${rawTo})`);
    } else {
      unresolved.push(`to (${rawTo} is not a dot path)`);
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

/** Every send preview in a draft, in step order. */
export function previewSends(steps: DraftStep[], sample: PreviewSample): SendPreview[] {
  return steps.flatMap((step) => {
    const preview = previewSend(step, sample);
    return preview ? [preview] : [];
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
