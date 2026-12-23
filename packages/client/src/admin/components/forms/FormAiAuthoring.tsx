import {
  type FormAdminFieldDto,
  type FormDefinitionDto,
  formFieldTypeSchema,
} from "@noname/contracts";
import type {
  FormGenerationContextDto,
  FormPatchDto,
  FormStarterTemplateDto,
  GeneratedFormDefinitionDto,
  GeneratedFormDto,
} from "@noname/contracts/ai";
import { useMemo, useState } from "react";
import { Button } from "../../../components/ui/button";
import { Input } from "../../../components/ui/input";
import { Label } from "../../../components/ui/label";
import type { FormAiError } from "../../../core/actions/forms-admin";
import {
  describeProposal,
  FORM_STARTER_TEMPLATES,
  isApplicableProposal,
  isProviderUnavailable,
  type ProposalChangedPart,
  type ProposalDetail,
  type ProposalFieldDetail,
} from "../../../core/actions/forms-ai-model";

/**
 * The AI authoring surface (RFC-FORM-004 A3), rendered *inside* the Forms admin.
 *
 * It is a view, not a new block: the prompt box is a creation mode (RFC §9 Q2) and a regeneration edits
 * the draft the panel already holds. The component is a pure view over `$state` and props — the calls
 * live in `forms-admin.ts` (`generateFormDraftAdmin`, `applyGeneratedFormAdmin`,
 * `applyGeneratedPatchAdmin`), so there is no `fetch` here and no second state model.
 *
 * What the copy is allowed to say is a product rule, not styling:
 *
 * - a `mode: "mock"` result is a **sample** (L14 D17); it is never labelled a generated draft, it is
 *   never said to be saved, and it has no Apply button — applying a fabricated form is exactly what the
 *   field exists to prevent;
 * - a `503`/`AI_PROVIDER_UNAVAILABLE` is not a dead end: the starter templates are offered in the same
 *   breath (RFC §6 falsifier 1) — **in create mode only**, because a template creates a new form and this
 *   view may be editing an existing draft (offering one there would silently switch the operator to a
 *   different form). In regenerate mode the note points at the forms list instead;
 * - every failure prints its **code** (`FORM_PROMPT_REJECTED`, `FORM_GENERATION_INVALID`,
 *   `FORM_PATCH_STALE`, …), because "something went wrong" hides whether the description, the model or
 *   the draft is the problem.
 *
 * Its copy arrives as the form panel's flat layout props, handed to this view as one typed label object;
 * nothing user-visible is inlined in an element.
 */
export type FormAiLabels = {
  aiCreateTitle: string;
  aiRegenerateTitle: string;
  aiCreateIntro: string;
  /** `{title}` is the draft's title. */
  aiRegenerateIntro: string;
  aiPromptLabel: string;
  aiPromptPlaceholder: string;
  aiPromptHint: string;
  aiContextSummary: string;
  aiVerticalLabel: string;
  aiVerticalPlaceholder: string;
  aiLocalesLabel: string;
  /** `{locales}` is the tenant's locale list. */
  aiLocalesPresent: string;
  aiLocalesMissing: string;
  aiFieldTypesLabel: string;
  aiFieldTypesHint: string;
  aiCreateAction: string;
  aiRegenerateAction: string;
  aiBackToForms: string;
  aiBackToDraft: string;
  aiLoading: string;
  aiSampleTitle: string;
  aiSampleBody: string;
  aiUnavailableHint: string;
  aiModelLabel: string;
  /** Shown under a live proposal: nothing has been written yet. */
  aiDraftProposalNote: string;
  /** Shown under a sample: it is not stored anywhere. */
  aiSampleNotSavedNote: string;
  aiApplyDefinition: string;
  aiApplyPatch: string;
  /** Shown when a patch proposal arrives with no draft open: there is nothing to apply it to. */
  aiPatchNeedsBase: string;
  aiStaleNote: string;
  aiTemplatesTitle: string;
  aiTemplatesIntro: string;
  aiTemplatesInRegenerate: string;
  aiUseTemplate: string;
  /** `{title}`, `{fieldCount}`, `{fieldWord}` */
  aiDefinitionDiffTitleTemplate: string;
  /** `{title}`, `{editCount}`, `{editWord}`, `{fieldCount}`, `{fieldWord}` */
  aiPatchDiffTitleTemplate: string;
  aiFieldWordOneLabel: string;
  aiFieldWordManyLabel: string;
  aiEditWordOneLabel: string;
  aiEditWordManyLabel: string;
  /** `{modelLabel}`, `{model}`, `{tokens}`, `{tokensWord}`, `{attempts}`, `{attemptWord}`, `{note}` */
  aiModelLineTemplate: string;
  aiTokensWordLabel: string;
  aiAttemptOneLabel: string;
  aiAttemptManyLabel: string;
  /** `{fieldCount}`, `{consentCount}` */
  aiTemplateStatsTemplate: string;
  /** `{count}`, `{word}` */
  aiSummaryFieldsTemplate: string;
  /** `{count}` */
  aiSummaryRequiredTemplate: string;
  /** `{count}` */
  aiSummaryConsentTemplate: string;
  aiSummaryNoConsentLabel: string;
  /** `{count}` */
  aiSummaryStepsTemplate: string;
  aiSummarySinglePageLabel: string;
  aiSummaryIdentifyingLabel: string;
  aiSummaryNoIdentifyingLabel: string;
  aiSummarySeparator: string;
  /** `{label}`, `{type}` */
  aiDiffFieldTemplate: string;
  aiDiffFlagRequiredLabel: string;
  aiDiffFlagConsentLabel: string;
  aiDiffSeparator: string;
  aiDiffListSeparator: string;
  aiDiffArrowSeparator: string;
  /** `{label}` */
  aiDiffTargetLabelTemplate: string;
  /** `{field}`, `{position}` */
  aiDiffAddedTemplate: string;
  /** `{field}` */
  aiDiffRemovedTemplate: string;
  /** `{key}` */
  aiDiffRemovedKeyTemplate: string;
  /** `{field}`, `{from}`, `{to}` */
  aiDiffRenamedTemplate: string;
  /** `{from}`, `{to}` */
  aiDiffRenamedKeyTemplate: string;
  /** `{target}`, `{from}`, `{to}` */
  aiDiffRetypedTemplate: string;
  /** `{target}`, `{from}`, `{to}` */
  aiDiffOptionsTemplate: string;
  /** `{field}` */
  aiDiffUpdatedTemplate: string;
  /** `{keys}` */
  aiDiffReorderTemplate: string;
  aiDiffMetaPrefix: string;
  /** `{from}`, `{to}` */
  aiDiffMetaTitleTemplate: string;
  /** `{text}` */
  aiDiffMetaDescriptionTemplate: string;
  aiDiffMetaDescriptionRemovedLabel: string;
  /** `{parts}` */
  aiDiffLogicTemplate: string;
  /** `{count}` */
  aiDiffLogicStepsTemplate: string;
  /** `{count}` */
  aiDiffLogicEndingsTemplate: string;
  /** `{count}` */
  aiDiffLogicComputedTemplate: string;
  /** `{count}` */
  aiDiffLogicTestsTemplate: string;
  aiDiffChangedLabel: string;
  aiDiffChangedHelper: string;
  aiDiffChangedPlaceholder: string;
  aiDiffChangedRequired: string;
  aiDiffChangedOptional: string;
  aiDiffChangedConstraints: string;
  aiDiffChangedConsent: string;
};

/** Fill `{name}` placeholders; an unknown placeholder is left alone rather than replaced with "undefined". */
function fill(template: string, values: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (match, name: string) => values[name] ?? match);
}

function fieldDetailText(field: ProposalFieldDetail, labels: FormAiLabels): string {
  const base = fill(labels.aiDiffFieldTemplate, { label: field.label, type: field.type });
  const flags = [
    field.required ? labels.aiDiffFlagRequiredLabel : null,
    field.consent ? labels.aiDiffFlagConsentLabel : null,
  ].filter((flag): flag is string => flag !== null);
  return flags.length > 0
    ? `${base}${labels.aiDiffSeparator}${flags.join(labels.aiDiffSeparator)}`
    : base;
}

function changedPartText(part: ProposalChangedPart, labels: FormAiLabels): string {
  switch (part) {
    case "label":
      return labels.aiDiffChangedLabel;
    case "helper":
      return labels.aiDiffChangedHelper;
    case "placeholder":
      return labels.aiDiffChangedPlaceholder;
    case "required":
      return labels.aiDiffChangedRequired;
    case "optional":
      return labels.aiDiffChangedOptional;
    case "constraints":
      return labels.aiDiffChangedConstraints;
    case "consent":
      return labels.aiDiffChangedConsent;
  }
}

function summaryText(summary: GeneratedFormDto["summary"], labels: FormAiLabels): string {
  const fields = fill(labels.aiSummaryFieldsTemplate, {
    count: String(summary.fields),
    word: summary.fields === 1 ? labels.aiFieldWordOneLabel : labels.aiFieldWordManyLabel,
  });
  const required =
    summary.required > 0
      ? ` ${fill(labels.aiSummaryRequiredTemplate, { count: String(summary.required) })}`
      : "";
  return [
    `${fields}${required}`,
    summary.consent > 0
      ? fill(labels.aiSummaryConsentTemplate, { count: String(summary.consent) })
      : labels.aiSummaryNoConsentLabel,
    summary.steps > 0
      ? fill(labels.aiSummaryStepsTemplate, { count: String(summary.steps) })
      : labels.aiSummarySinglePageLabel,
    summary.identifying ? labels.aiSummaryIdentifyingLabel : labels.aiSummaryNoIdentifyingLabel,
  ].join(labels.aiSummarySeparator);
}

function proposalDetailText(detail: ProposalDetail, labels: FormAiLabels): string {
  switch (detail.kind) {
    case "field":
      return fieldDetailText(detail.field, labels);
    case "fieldAdded":
      return fill(labels.aiDiffAddedTemplate, {
        field: fieldDetailText(detail.field, labels),
        position: String(detail.position),
      });
    case "fieldRemoved":
      return detail.field
        ? fill(labels.aiDiffRemovedTemplate, { field: fieldDetailText(detail.field, labels) })
        : fill(labels.aiDiffRemovedKeyTemplate, { key: detail.key });
    case "fieldRenamed":
      return detail.field
        ? fill(labels.aiDiffRenamedTemplate, {
            field: fieldDetailText(detail.field, labels),
            from: detail.from,
            to: detail.to,
          })
        : fill(labels.aiDiffRenamedKeyTemplate, { from: detail.from, to: detail.to });
    case "fieldRetyped": {
      const target = fill(labels.aiDiffTargetLabelTemplate, {
        label: detail.field?.label ?? detail.key,
      });
      return fill(labels.aiDiffRetypedTemplate, {
        target,
        from: detail.from,
        to: detail.to,
      });
    }
    case "fieldOptions": {
      const target = fill(labels.aiDiffTargetLabelTemplate, {
        label: detail.field?.label ?? detail.key,
      });
      return fill(labels.aiDiffOptionsTemplate, {
        target,
        from: detail.from.join(labels.aiDiffListSeparator),
        to: detail.to.join(labels.aiDiffListSeparator),
      });
    }
    case "fieldUpdated": {
      const base = fill(labels.aiDiffUpdatedTemplate, {
        field: fieldDetailText(detail.field, labels),
      });
      if (detail.changed.length === 0) return base;
      return `${base}${labels.aiDiffSeparator}${detail.changed
        .map((part) => changedPartText(part, labels))
        .join(labels.aiDiffListSeparator)}`;
    }
    case "fieldsReordered":
      return fill(labels.aiDiffReorderTemplate, {
        keys: detail.keys.join(labels.aiDiffArrowSeparator),
      });
    case "meta": {
      const changes = detail.changes.map((change) => {
        if (change.field === "title") {
          return fill(labels.aiDiffMetaTitleTemplate, { from: change.from, to: change.to });
        }
        return change.to === null
          ? labels.aiDiffMetaDescriptionRemovedLabel
          : fill(labels.aiDiffMetaDescriptionTemplate, { text: change.to });
      });
      return [labels.aiDiffMetaPrefix, ...changes].join(labels.aiDiffSeparator);
    }
    case "logic": {
      const parts: string[] = [];
      if (detail.counts.steps !== undefined) {
        parts.push(fill(labels.aiDiffLogicStepsTemplate, { count: String(detail.counts.steps) }));
      }
      if (detail.counts.endings !== undefined) {
        parts.push(
          fill(labels.aiDiffLogicEndingsTemplate, { count: String(detail.counts.endings) }),
        );
      }
      if (detail.counts.computed !== undefined) {
        parts.push(
          fill(labels.aiDiffLogicComputedTemplate, { count: String(detail.counts.computed) }),
        );
      }
      if (detail.counts.logicTests !== undefined) {
        parts.push(
          fill(labels.aiDiffLogicTestsTemplate, { count: String(detail.counts.logicTests) }),
        );
      }
      return fill(labels.aiDiffLogicTemplate, { parts: parts.join(labels.aiDiffListSeparator) });
    }
  }
}

export interface FormAiAuthoringProps {
  /** The draft a regeneration edits; null means "create a new form from a description". */
  base: FormDefinitionDto | null;
  proposal: GeneratedFormDto | null;
  error: FormAiError | null;
  loading: boolean;
  /** Tenant locales: part of the closed prompt context, never a free-form list. */
  locales: string[];
  /** The configured default locale; older callers may omit it and fall back to the first locale. */
  defaultLocale?: string;
  /** The draft no longer matches the patch's `baseHash`, so Apply is refused before it is clicked. */
  stale?: boolean;
  templates?: readonly FormStarterTemplateDto[];
  /** Flat props supplied by the form-builder layout document. */
  labels: FormAiLabels;
  onGenerate: (input: { prompt: string; context: FormGenerationContextDto }) => void;
  onApplyDefinition: (definition: GeneratedFormDefinitionDto) => void;
  onApplyPatch: (patch: FormPatchDto) => void;
  onCancel: () => void;
}

type FieldType = FormAdminFieldDto["type"];

export function FormAiAuthoring({
  base,
  proposal,
  error,
  loading,
  locales,
  defaultLocale,
  stale = false,
  templates = FORM_STARTER_TEMPLATES,
  labels,
  onGenerate,
  onApplyDefinition,
  onApplyPatch,
  onCancel,
}: Readonly<FormAiAuthoringProps>) {
  const [prompt, setPrompt] = useState("");
  const [vertical, setVertical] = useState("");
  const [fieldTypes, setFieldTypes] = useState<FieldType[]>([]);
  const locale = defaultLocale ?? locales[0] ?? "en";

  const diff = useMemo(
    () => (proposal ? describeProposal(proposal, base, locale) : null),
    [proposal, base, locale],
  );
  const unavailable = isProviderUnavailable(error);
  // Templates create a form, so they belong to the first-generation mode only (RFC §3 empty state and
  // the §6 falsifier-1 fallback). In regenerate mode offering one would switch the operator to a
  // different form while they are editing this one.
  const showTemplates = base === null;
  const templatesInsteadOfDeadEnd = base !== null && (proposal?.mode === "mock" || unavailable);
  /**
   * A patch needs the draft it applies to. Without one there is nothing to apply *to* — and a button that
   * calls a handler which then does nothing is the silent no-op this surface must not have.
   */
  const patchNeedsBase = proposal?.proposal.kind === "patch" && base === null;
  const applicable = isApplicableProposal(proposal) && !stale && !patchNeedsBase;

  function submit(event: { preventDefault: () => void }) {
    event.preventDefault();
    const text = prompt.trim();
    if (!text || loading) return;
    const context: FormGenerationContextDto = {
      ...(locales.length > 0 ? { locales, defaultLocale: locale } : {}),
      ...(vertical.trim() ? { vertical: vertical.trim() } : {}),
      ...(fieldTypes.length > 0 ? { fieldTypes } : {}),
    };
    onGenerate({ prompt: text, context });
  }

  return (
    <section className="space-y-4" data-ai-authoring data-mode={base ? "regenerate" : "create"}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold">
            {base ? labels.aiRegenerateTitle : labels.aiCreateTitle}
          </h2>
          <p className="text-sm text-muted-foreground">
            {base ? fill(labels.aiRegenerateIntro, { title: base.title }) : labels.aiCreateIntro}
          </p>
        </div>
        <Button variant="outline" onClick={onCancel}>
          {base ? labels.aiBackToDraft : labels.aiBackToForms}
        </Button>
      </div>

      <form className="space-y-3" onSubmit={submit}>
        <div className="space-y-1">
          <Label htmlFor="ai-prompt">{labels.aiPromptLabel}</Label>
          <textarea
            id="ai-prompt"
            rows={3}
            maxLength={4000}
            className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
            placeholder={labels.aiPromptPlaceholder}
            value={prompt}
            onChange={(event) => setPrompt(event.target.value)}
          />
          <p className="text-xs text-muted-foreground">{labels.aiPromptHint}</p>
        </div>

        <details className="rounded-md border border-border p-2">
          <summary className="cursor-pointer text-xs text-muted-foreground">
            {labels.aiContextSummary}
          </summary>
          <div className="mt-2 grid gap-3 md:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor="ai-vertical">{labels.aiVerticalLabel}</Label>
              <Input
                id="ai-vertical"
                value={vertical}
                placeholder={labels.aiVerticalPlaceholder}
                onChange={(event) => setVertical(event.target.value)}
              />
            </div>
            <div className="space-y-1">
              <span className="text-sm font-medium">{labels.aiLocalesLabel}</span>
              <p className="text-xs text-muted-foreground">
                {locales.length > 0
                  ? fill(labels.aiLocalesPresent, { locales: locales.join(", ") })
                  : labels.aiLocalesMissing}
              </p>
            </div>
            <div className="space-y-1 md:col-span-2">
              <span className="text-sm font-medium">{labels.aiFieldTypesLabel}</span>
              <p className="text-xs text-muted-foreground">{labels.aiFieldTypesHint}</p>
              <div className="flex flex-wrap gap-2 text-xs">
                {formFieldTypeSchema.options.map((type) => (
                  <label key={type} className="flex items-center gap-1">
                    <input
                      type="checkbox"
                      checked={fieldTypes.includes(type)}
                      onChange={(event) =>
                        setFieldTypes((current) =>
                          event.target.checked
                            ? [...current, type]
                            : current.filter((entry) => entry !== type),
                        )
                      }
                    />
                    {type}
                  </label>
                ))}
              </div>
            </div>
          </div>
        </details>

        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" disabled={loading || !prompt.trim()}>
            {base ? labels.aiRegenerateAction : labels.aiCreateAction}
          </Button>
          {loading ? (
            <span className="text-sm text-muted-foreground" role="status">
              {labels.aiLoading}
            </span>
          ) : null}
        </div>
      </form>

      {error ? (
        <div
          className="rounded-md border border-destructive/40 px-3 py-2 text-sm text-destructive"
          role="alert"
          data-ai-error
          data-code={error.code}
        >
          <p className="font-medium">
            <code>{error.code}</code>
            {error.status > 0 ? ` · ${error.status}` : null}
          </p>
          <p className="text-xs">{error.message}</p>
          {unavailable ? <p className="mt-1 text-xs">{labels.aiUnavailableHint}</p> : null}
        </div>
      ) : null}

      {proposal ? (
        <div
          className="space-y-3 rounded-md border border-border p-3"
          data-ai-proposal
          data-mode={proposal.mode}
        >
          {proposal.mode === "mock" ? (
            <p
              className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm"
              role="status"
              data-ai-sample
            >
              <strong>{labels.aiSampleTitle}</strong> {labels.aiSampleBody}
            </p>
          ) : null}

          <p className="text-xs text-muted-foreground" data-ai-summary>
            {summaryText(proposal.summary, labels)}
          </p>
          <p className="text-xs text-muted-foreground">
            {fill(labels.aiModelLineTemplate, {
              modelLabel: labels.aiModelLabel,
              model: proposal.model || "—",
              tokens: String(proposal.tokens),
              tokensWord: labels.aiTokensWordLabel,
              attempts: String(proposal.attempts),
              attemptWord:
                proposal.attempts === 1 ? labels.aiAttemptOneLabel : labels.aiAttemptManyLabel,
              note:
                proposal.mode === "mock" ? labels.aiSampleNotSavedNote : labels.aiDraftProposalNote,
            })}
          </p>

          {diff ? (
            <div>
              <h3 className="text-sm font-medium">
                {diff.kind === "definition"
                  ? fill(labels.aiDefinitionDiffTitleTemplate, {
                      title: diff.title,
                      fieldCount: String(diff.fieldCount),
                      fieldWord:
                        diff.fieldCount === 1
                          ? labels.aiFieldWordOneLabel
                          : labels.aiFieldWordManyLabel,
                    })
                  : fill(labels.aiPatchDiffTitleTemplate, {
                      title: diff.title,
                      editCount: String(diff.entries.length),
                      editWord:
                        diff.entries.length === 1
                          ? labels.aiEditWordOneLabel
                          : labels.aiEditWordManyLabel,
                      fieldCount: String(diff.fieldCount),
                      fieldWord:
                        diff.fieldCount === 1
                          ? labels.aiFieldWordOneLabel
                          : labels.aiFieldWordManyLabel,
                    })}
              </h3>
              <ul className="mt-1 space-y-1 text-sm" data-ai-diff>
                {diff.entries.map((entry) => (
                  <li
                    key={entry.id}
                    className="flex flex-wrap items-baseline gap-2 rounded border border-border px-2 py-1"
                    data-op={entry.op}
                  >
                    <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px]">
                      {entry.op}
                    </span>
                    {entry.key ? (
                      <span className="font-mono text-xs text-muted-foreground">{entry.key}</span>
                    ) : null}
                    <span className="text-xs">{proposalDetailText(entry.detail, labels)}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {stale ? (
            <p
              className="rounded-md border border-destructive/40 px-3 py-2 text-sm text-destructive"
              role="alert"
              data-ai-stale
            >
              {labels.aiStaleNote}
            </p>
          ) : null}

          {applicable ? (
            <Button
              // Two clicks must not become two writes: a double apply is two drafts (definition) or two
              // identical saves (patch). The handler owns the same flag; this is the visible half.
              disabled={loading}
              onClick={() => {
                if (proposal.proposal.kind === "definition") {
                  onApplyDefinition(proposal.proposal.definition);
                } else {
                  onApplyPatch(proposal.proposal.patch);
                }
              }}
            >
              {proposal.proposal.kind === "patch" ? labels.aiApplyPatch : labels.aiApplyDefinition}
            </Button>
          ) : null}

          {patchNeedsBase ? (
            <p className="text-xs text-muted-foreground" data-ai-patch-needs-base>
              {labels.aiPatchNeedsBase}
            </p>
          ) : null}
        </div>
      ) : null}

      {showTemplates ? (
        <section className="space-y-2" data-ai-templates>
          <h3 className="text-sm font-medium">{labels.aiTemplatesTitle}</h3>
          <p className="text-xs text-muted-foreground">{labels.aiTemplatesIntro}</p>
          <div className="grid gap-2 md:grid-cols-3">
            {templates.map((template) => (
              <article
                key={template.id}
                className="flex flex-col justify-between rounded-md border border-border p-3"
                data-template={template.id}
              >
                <div>
                  <h4 className="text-sm font-medium">{template.label}</h4>
                  <p className="mt-1 text-xs text-muted-foreground">{template.description}</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {fill(labels.aiTemplateStatsTemplate, {
                      fieldCount: String(template.definition.fields.length),
                      consentCount: String(
                        template.definition.fields.filter((field) => field.type === "consent")
                          .length,
                      ),
                    })}
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  className="mt-2 self-start"
                  onClick={() => onApplyDefinition(template.definition)}
                >
                  {labels.aiUseTemplate}
                </Button>
              </article>
            ))}
          </div>
        </section>
      ) : null}

      {templatesInsteadOfDeadEnd ? (
        <p className="text-xs text-muted-foreground" data-ai-templates-blocked>
          {labels.aiTemplatesInRegenerate}
        </p>
      ) : null}
    </section>
  );
}
