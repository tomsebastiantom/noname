import type { WorkflowCapabilitiesDto } from "@noname/contracts/workflows";
import { useCallback, useState } from "react";
import {
  type AudienceOption,
  addStep,
  type DraftDocument,
  type DraftVerdict,
  documentIssues,
  issuesForStep,
  moveStep,
  removeStep,
  setStepTarget,
  stepAllowsNext,
  stepParameters,
  verdictIsCurrent,
} from "../../../core/workflows/model";
import { TemplatePreview } from "./TemplatePreview";
import { WorkflowCanvas } from "./WorkflowCanvas";
import { AddStepDialog, RawJsonDialog, StepEditBody } from "./WorkflowDialogs";
import {
  fillWorkflowLabel,
  type WorkflowBuilderLabels,
  type WorkflowsAdminLabels,
} from "./workflows-admin-labels";

/**
 * The workflow builder (identity Option A revamp E1, 2026-12-15; canvas is the default view since 2026-12-16).
 *
 * Split pane: on the left the canvas (default) or the step list, on the right the selected step's fields edited
 * **inline** — there is no edit dialog any more. The header title is view-neutral and its description follows the
 * selected view, because adding/reordering is a step-list action while the canvas is about the flow. Add step is a
 * small picker (it only chooses a kind) and is offered in both views; the raw JSON editor stays a dialog. The header
 * owns the workflow name, status, Save draft and Publish. Template preview and the "not available yet" manifest notes
 * live in the collapsed Details drawer, not the main column.
 *
 * A **generated** document (`readOnly`) renders the same view with no edit controls: its owner is the state machine,
 * so the editor page offers Copy as workflow instead.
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
  labels: WorkflowBuilderLabels;
  /** Full flat label bundle for the dialog/canvas/JSON layer. */
  allLabels: WorkflowsAdminLabels;
  onDraftChange: (draft: DraftDocument) => void;
  onSelectStep: (index: number | null) => void;
  onValidateNow: () => void;
  onSave: (publish: boolean) => void;
  onAiFix?: (() => void) | null;
  validationError?: string | null;
  readOnly?: boolean;
  readOnlyNotice?: string | null;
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
  labels,
  allLabels,
  onDraftChange,
  onSelectStep,
  onValidateNow,
  onSave,
  validationError = null,
  readOnly = false,
  readOnlyNotice = null,
}: Readonly<WorkflowBuilderProps>) {
  const [dialog, setDialog] = useState<"add" | "json" | null>(null);
  // Owner direction (2026-12-16): the canvas is the better overview of a workflow, so it opens first.
  const [viewMode, setViewMode] = useState<"list" | "canvas">("canvas");
  const maxSteps =
    typeof capabilities?.limits.maxSteps === "number" ? capabilities.limits.maxSteps : null;
  const atCap = maxSteps !== null && draft.steps.length >= maxSteps;
  const issues = verdict?.issues ?? [];
  const editIndex = selectedStep;
  void saving;
  void onSave;
  // Stable identity: WorkflowCanvas keys its node memo on this callback. A new function every render made the canvas
  // recreate its nodes after every unrelated editor render (validation verdict, capabilities), and React Flow then
  // dropped every edge until the canvas was remounted by switching views. Capabilities change is the only reason it
  // must ever change.
  const allowsNextOf = useCallback(
    (kind: string) => stepAllowsNext(capabilities, kind),
    [capabilities],
  );

  return (
    <section className="space-y-4">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold">{labels.builderTitle}</h2>
          <p className="text-sm text-muted-foreground">
            {viewMode === "canvas" ? labels.builderCanvasDescription : labels.builderDescription}
          </p>
        </div>
        <span className="text-xs">
          {validating || (verdict !== null && !verdictIsCurrent(verdict, revision)) ? (
            <span className="text-muted-foreground">{labels.validatingLabel}</span>
          ) : verdict === null ? (
            <span className="text-muted-foreground">{labels.notValidatedLabel}</span>
          ) : verdict.valid ? (
            <span className="text-emerald-600">{labels.publishableLabel}</span>
          ) : (
            <span className="text-destructive">
              {fillWorkflowLabel(labels.issueCountTemplate, { count: verdict.issues.length })}
            </span>
          )}
        </span>
      </header>

      {readOnlyNotice ? (
        <p className="rounded border border-border bg-muted/30 p-2 text-xs text-muted-foreground">
          {readOnlyNotice}
        </p>
      ) : null}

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

      <div className="flex flex-wrap items-center gap-2 text-xs">
        <button
          type="button"
          aria-pressed={viewMode === "canvas"}
          className={`rounded border px-2 py-1 ${
            viewMode === "canvas" ? "border-foreground font-medium" : "border-border"
          }`}
          onClick={() => setViewMode("canvas")}
        >
          {allLabels.canvasViewLabel}
        </button>
        <button
          type="button"
          aria-pressed={viewMode === "list"}
          className={`rounded border px-2 py-1 ${
            viewMode === "list" ? "border-foreground font-medium" : "border-border"
          }`}
          onClick={() => setViewMode("list")}
        >
          {allLabels.stepListViewLabel}
        </button>
        <span className="ml-auto flex flex-wrap items-center gap-2">
          {!readOnly ? (
            <button
              type="button"
              className="rounded border border-border px-2 py-1"
              disabled={atCap}
              onClick={() => setDialog("add")}
            >
              {labels.addStepLabel}
            </button>
          ) : null}
          {!readOnly ? (
            <button
              type="button"
              className="rounded border border-border px-2 py-1"
              onClick={() => setDialog("json")}
            >
              {allLabels.rawJsonLabel}
            </button>
          ) : null}
        </span>
      </div>
      {atCap && !readOnly ? (
        <p className="text-xs text-destructive">
          {fillWorkflowLabel(labels.stepLimitReachedTemplate, {
            maxSteps: maxSteps ?? 0,
          })}
        </p>
      ) : null}

      <div className="grid gap-3 lg:grid-cols-2">
        <section>
          {viewMode === "canvas" ? (
            draft.steps.length === 0 ? (
              <p className="text-sm text-muted-foreground">{labels.emptyStepsLabel}</p>
            ) : (
              <WorkflowCanvas
                draft={draft}
                readOnly={readOnly}
                canvasHint={allLabels.canvasHint}
                canvasEditHint={allLabels.canvasEditHint}
                terminalLabel={allLabels.canvasTerminalLabel}
                onSelectStep={(index) => onSelectStep(index)}
                onConnectTarget={
                  readOnly
                    ? null
                    : (stepId, target) => {
                        const index = draft.steps.findIndex((step) => step.id === stepId);
                        if (index < 0) return;
                        onDraftChange(setStepTarget(draft, index, "next", target));
                      }
                }
                timeoutLabel={allLabels.canvasTimeoutLabel}
                caseLabelTemplate={allLabels.canvasCaseLabelTemplate}
                defaultCaseLabel={allLabels.canvasDefaultCaseLabel}
                allowsNextOf={allowsNextOf}
              />
            )
          ) : (
            <StepList
              draft={draft}
              selectedStep={selectedStep}
              issues={issues}
              labels={labels}
              readOnly={readOnly}
              onSelectStep={onSelectStep}
              onDraftChange={onDraftChange}
            />
          )}
        </section>

        <section>
          <h3 className="text-sm font-semibold">{labels.selectedStepTitle}</h3>
          {editIndex !== null && draft.steps[editIndex] ? (
            <div className="mt-2 space-y-2">
              {readOnly ? (
                <>
                  <p className="text-sm">
                    <code>{draft.steps[editIndex]?.id}</code>{" "}
                    <span className="text-muted-foreground">{draft.steps[editIndex]?.kind}</span>
                  </p>
                  <pre className="max-h-64 overflow-auto rounded border border-border bg-muted/20 p-2 text-[11px]">
                    {JSON.stringify(draft.steps[editIndex]?.params ?? {}, null, 2)}
                  </pre>
                </>
              ) : (
                <>
                  <StepEditBody
                    draft={draft}
                    index={editIndex}
                    capabilities={capabilities}
                    audiences={audiences}
                    issues={issues}
                    labels={allLabels}
                    onDraftChange={onDraftChange}
                  />
                  <label className="block text-xs">
                    <span className="block text-muted-foreground">{labels.nextLabel}</span>
                    <select
                      className="w-full rounded border border-border px-2 py-1"
                      value={draft.steps[editIndex]?.next ?? ""}
                      disabled={!stepAllowsNext(capabilities, draft.steps[editIndex]?.kind ?? "")}
                      onChange={(event) =>
                        onDraftChange(
                          setStepTarget(draft, editIndex, "next", event.target.value || null),
                        )
                      }
                    >
                      <option value="">{labels.followingStepOptionLabel}</option>
                      {draft.steps
                        .map((step) => step.id)
                        .concat("end")
                        .map((id) => (
                          <option key={id} value={id}>
                            {id}
                          </option>
                        ))}
                    </select>
                  </label>
                </>
              )}
            </div>
          ) : (
            <p className="mt-1 text-sm text-muted-foreground">{labels.selectStepHint}</p>
          )}
        </section>
      </div>

      <details className="text-xs">
        <summary className="cursor-pointer text-muted-foreground">
          {labels.detailsDrawerLabel}
        </summary>
        <div className="mt-2 space-y-2">
          <TemplatePreview steps={draft.steps} labels={labels} />
          {validationError ? <p className="text-xs text-destructive">{validationError}</p> : null}
          {capabilities && capabilities.notYet.length > 0 ? (
            <details className="text-xs">
              <summary className="cursor-pointer text-muted-foreground">
                {fillWorkflowLabel(labels.notAvailableTemplate, {
                  count: capabilities.notYet.length,
                })}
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
        </div>
      </details>

      {dialog === "add" ? (
        <AddStepDialog
          capabilities={capabilities}
          labels={allLabels}
          onClose={() => setDialog(null)}
          onAdd={(kind) => {
            const result = addStep(
              draft,
              kind,
              stepParameters(capabilities, kind),
              selectedStep ?? undefined,
            );
            onDraftChange(result.draft);
            onSelectStep(result.index);
            setDialog(null);
          }}
        />
      ) : null}
      {dialog === "json" ? (
        <RawJsonDialog
          draft={draft}
          labels={allLabels}
          onApply={(next) => {
            onDraftChange(next);
            onSelectStep(null);
            onValidateNow();
          }}
          onClose={() => setDialog(null)}
        />
      ) : null}
    </section>
  );
}

function StepList({
  draft,
  selectedStep,
  issues,
  labels,
  readOnly,
  onSelectStep,
  onDraftChange,
}: {
  draft: DraftDocument;
  selectedStep: number | null;
  issues: DraftVerdict["issues"];
  labels: WorkflowBuilderLabels;
  readOnly: boolean;
  onSelectStep: (index: number | null) => void;
  onDraftChange: (draft: DraftDocument) => void;
}) {
  return (
    <>
      <h3 className="text-sm font-semibold">{labels.stepsTitle}</h3>
      {draft.steps.length === 0 ? (
        <p className="mt-1 text-sm text-muted-foreground">{labels.emptyStepsLabel}</p>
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
                    {fillWorkflowLabel(labels.issueCountTemplate, {
                      count: currentIssues.length,
                    })}
                  </span>
                ) : null}
                {!readOnly ? (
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
                      {labels.upLabel}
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
                      {labels.downLabel}
                    </button>
                    <button
                      type="button"
                      className="underline"
                      onClick={() => {
                        onDraftChange(removeStep(draft, index));
                        onSelectStep(null);
                      }}
                    >
                      {labels.removeLabel}
                    </button>
                  </span>
                ) : null}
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
    </>
  );
}
