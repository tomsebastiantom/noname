import {
  type FormDefinition,
  type FormField,
  type FormFieldError,
  evaluateForm,
  formatComputedValue,
  labelOf,
  pipeAnswers,
  resolveFieldLabel,
  validateFormSubmission,
} from "@noname/documents";
import { useEffect, useMemo, useState } from "react";
import { Button } from "../../../components/ui/button";
import type { FormFieldViewLabels } from "../../../core/components/forms/field-view";
import { FormFieldView } from "../../../core/components/forms/field-view";
import {
  buildPages,
  fieldAnswers,
  pageIndexOf,
  pruneHiddenAnswers,
} from "../../../core/components/forms/render-model";

export type FormDraftPreviewLabels = FormFieldViewLabels & {
  backToFieldsAction: string;
  draftPreviewTitle: string;
  draftPreviewRevisionTemplate: string;
  draftPreviewTestNotice: string;
  draftPreviewHint: string;
  previewTestSubmitLabel: string;
  previewPreviousStepLabel: string;
  previewNextStepLabel: string;
  previewStepProgressTemplate: string;
  previewSuccessMessage: string;
  previewErrorMessage: string;
  previewEmptyFieldsMessage: string;
  previewFileUnavailableLabel: string;
};

type PreviewResult = {
  ending: string | null;
  computed: Record<string, number>;
  answers: Record<string, unknown>;
};

function fillTemplate(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in values ? String(values[key]) : match,
  );
}

function toErrorMap(errors: FormFieldError[]): Record<string, string> {
  const map: Record<string, string> = {};
  for (const error of errors) if (error.field) map[error.field] = error.message;
  return map;
}

/**
 * Client-only draft preview: the same evaluator and field controls as the public form, with a
 * local test submit that validates and shows the ending/computed result without any API call.
 */
export function FormDraftPreview({
  definition,
  revision,
  statusLabel,
  formId,
  labels,
  onBackToFields,
}: {
  definition: FormDefinition;
  revision: number;
  statusLabel: string;
  formId: string;
  labels: FormDraftPreviewLabels;
  onBackToFields: () => void;
}) {
  const [answers, setAnswers] = useState<Record<string, unknown>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pageIndex, setPageIndex] = useState(0);
  const [result, setResult] = useState<PreviewResult | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const evaluation = useMemo(
    () => evaluateForm({ definition, data: answers, mode: "preview" }),
    [definition, answers],
  );
  const pages = useMemo(() => buildPages(definition, evaluation), [definition, evaluation]);
  const clampedPageIndex = pages.length === 0 ? 0 : Math.min(pageIndex, pages.length - 1);
  const requiredKeys = useMemo(() => new Set(evaluation.required), [evaluation.required]);

  const prunedAnswers = useMemo(
    () =>
      pruneHiddenAnswers(
        answers,
        evaluation.visible,
        definition.fields.map((f) => f.key),
      ),
    [answers, definition.fields, evaluation.visible],
  );
  useEffect(() => {
    if (!prunedAnswers.changed) return;
    setAnswers(prunedAnswers.answers);
  }, [prunedAnswers]);

  useEffect(() => {
    if (pages.length === 0) return;
    if (pageIndex > pages.length - 1) setPageIndex(pages.length - 1);
  }, [pages.length, pageIndex]);

  function updateAnswer(field: FormField, value: unknown) {
    setAnswers((current) => ({ ...current, [field.key]: value }));
    setFormError(null);
    setErrors((current) => {
      if (!(field.key in current)) return current;
      const { [field.key]: _removed, ...rest } = current;
      return rest;
    });
  }

  function fail(fieldErrors: FormFieldError[]) {
    setErrors(toErrorMap(fieldErrors));
    setFormError(labels.previewErrorMessage);
    const first = fieldErrors.find((error) => error.field);
    if (!first?.field) return;
    const targetPage = pageIndexOf(pages, first.field);
    if (targetPage >= 0 && targetPage !== clampedPageIndex) setPageIndex(targetPage);
  }

  function testSubmit() {
    // Uploads are disabled in the preview, so preview-disabled file fields do not gate the local
    // test submit (and no placeholder claim is invented for them).
    const validationDefinition: FormDefinition = {
      ...definition,
      fields: definition.fields.filter((field) => field.type !== "file"),
    };
    const data = fieldAnswers(
      answers,
      validationDefinition.fields.map((field) => field.key),
    );
    const check = evaluateForm({ definition: validationDefinition, data, mode: "validate" });
    if (check.errors.length > 0) {
      fail(check.errors);
      return;
    }
    const visibleDefinition: FormDefinition = {
      ...validationDefinition,
      fields: validationDefinition.fields.filter((field) => check.visible.includes(field.key)),
    };
    const shape = validateFormSubmission(visibleDefinition, data);
    if (!shape.valid) {
      fail(shape.errors);
      return;
    }
    setErrors({});
    setFormError(null);
    setResult({ ending: check.ending, computed: check.computed, answers: data });
  }

  const back = (
    <Button type="button" variant="outline" onClick={onBackToFields}>
      {labels.backToFieldsAction}
    </Button>
  );
  const header = (
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="space-y-1">
        <h2 className="text-base font-semibold">{labels.draftPreviewTitle}</h2>
        <p className="text-xs text-muted-foreground">
          {fillTemplate(labels.draftPreviewRevisionTemplate, {
            revision,
            status: statusLabel,
          })}
          {" · "}
          {definition.title}
        </p>
      </div>
      {back}
    </div>
  );
  const notice = (
    <div className="space-y-1 rounded-md border border-border bg-muted/40 p-3">
      <p className="text-sm font-medium" role="status">
        {labels.draftPreviewTestNotice}
      </p>
      <p className="text-xs text-muted-foreground">{labels.draftPreviewHint}</p>
    </div>
  );

  if (definition.fields.length === 0) {
    return (
      <section className="space-y-4">
        {header}
        {notice}
        <p className="text-sm text-muted-foreground">{labels.previewEmptyFieldsMessage}</p>
      </section>
    );
  }

  if (result) {
    const ending = definition.endings?.find((candidate) => candidate.key === result.ending);
    const title = ending ? resolveFieldLabel(ending.title, undefined) : null;
    const body = ending?.body
      ? pipeAnswers(resolveFieldLabel(ending.body, undefined), result.answers)
      : (definition.settings?.successMessage ?? labels.previewSuccessMessage);
    const totals = (definition.computed ?? [])
      .filter(
        (entry) => entry.showToRespondent === true && Object.hasOwn(result.computed, entry.key),
      )
      .map((entry) => ({
        key: entry.key,
        label: labelOf(entry),
        value: formatComputedValue(
          result.computed[entry.key] ?? 0,
          entry.format,
          result.answers,
          undefined,
        ),
      }));
    return (
      <section className="space-y-4">
        {header}
        {notice}
        <div className="space-y-2 rounded-md border border-border p-6" role="status">
          {title ? <h3 className="text-base font-semibold">{title}</h3> : null}
          <p className="text-sm">{body}</p>
          {totals.length > 0 ? (
            <dl className="space-y-1 pt-2 text-sm">
              {totals.map((row) => (
                <div key={row.key} className="flex justify-between gap-4">
                  <dt className="text-muted-foreground">{row.label}</dt>
                  <dd className="font-medium">{row.value}</dd>
                </div>
              ))}
            </dl>
          ) : null}
        </div>
      </section>
    );
  }

  const currentPage = pages[clampedPageIndex] ?? null;
  const currentKeys = new Set(currentPage?.fieldKeys ?? evaluation.visible);
  const shownFields = definition.fields.filter((field) => currentKeys.has(field.key));
  const isLastPage = pages.length <= 1 || clampedPageIndex >= pages.length - 1;
  const liveTotals = (definition.computed ?? [])
    .filter((entry) => entry.showToRespondent === true)
    .filter((entry) => Object.hasOwn(evaluation.computed, entry.key))
    .map((entry) => ({
      key: entry.key,
      label: labelOf(entry),
      value: formatComputedValue(
        evaluation.computed[entry.key] ?? 0,
        entry.format,
        answers,
        undefined,
      ),
    }));

  return (
    <section className="space-y-4">
      {header}
      {notice}
      <form
        className="space-y-4"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          testSubmit();
        }}
      >
        {definition.title ? <h3 className="text-lg font-semibold">{definition.title}</h3> : null}
        {definition.description ? (
          <p className="text-sm text-muted-foreground">{definition.description}</p>
        ) : null}
        {pages.length > 1 ? (
          <p className="text-xs text-muted-foreground">
            {currentPage?.title ?? ""} ·{" "}
            {fillTemplate(labels.previewStepProgressTemplate, {
              step: clampedPageIndex + 1,
              steps: pages.length,
            })}
          </p>
        ) : null}
        {shownFields.map((field) => (
          <FormFieldView
            key={field.key}
            field={field}
            value={answers[field.key]}
            onChange={(next) => updateAnswer(field, next)}
            error={errors[field.key]}
            required={requiredKeys.has(field.key)}
            formId={formId}
            formVersion={revision}
            clientKey=""
            labels={labels}
            fileUnavailableMessage={labels.previewFileUnavailableLabel}
          />
        ))}
        {liveTotals.length > 0 ? (
          <dl className="space-y-1 rounded-md border border-border bg-muted/30 p-3 text-sm">
            {liveTotals.map((row) => (
              <div key={row.key} className="flex justify-between gap-4">
                <dt className="text-muted-foreground">{row.label}</dt>
                <dd className="font-medium" data-computed={row.key}>
                  {row.value}
                </dd>
              </div>
            ))}
          </dl>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          {clampedPageIndex > 0 ? (
            <Button
              type="button"
              variant="outline"
              onClick={() => setPageIndex(Math.max(clampedPageIndex - 1, 0))}
            >
              {labels.previewPreviousStepLabel}
            </Button>
          ) : null}
          {isLastPage ? (
            <Button type="submit">{labels.previewTestSubmitLabel}</Button>
          ) : (
            <Button type="button" onClick={() => setPageIndex(clampedPageIndex + 1)}>
              {labels.previewNextStepLabel}
            </Button>
          )}
        </div>
        {formError ? (
          <p className="text-sm text-destructive" role="alert">
            {formError}
          </p>
        ) : null}
      </form>
    </section>
  );
}
