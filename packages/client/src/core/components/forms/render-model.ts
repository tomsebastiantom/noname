import { type FormDefinition, resolveFieldLabel } from "@noname/documents";

/**
 * The renderer's model — the parts of "what does this page show" that are worth testing without a DOM.
 *
 * `FormBlock` renders from the *evaluation*, never from its own reading of the conditions: `visible`, `visibleSteps`,
 * `computed` and `ending` all come from the same `evaluateForm` the submit handler runs, so the browser cannot drift
 * from the server (RFC-FORM-002 §4.1). This module only arranges the result into pages and prunes state.
 */

export interface FormPage {
  /** The step key, or null for the page that carries fields belonging to no step. */
  key: string | null;
  title: string | null;
  fieldKeys: string[];
}

/**
 * The pages the visitor walks: one page per visible step, with fields that belong to no step rendered before step 1
 * (RFC-FORM-002 §5.1). A step with no visible field is already absent from `visibleSteps`.
 */
export function buildPages(
  definition: FormDefinition,
  evaluation: { visible: string[]; visibleSteps: number[] },
  locale?: string,
): FormPage[] {
  const visible = new Set(evaluation.visible);
  const steps = definition.steps ?? [];
  const visibleFields = definition.fields
    .filter((field) => visible.has(field.key))
    .map((field) => field.key);

  if (steps.length === 0) {
    return visibleFields.length > 0 ? [{ key: null, title: null, fieldKeys: visibleFields }] : [];
  }

  const inStep = new Set<string>();
  for (const step of steps) for (const key of step.fields) inStep.add(key);
  const unassigned = visibleFields.filter((key) => !inStep.has(key));

  const pages: FormPage[] = evaluation.visibleSteps.map((index) => {
    const step = steps[index];
    return {
      key: step?.key ?? null,
      title: step ? resolveFieldLabel(step.title, locale) : null,
      fieldKeys: (step?.fields ?? []).filter((key) => visible.has(key)),
    };
  });

  if (pages.length === 0) {
    return unassigned.length > 0 ? [{ key: null, title: null, fieldKeys: unassigned }] : [];
  }
  // Fields that belong to no step belong to the first page — "rendered before step 1".
  if (unassigned.length > 0)
    pages[0] = {
      ...(pages[0] as FormPage),
      fieldKeys: [...unassigned, ...(pages[0] as FormPage).fieldKeys],
    };
  return pages;
}

/**
 * The answers that are still on screen.
 *
 * When an answer hides another field, that field's value is still in the renderer's state — and the server would
 * (correctly) reject it as an answer to a field the visitor never saw. Dropping it here, rather than filtering at
 * submit time only, is what keeps the visitor's own state honest: what is rendered is what is held.
 */
export function pruneHiddenAnswers(
  answers: Record<string, unknown>,
  visible: readonly string[],
  fieldKeys: readonly string[],
): { answers: Record<string, unknown>; changed: boolean } {
  const allowed = new Set(visible);
  const known = new Set(fieldKeys);
  const next: Record<string, unknown> = {};
  let changed = false;
  for (const [key, value] of Object.entries(answers)) {
    if (known.has(key) && !allowed.has(key)) {
      changed = true;
      continue;
    }
    next[key] = value;
  }
  return { answers: changed ? next : answers, changed };
}

/**
 * The page a field is rendered on, or -1 when it is on no page (hidden under the current answers).
 *
 * Used by the submit path: an error on a page the visitor is not looking at must move them to it — a focus call
 * against a field that is not in the DOM does nothing, which is how a multi-step form appears to fail silently.
 */
export function pageIndexOf(pages: readonly FormPage[], fieldKey: string): number {
  return pages.findIndex((page) => page.fieldKeys.includes(fieldKey));
}

/** The field answers only (control keys such as the honeypot are transport, not answers). */
export function fieldAnswers(
  answers: Record<string, unknown>,
  fieldKeys: readonly string[],
): Record<string, unknown> {
  const known = new Set(fieldKeys);
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(answers)) if (known.has(key)) out[key] = value;
  return out;
}
