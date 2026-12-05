import type { WorkflowCapabilitiesDto } from "@noname/contracts/workflows";
import { useState } from "react";
import { isJsonObject, numberBounds } from "./json-schema";
import {
  type AudienceOption,
  addStep,
  canSave,
  type DraftDocument,
  type DraftVerdict,
  documentIssues,
  factNameFromAudienceKey,
  issuesForStep,
  moveStep,
  removeStep,
  resolveStepsForAudience,
  setDraftDescription,
  setDraftEvent,
  setDraftName,
  setStepKind,
  setStepParams,
  setStepRetry,
  setStepTarget,
  stepAllowsNext,
  stepParameters,
  stepParamsObject,
  targetOptionsFor,
  verdictIsCurrent,
} from "./model";
import { ParamEditor } from "./ParamEditor";
import { TemplatePreview } from "./TemplatePreview";

/**
 * The step-list builder (P4): add / remove / reorder, edit from the manifest, validate with the server.
 *
 * There is no client grammar here. The kind picker is `capabilities.steps`; each step's controls come from that step's
 * own JSON Schema; legality — unknown parameters, dangling targets, a default switch case not last, a nested wait on
 * the inline driver — is answered by `POST /api/workflows/validate` and displayed against the step path it names. The
 * Save buttons are enabled only by a verdict for the draft as it is now, so a click can never send a document the
 * server was not asked about.
 */

export interface WorkflowBuilderProps {
  capabilities: WorkflowCapabilitiesDto | null;
  draft: DraftDocument;
  selectedStep: number | null;
  verdict: DraftVerdict | null;
  revision: number;
  validating: boolean;
  audiences: AudienceOption[];
  saving: boolean;
  onDraftChange: (draft: DraftDocument) => void;
  onSelectStep: (index: number | null) => void;
  onValidateNow: () => void;
  onSave: (publish: boolean) => void;
}

export function WorkflowBuilder({
  capabilities,
  draft,
  selectedStep,
  verdict,
  revision,
  validating,
  audiences,
  saving,
  onDraftChange,
  onSelectStep,
  onValidateNow,
  onSave,
}: Readonly<WorkflowBuilderProps>) {
  const stepKinds = capabilities?.steps ?? [];
  const [addKind, setAddKind] = useState(stepKinds[0]?.type ?? "send");
  const maxSteps =
    typeof capabilities?.limits.maxSteps === "number" ? capabilities.limits.maxSteps : null;
  const atCap = maxSteps !== null && draft.steps.length >= maxSteps;
  const issues = verdict?.issues ?? [];
  const stepIds = draft.steps.map((step) => step.id);
  const targetIds = targetOptionsFor(stepIds);
  const audienceFacts = audiences.flatMap((audience) =>
    resolveStepsForAudience(draft, audience.key).map((resolve) => ({
      audienceKey: audience.key,
      fact: resolve.fact,
    })),
  );
  const ready = canSave(verdict, revision);
  const step = selectedStep === null ? undefined : draft.steps[selectedStep];
  const allowsNext = step ? stepAllowsNext(capabilities, step.kind) : true;
  // Retry bounds are the manifest's, not a client constant: the modifier publishes its own schema.
  const retryModifier = capabilities?.modifiers.find((modifier) => modifier.name === "retry");
  const retryProperties =
    retryModifier && isJsonObject(retryModifier.parameters.properties)
      ? retryModifier.parameters.properties
      : {};
  const retryBounds = numberBounds(
    isJsonObject(retryProperties.attempts) ? retryProperties.attempts : undefined,
  );
  // The modifier schema is the primary source; the manifest limit is the fallback when a server omits the bound.
  const retryMax =
    retryBounds.max ??
    (typeof capabilities?.limits.maxStepAttempts === "number"
      ? capabilities.limits.maxStepAttempts
      : undefined);

  return (
    <section className="space-y-4">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold">Step-list builder</h2>
          <p className="text-sm text-muted-foreground">
            Add, remove and reorder steps. Every control comes from the server's capability
            manifest; the server's publish gate is the only validator.
          </p>
        </div>
        <span className="text-xs">
          {validating || (verdict !== null && !verdictIsCurrent(verdict, revision)) ? (
            <span className="text-muted-foreground">Validating…</span>
          ) : verdict === null ? (
            <span className="text-muted-foreground">Not validated yet</span>
          ) : verdict.valid ? (
            <span className="text-emerald-600">Publishable</span>
          ) : (
            <span className="text-destructive">{verdict.issues.length} issue(s)</span>
          )}
          <button type="button" className="ml-2 underline" onClick={onValidateNow}>
            Validate now
          </button>
        </span>
      </header>

      <div className="grid gap-2 sm:grid-cols-3">
        <label className="text-sm">
          <span className="block text-muted-foreground">Name</span>
          <input
            className="w-full rounded border border-border px-2 py-1 font-mono text-sm"
            value={draft.name}
            onChange={(event) => onDraftChange(setDraftName(draft, event.target.value))}
          />
        </label>
        <label className="text-sm">
          <span className="block text-muted-foreground">Trigger event</span>
          <input
            className="w-full rounded border border-border px-2 py-1 font-mono text-sm"
            value={draft.trigger.event}
            placeholder="workflow.welcome.requested"
            onChange={(event) => onDraftChange(setDraftEvent(draft, event.target.value))}
          />
        </label>
        <label className="text-sm">
          <span className="block text-muted-foreground">Description (optional)</span>
          <input
            className="w-full rounded border border-border px-2 py-1 text-sm"
            value={draft.description ?? ""}
            onChange={(event) => onDraftChange(setDraftDescription(draft, event.target.value))}
          />
        </label>
      </div>
      <p className="text-xs text-muted-foreground">
        The name identifies the workflow family: saving a changed name starts a new family rather
        than a new version of this one.
      </p>

      {documentIssues(issues).length > 0 ? (
        <ul className="space-y-1 rounded border border-destructive/40 p-2 text-xs text-destructive">
          {documentIssues(issues).map((issue) => (
            <li key={`${issue.code}:${issue.path}:${issue.message}`}>
              {issue.path ? `${issue.path}: ` : ""}
              {issue.message}
            </li>
          ))}
        </ul>
      ) : null}

      <div className="grid gap-3 lg:grid-cols-2">
        <section>
          <h3 className="text-sm font-semibold">Steps</h3>
          {draft.steps.length === 0 ? (
            <p className="mt-1 text-sm text-muted-foreground">
              No steps yet. Add a send, a wait or a switch to start.
            </p>
          ) : null}
          <ol className="mt-2 space-y-1">
            {draft.steps.map((current, index) => {
              const currentIssues = issuesForStep(issues, index);
              return (
                <li
                  key={current.id}
                  className={`rounded border p-2 ${
                    selectedStep === index ? "border-foreground" : "border-border"
                  }`}
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="w-6 text-xs text-muted-foreground">{index + 1}</span>
                    <button
                      type="button"
                      className="font-mono text-sm underline"
                      onClick={() => onSelectStep(index)}
                    >
                      {current.id}
                    </button>
                    <span className="text-xs text-muted-foreground">{current.kind}</span>
                    {currentIssues.length > 0 ? (
                      <span className="text-xs text-destructive">
                        {currentIssues.length} issue(s)
                      </span>
                    ) : null}
                    <span className="ml-auto space-x-2 text-xs">
                      <button
                        type="button"
                        className="underline"
                        disabled={index === 0}
                        onClick={() => {
                          onDraftChange(moveStep(draft, index, -1));
                          onSelectStep(index - 1);
                        }}
                      >
                        Up
                      </button>
                      <button
                        type="button"
                        className="underline"
                        disabled={index === draft.steps.length - 1}
                        onClick={() => {
                          onDraftChange(moveStep(draft, index, 1));
                          onSelectStep(index + 1);
                        }}
                      >
                        Down
                      </button>
                      <button
                        type="button"
                        className="underline"
                        onClick={() => {
                          onDraftChange(removeStep(draft, index));
                          onSelectStep(null);
                        }}
                      >
                        Remove
                      </button>
                    </span>
                  </div>
                  {currentIssues.map((issue) => (
                    <p key={`${issue.code}:${issue.message}`} className="text-xs text-destructive">
                      {issue.path}: {issue.message}
                    </p>
                  ))}
                </li>
              );
            })}
          </ol>

          <div className="mt-2 flex flex-wrap items-end gap-2">
            <label className="text-sm">
              <span className="block text-muted-foreground">Step kind</span>
              <select
                className="rounded border border-border px-2 py-1"
                value={addKind}
                onChange={(event) => setAddKind(event.target.value)}
              >
                {stepKinds.map((kind) => (
                  <option key={kind.type} value={kind.type}>
                    {kind.type}
                    {kind.blocking ? " (parks)" : ""}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className="rounded border border-border px-3 py-1 text-sm"
              disabled={atCap}
              onClick={() => {
                const result = addStep(
                  draft,
                  addKind,
                  stepParameters(capabilities, addKind),
                  selectedStep ?? undefined,
                );
                onDraftChange(result.draft);
                onSelectStep(result.index);
              }}
            >
              Add step
            </button>
            {stepKinds.find((kind) => kind.type === addKind)?.summary ? (
              <p className="max-w-md text-xs text-muted-foreground">
                {stepKinds.find((kind) => kind.type === addKind)?.summary}
              </p>
            ) : null}
          </div>
          {atCap ? (
            <p className="text-xs text-destructive">
              The manifest's step limit ({maxSteps}) is reached.
            </p>
          ) : null}
        </section>

        <section>
          <h3 className="text-sm font-semibold">Selected step</h3>
          {!step ? (
            <p className="mt-1 text-sm text-muted-foreground">
              Select a step to edit its parameters. The panel shows only the fields the server's
              schema declares.
            </p>
          ) : (
            <div className="mt-2 space-y-3">
              <div className="flex flex-wrap items-end gap-2">
                <div className="text-sm">
                  <span className="block text-muted-foreground">id</span>
                  <code className="rounded border border-border px-2 py-1 text-xs">{step.id}</code>
                </div>
                <label className="text-sm">
                  <span className="block text-muted-foreground">kind</span>
                  <select
                    className="rounded border border-border px-2 py-1 text-sm"
                    value={step.kind}
                    onChange={(event) => {
                      const kind = event.target.value;
                      onDraftChange(
                        setStepKind(
                          draft,
                          selectedStep ?? 0,
                          kind,
                          stepParameters(capabilities, kind),
                          stepAllowsNext(capabilities, kind),
                        ),
                      );
                    }}
                  >
                    {stepKinds.map((kind) => (
                      <option key={kind.type} value={kind.type}>
                        {kind.type}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <ParamEditor
                key={selectedStep}
                schema={stepParameters(capabilities, step.kind) ?? {}}
                value={step.params}
                onChange={(next) => onDraftChange(setStepParams(draft, selectedStep ?? 0, next))}
                context={{ stepIds, audiences, audienceFacts }}
                issuePath={`steps[${selectedStep}].params`}
                issues={issues}
                notes={{
                  userId:
                    "Stored but not used for routing in this revision — the runner addresses the subject from the run's input/facts (D-010).",
                }}
              />

              <div className="grid gap-2 sm:grid-cols-3">
                <label className={allowsNext ? "text-xs" : "hidden"}>
                  <span className="block text-muted-foreground">next (optional)</span>
                  <select
                    className="w-full rounded border border-border px-2 py-1"
                    value={step.next ?? ""}
                    onChange={(event) =>
                      onDraftChange(
                        setStepTarget(draft, selectedStep ?? 0, "next", event.target.value || null),
                      )
                    }
                  >
                    <option value="">(following step)</option>
                    {targetIds.map((target) => (
                      <option key={target} value={target}>
                        {target}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="text-xs">
                  <span className="block text-muted-foreground">catch (optional)</span>
                  <select
                    className="w-full rounded border border-border px-2 py-1"
                    value={step.catch ?? ""}
                    onChange={(event) =>
                      onDraftChange(
                        setStepTarget(
                          draft,
                          selectedStep ?? 0,
                          "catch",
                          event.target.value || null,
                        ),
                      )
                    }
                  >
                    <option value="">(fail the run)</option>
                    {targetIds.map((target) => (
                      <option key={target} value={target}>
                        {target}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="text-xs">
                  <span className="block text-muted-foreground">retry attempts (optional)</span>
                  <input
                    type="number"
                    min={retryBounds.min ?? undefined}
                    max={retryMax}
                    className="w-24 rounded border border-border px-2 py-1"
                    value={step.retry?.attempts ?? ""}
                    onChange={(event) =>
                      onDraftChange(
                        setStepRetry(
                          draft,
                          selectedStep ?? 0,
                          event.target.value === "" ? null : Number(event.target.value),
                        ),
                      )
                    }
                  />
                </label>
              </div>

              {step.kind === "resolve" ? (
                <div className="rounded border border-border p-2">
                  <label className="text-xs font-medium">
                    Audience
                    <select
                      className="ml-2 rounded border border-border px-2 py-1 text-xs"
                      value={
                        typeof stepParamsObject(step).key === "string"
                          ? String(stepParamsObject(step).key)
                          : ""
                      }
                      onChange={(event) => {
                        const params = stepParamsObject(step);
                        const fact =
                          typeof params.fact === "string" && params.fact
                            ? params.fact
                            : factNameFromAudienceKey(event.target.value);
                        onDraftChange(
                          setStepParams(draft, selectedStep ?? 0, {
                            ...params,
                            key: event.target.value,
                            fact,
                          }),
                        );
                      }}
                    >
                      <option value="">Choose an audience…</option>
                      {audiences.map((audience) => (
                        <option key={audience.key} value={audience.key}>
                          {audience.key}
                          {audience.status === "active" ? "" : ` (${audience.status})`}
                        </option>
                      ))}
                    </select>
                  </label>
                  <p className="mt-1 text-xs text-muted-foreground">
                    The audience list is the real one; a workflow run records membership of the key
                    it names.
                  </p>
                </div>
              ) : null}

              {step.kind === "switch" ? (
                <p className="text-xs text-muted-foreground">
                  A switch case can test an audience through the fact a resolve step recorded; the
                  case editor's "Audience…" picker adds that condition.
                </p>
              ) : null}
            </div>
          )}
        </section>
      </div>

      <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
        <button
          type="button"
          className="rounded border border-border px-3 py-1 text-sm"
          disabled={!ready || saving}
          onClick={() => onSave(false)}
        >
          {saving ? "Saving…" : "Save as new version"}
        </button>
        <button
          type="button"
          className="rounded border border-border px-3 py-1 text-sm"
          disabled={!ready || saving}
          onClick={() => onSave(true)}
        >
          {saving ? "Publishing…" : "Save & publish"}
        </button>
        {!ready && verdict ? (
          <span className="text-xs text-muted-foreground">
            Fix the issues above to enable saving; the server's verdict is what gates this button.
          </span>
        ) : null}
      </div>

      <TemplatePreview steps={draft.steps} />

      {capabilities && capabilities.notYet.length > 0 ? (
        <details className="text-xs">
          <summary className="cursor-pointer text-muted-foreground">
            Not available yet ({capabilities.notYet.length})
          </summary>
          <ul className="mt-1 space-y-1">
            {capabilities.notYet.map((entry) => (
              <li key={entry.feature}>
                <code>{entry.feature}</code> — {entry.reason} <em>{entry.unlock}</em>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  );
}
