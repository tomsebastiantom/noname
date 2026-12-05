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
 * - a `mode: "mock"` result is a **sample** (L14 D17); it is never labelled a generated draft and it has
 *   no Apply button, because applying a fabricated form is exactly what the field exists to prevent;
 * - a `503`/`AI_PROVIDER_UNAVAILABLE` is not a dead end: the starter templates are offered in the same
 *   breath (RFC §6 falsifier 1);
 * - every failure prints its **code** (`FORM_PROMPT_REJECTED`, `FORM_GENERATION_INVALID`,
 *   `FORM_PATCH_STALE`, …), because "something went wrong" hides whether the description, the model or
 *   the draft is the problem.
 */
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
  onGenerate,
  onApplyDefinition,
  onApplyPatch,
  onCancel,
}: Readonly<FormAiAuthoringProps>) {
  const [prompt, setPrompt] = useState("");
  const [vertical, setVertical] = useState("");
  const [fieldTypes, setFieldTypes] = useState<FieldType[]>([]);
  const locale = locales[0] ?? "en";

  const diff = useMemo(
    () => (proposal ? describeProposal(proposal, base, locale) : null),
    [proposal, base, locale],
  );
  const unavailable = isProviderUnavailable(error);
  // The templates are the empty state (RFC §3: three examples beat a bare prompt box) and the designed
  // fallback when the model is gone or answering with a sample.
  const showTemplates = base === null || proposal?.mode === "mock" || unavailable;
  const applicable = isApplicableProposal(proposal) && !stale;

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
            {base ? "Regenerate this draft" : "Draft it from a description"}
          </h2>
          <p className="text-sm text-muted-foreground">
            {base
              ? `Describe the change. The proposal arrives as field-level edits against “${base.title}”, so applying it keeps every other edit you made.`
              : "Describe what you need to ask. You get a draft to review — nothing is published, and the normal editor takes over from there."}
          </p>
        </div>
        <Button variant="outline" onClick={onCancel}>
          {base ? "Back to the draft" : "Back to forms"}
        </Button>
      </div>

      <form className="space-y-3" onSubmit={submit}>
        <div className="space-y-1">
          <Label htmlFor="ai-prompt">What do you need to ask?</Label>
          <textarea
            id="ai-prompt"
            rows={3}
            maxLength={4000}
            className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
            placeholder="signup for our spring pottery class; ask experience level, which session, and consent to emails"
            value={prompt}
            onChange={(event) => setPrompt(event.target.value)}
          />
          <p className="text-xs text-muted-foreground">
            The description is data: it shapes the fields, it cannot change the rules of the form.
          </p>
        </div>

        <details className="rounded-md border border-border p-2">
          <summary className="cursor-pointer text-xs text-muted-foreground">
            Context (optional) — vertical, locales, allowed field types
          </summary>
          <div className="mt-2 grid gap-3 md:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor="ai-vertical">Vertical</Label>
              <Input
                id="ai-vertical"
                value={vertical}
                placeholder="pottery, clinic, events…"
                onChange={(event) => setVertical(event.target.value)}
              />
            </div>
            <div className="space-y-1">
              <span className="text-sm font-medium">Locales</span>
              <p className="text-xs text-muted-foreground">
                {locales.length > 0
                  ? `${locales.join(", ")} — labels are generated for the tenant's languages`
                  : "No tenant locales loaded; generation uses the default"}
              </p>
            </div>
            <div className="space-y-1 md:col-span-2">
              <span className="text-sm font-medium">Allowed field types</span>
              <p className="text-xs text-muted-foreground">
                None selected means the whole catalogue; selecting any restricts the proposal to
                those types.
              </p>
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
            {base ? "Propose changes" : "Draft it"}
          </Button>
          {loading ? (
            <span className="text-sm text-muted-foreground" role="status">
              Drafting…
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
          {unavailable ? (
            <p className="mt-1 text-xs">
              No model answered for this tenant. Start from a starter template below — it creates
              the same kind of draft, without the generation.
            </p>
          ) : null}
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
              <strong>Sample response.</strong> No model is configured for this tenant, so this is a
              seeded example — not a generated draft. It cannot be applied; use a starter template
              below, or configure a provider and describe the form again.
            </p>
          ) : null}

          <p className="text-xs text-muted-foreground" data-ai-summary>
            {summaryLine(proposal.summary)}
          </p>
          <p className="text-xs text-muted-foreground">
            Model {proposal.model || "—"} · {proposal.tokens} tokens · {proposal.attempts} attempt
            {proposal.attempts === 1 ? "" : "s"} · saved as a draft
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
              This draft changed after the proposal was generated, so applying it would overwrite
              those edits. Regenerate the proposal against the current draft.
            </p>
          ) : null}

          {applicable ? (
            <Button
              onClick={() => {
                if (proposal.proposal.kind === "definition") {
                  onApplyDefinition(proposal.proposal.definition);
                } else {
                  onApplyPatch(proposal.proposal.patch);
                }
              }}
            >
              {proposal.proposal.kind === "patch" ? "Apply to this draft" : "Apply as a new draft"}
            </Button>
          ) : null}
        </div>
      ) : null}

      {showTemplates ? (
        <section className="space-y-2" data-ai-templates>
          <h3 className="text-sm font-medium">Start from a starter template</h3>
          <p className="text-xs text-muted-foreground">
            Three shapes that already pass the publish gate after review: an identifying field and a
            consent block are included. Applying one creates a normal draft.
          </p>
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
                  Use this template
                </Button>
              </article>
            ))}
          </div>
        </section>
      ) : null}
    </section>
  );
}
