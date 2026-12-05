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
import type { FormEvent } from "react";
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
  summaryLine,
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
 * The copy is a `labels` bag like the rest of the panel (`FormsAdminProps.labels`): a partial override
 * wins, the defaults below are English, and nothing user-visible is inlined in an element.
 */
export interface FormAiLabels {
  createTitle: string;
  regenerateTitle: string;
  createIntro: string;
  /** `{title}` is the draft's title. */
  regenerateIntro: string;
  promptLabel: string;
  promptPlaceholder: string;
  promptHint: string;
  contextSummary: string;
  verticalLabel: string;
  localesLabel: string;
  /** `{locales}` is the tenant's locale list. */
  localesPresent: string;
  localesMissing: string;
  fieldTypesLabel: string;
  fieldTypesHint: string;
  createAction: string;
  regenerateAction: string;
  backToForms: string;
  backToDraft: string;
  loading: string;
  sampleTitle: string;
  sampleBody: string;
  unavailableHint: string;
  modelLabel: string;
  /** Shown under a live proposal: nothing has been written yet. */
  draftProposalNote: string;
  /** Shown under a sample: it is not stored anywhere. */
  sampleNotSavedNote: string;
  applyDefinition: string;
  applyPatch: string;
  /** Shown when a patch proposal arrives with no draft open: there is nothing to apply it to. */
  patchNeedsBase: string;
  staleNote: string;
  templatesTitle: string;
  templatesIntro: string;
  templatesInRegenerate: string;
  useTemplate: string;
}

export const DEFAULT_AI_LABELS: FormAiLabels = {
  createTitle: "Draft it from a description",
  regenerateTitle: "Regenerate this draft",
  createIntro:
    "Describe what you need to ask. You get a draft to review — nothing is published, and the normal editor takes over from there.",
  regenerateIntro:
    "Describe the change. The proposal arrives as field-level edits against “{title}”, so applying it keeps every other edit you made.",
  promptLabel: "What do you need to ask?",
  promptPlaceholder:
    "signup for our spring pottery class; ask experience level, which session, and consent to emails",
  promptHint:
    "The description is data: it shapes the fields, it cannot change the rules of the form.",
  contextSummary: "Context (optional) — vertical, locales, allowed field types",
  verticalLabel: "Vertical",
  localesLabel: "Locales",
  localesPresent: "{locales} — labels are generated for the tenant's languages",
  localesMissing: "No tenant locales loaded; generation uses the default",
  fieldTypesLabel: "Allowed field types",
  fieldTypesHint:
    "None selected means the whole catalogue; selecting any restricts the proposal to those types.",
  createAction: "Draft it",
  regenerateAction: "Propose changes",
  backToForms: "Back to forms",
  backToDraft: "Back to the draft",
  loading: "Drafting…",
  sampleTitle: "Sample response.",
  sampleBody:
    "No model is configured for this tenant, so this is a seeded example — not a generated draft. It cannot be applied; use a starter template from the forms list, or configure a provider and describe the form again.",
  unavailableHint:
    "No model answered for this tenant. Continue editing this draft, or start a new form from a starter template in the forms list.",
  modelLabel: "Model",
  draftProposalNote: "Draft proposal — nothing is written until you apply it.",
  sampleNotSavedNote: "A sample is not stored anywhere.",
  applyDefinition: "Apply as a new draft",
  applyPatch: "Apply to this draft",
  patchNeedsBase:
    "This proposal edits a draft, and no draft is open here — open the form and regenerate it from the editor.",
  staleNote:
    "This draft changed after the proposal was generated, so applying it would overwrite those edits. Regenerate the proposal against the current draft.",
  templatesTitle: "Start from a starter template",
  templatesIntro:
    "Shapes that already pass the publish gate after review — an identifying field and a consent block are included. Applying one creates a normal draft.",
  templatesInRegenerate:
    "Starter templates create a new form, so they are offered from the forms list rather than from this draft.",
  useTemplate: "Use this template",
};

/** Fill `{name}` placeholders; an unknown placeholder is left alone rather than replaced with "undefined". */
function fill(template: string, values: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (match, name: string) => values[name] ?? match);
}

export interface FormAiAuthoringProps {
  /** The draft a regeneration edits; null means "create a new form from a description". */
  base: FormDefinitionDto | null;
  proposal: GeneratedFormDto | null;
  error: FormAiError | null;
  loading: boolean;
  /** Tenant locales (the first is the default): part of the closed prompt context, never a free-form list. */
  locales: string[];
  /** The draft no longer matches the patch's `baseHash`, so Apply is refused before it is clicked. */
  stale?: boolean;
  templates?: readonly FormStarterTemplateDto[];
  /** Panel copy; a partial override wins over `DEFAULT_AI_LABELS` (the panel's `labels` convention). */
  labels?: Partial<FormAiLabels>;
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
  stale = false,
  templates = FORM_STARTER_TEMPLATES,
  labels: overrides,
  onGenerate,
  onApplyDefinition,
  onApplyPatch,
  onCancel,
}: Readonly<FormAiAuthoringProps>) {
  const [prompt, setPrompt] = useState("");
  const [vertical, setVertical] = useState("");
  const [fieldTypes, setFieldTypes] = useState<FieldType[]>([]);
  const locale = locales[0] ?? "en";
  const labels = { ...DEFAULT_AI_LABELS, ...overrides };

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

  function submit(event: FormEvent) {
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
            {base ? labels.regenerateTitle : labels.createTitle}
          </h2>
          <p className="text-sm text-muted-foreground">
            {base ? fill(labels.regenerateIntro, { title: base.title }) : labels.createIntro}
          </p>
        </div>
        <Button variant="outline" onClick={onCancel}>
          {base ? labels.backToDraft : labels.backToForms}
        </Button>
      </div>

      <form className="space-y-3" onSubmit={submit}>
        <div className="space-y-1">
          <Label htmlFor="ai-prompt">{labels.promptLabel}</Label>
          <textarea
            id="ai-prompt"
            rows={3}
            maxLength={4000}
            className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
            placeholder={labels.promptPlaceholder}
            value={prompt}
            onChange={(event) => setPrompt(event.target.value)}
          />
          <p className="text-xs text-muted-foreground">{labels.promptHint}</p>
        </div>

        <details className="rounded-md border border-border p-2">
          <summary className="cursor-pointer text-xs text-muted-foreground">
            {labels.contextSummary}
          </summary>
          <div className="mt-2 grid gap-3 md:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor="ai-vertical">{labels.verticalLabel}</Label>
              <Input
                id="ai-vertical"
                value={vertical}
                placeholder="pottery, clinic, events…"
                onChange={(event) => setVertical(event.target.value)}
              />
            </div>
            <div className="space-y-1">
              <span className="text-sm font-medium">{labels.localesLabel}</span>
              <p className="text-xs text-muted-foreground">
                {locales.length > 0
                  ? fill(labels.localesPresent, { locales: locales.join(", ") })
                  : labels.localesMissing}
              </p>
            </div>
            <div className="space-y-1 md:col-span-2">
              <span className="text-sm font-medium">{labels.fieldTypesLabel}</span>
              <p className="text-xs text-muted-foreground">{labels.fieldTypesHint}</p>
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
            {base ? labels.regenerateAction : labels.createAction}
          </Button>
          {loading ? (
            <span className="text-sm text-muted-foreground" role="status">
              {labels.loading}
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
          {unavailable ? <p className="mt-1 text-xs">{labels.unavailableHint}</p> : null}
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
              <strong>{labels.sampleTitle}</strong> {labels.sampleBody}
            </p>
          ) : null}

          <p className="text-xs text-muted-foreground" data-ai-summary>
            {summaryLine(proposal.summary)}
          </p>
          <p className="text-xs text-muted-foreground">
            {labels.modelLabel} {proposal.model || "—"} · {proposal.tokens} tokens ·{" "}
            {proposal.attempts} attempt
            {proposal.attempts === 1 ? "" : "s"} ·{" "}
            {proposal.mode === "mock" ? labels.sampleNotSavedNote : labels.draftProposalNote}
          </p>

          {diff ? (
            <div>
              <h3 className="text-sm font-medium">
                {diff.kind === "definition"
                  ? `New draft “${diff.title}” — ${diff.fieldCount} field${diff.fieldCount === 1 ? "" : "s"}`
                  : `Changes to “${diff.title}” — ${diff.entries.length} edit${diff.entries.length === 1 ? "" : "s"}, ${diff.fieldCount} field${diff.fieldCount === 1 ? "" : "s"} after applying`}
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
                    <span className="text-xs">{entry.detail}</span>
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
              {labels.staleNote}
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
              {proposal.proposal.kind === "patch" ? labels.applyPatch : labels.applyDefinition}
            </Button>
          ) : null}

          {patchNeedsBase ? (
            <p className="text-xs text-muted-foreground" data-ai-patch-needs-base>
              {labels.patchNeedsBase}
            </p>
          ) : null}
        </div>
      ) : null}

      {showTemplates ? (
        <section className="space-y-2" data-ai-templates>
          <h3 className="text-sm font-medium">{labels.templatesTitle}</h3>
          <p className="text-xs text-muted-foreground">{labels.templatesIntro}</p>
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
                    {template.definition.fields.length} fields ·{" "}
                    {template.definition.fields.filter((field) => field.type === "consent").length}{" "}
                    consent
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  className="mt-2 self-start"
                  onClick={() => onApplyDefinition(template.definition)}
                >
                  {labels.useTemplate}
                </Button>
              </article>
            ))}
          </div>
        </section>
      ) : null}

      {templatesInsteadOfDeadEnd ? (
        <p className="text-xs text-muted-foreground" data-ai-templates-blocked>
          {labels.templatesInRegenerate}
        </p>
      ) : null}
    </section>
  );
}
