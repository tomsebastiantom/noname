import type { WorkflowCapabilitiesDto } from "@noname/contracts/workflows";
import { useState } from "react";
import {
  type AudienceOption,
  addStep,
  canSave,
  type DraftDocument,
  type DraftVerdict,
  documentIssues,
  issuesForStep,
  moveStep,
  removeStep,
  setDraftDescription,
  setDraftEvent,
  setDraftName,
  stepAllowsNext,
  stepParameters,
  verdictIsCurrent,
} from "../../../core/workflows/model";
import { TemplatePreview } from "./TemplatePreview";
import { WorkflowCanvas } from "./WorkflowCanvas";
import {
  AddStepDialog,
  ConfirmDialog,
  ModalDialog,
  RawJsonDialog,
  StepEditDialog,
} from "./WorkflowDialogs";
import {
  fillWorkflowLabel,
  type WorkflowBuilderLabels,
  type WorkflowsAdminLabels,
} from "./workflows-admin-labels";

/**
 * The step-list builder (DECISION-WORKFLOW-AUTHORING-UX D5/D6).
 *
 * The builder is the authoring view: name, trigger, ordered steps, a canvas toggle (React Flow) and a template
 * preview. Editing happens in dialogs — add step, edit step (the schema-driven parameter editor), raw JSON — and
 * saving/publishing goes through a confirmation dialog that restates what will be frozen. The server's publish gate
 * is the only judge; Save is enabled only by a verdict for the draft as it currently stands.
 *
 * A **compiled** document (`readOnly`) renders the same view with no edit controls and no dialogs: its owner is the
 * state machine, and the panel's copy-as-workflow path creates a new hand-authored draft instead.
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
  /** The panel's latest server error, shown in the validation-result dialog when a validation request failed. */
  validationError?: string | null;
  /** True when the opened document is compiled from a state machine. */
  readOnly?: boolean;
  /** Copy shown above the builder when a compiled document is open. */
  readOnlyNotice?: string | null;
}

type Dialog =
  | { kind: "add" }
  | { kind: "edit"; index: number }
  | { kind: "json" }
  | { kind: "publish" }
  | { kind: "saveDraft" }
  | { kind: "validate" }
  | null;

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
  onAiFix = null,
  validationError = null,
  readOnly = false,
  readOnlyNotice = null,
}: Readonly<WorkflowBuilderProps>) {
  const [dialog, setDialog] = useState<Dialog>(null);
  const [viewMode, setViewMode] = useState<"list" | "canvas">("list");
  const maxSteps =
    typeof capabilities?.limits.maxSteps === "number" ? capabilities.limits.maxSteps : null;
  const atCap = maxSteps !== null && draft.steps.length >= maxSteps;
  const issues = verdict?.issues ?? [];
  const ready = canSave(verdict, revision);
  // The preview follows the operator's selection, never the first step by default: an unselected list should say
  // "select a step", not pretend the operator chose step one.
  const editIndex = selectedStep;

  return (
    <section className="space-y-4">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold">{labels.builderTitle}</h2>
          <p className="text-sm text-muted-foreground">{labels.builderDescription}</p>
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
          {!readOnly ? (
            <button
              type="button"
              className="ml-2 underline"
              onClick={() => {
                onValidateNow();
                setDialog({ kind: "validate" });
              }}
            >
              {labels.validateNowLabel}
            </button>
          ) : null}
        </span>
      </header>

      {readOnlyNotice ? (
        <p className="rounded border border-border bg-muted/30 p-2 text-xs text-muted-foreground">
          {readOnlyNotice}
        </p>
      ) : null}

      <div className="grid gap-2 sm:grid-cols-3">
        <label className="text-sm">
          <span className="block text-muted-foreground">{labels.nameLabel}</span>
          <input
            className="w-full rounded border border-border px-2 py-1 font-mono text-sm disabled:opacity-70"
            value={draft.name}
            disabled={readOnly}
            onChange={(event) => onDraftChange(setDraftName(draft, event.target.value))}
          />
        </label>
        <label className="text-sm">
          <span className="block text-muted-foreground">{labels.triggerEventLabel}</span>
          <input
            className="w-full rounded border border-border px-2 py-1 font-mono text-sm disabled:opacity-70"
            value={draft.trigger.event}
            placeholder={labels.triggerEventPlaceholder}
            disabled={readOnly}
            onChange={(event) => onDraftChange(setDraftEvent(draft, event.target.value))}
          />
        </label>
        <label className="text-sm">
          <span className="block text-muted-foreground">{labels.descriptionLabel}</span>
          <input
            className="w-full rounded border border-border px-2 py-1 text-sm disabled:opacity-70"
            value={draft.description ?? ""}
            disabled={readOnly}
            onChange={(event) => onDraftChange(setDraftDescription(draft, event.target.value))}
          />
        </label>
      </div>
      <p className="text-xs text-muted-foreground">{labels.nameHint}</p>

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
          className={`rounded border px-2 py-1 ${
            viewMode === "list" ? "border-foreground font-medium" : "border-border"
          }`}
          onClick={() => setViewMode("list")}
        >
          {allLabels.stepListViewLabel}
        </button>
        <button
          type="button"
          className={`rounded border px-2 py-1 ${
            viewMode === "canvas" ? "border-foreground font-medium" : "border-border"
          }`}
          onClick={() => setViewMode("canvas")}
        >
          {allLabels.canvasViewLabel}
        </button>
        {!readOnly ? (
          <button
            type="button"
            className="ml-auto rounded border border-border px-2 py-1"
            onClick={() => setDialog({ kind: "json" })}
          >
            {allLabels.rawJsonLabel}
          </button>
        ) : null}
      </div>

      {viewMode === "canvas" ? (
        <WorkflowCanvas
          draft={draft}
          readOnly={readOnly}
          canvasHint={allLabels.canvasHint}
          canvasEditHint={allLabels.canvasEditHint}
          terminalLabel={allLabels.canvasTerminalLabel}
          onSelectStep={
            readOnly
              ? (index) => onSelectStep(index)
              : (index) => {
                  onSelectStep(index);
                  setDialog({ kind: "edit", index });
                }
          }
          onConnectTarget={
            readOnly
              ? null
              : (stepId, target) => {
                  const index = draft.steps.findIndex((step) => step.id === stepId);
                  if (index < 0) return;
                  onDraftChange({
                    ...draft,
                    steps: draft.steps.map((step, at) =>
                      at === index ? { ...step, next: target } : step,
                    ),
                  });
                }
          }
          timeoutLabel={allLabels.canvasTimeoutLabel}
          caseLabelTemplate={allLabels.canvasCaseLabelTemplate}
          defaultCaseLabel={allLabels.canvasDefaultCaseLabel}
          allowsNextOf={(kind) => stepAllowsNext(capabilities, kind)}
        />
      ) : (
        <div className="grid gap-3 lg:grid-cols-2">
          <section>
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
                      {readOnly ? (
                        <button
                          type="button"
                          className="font-mono text-sm underline"
                          onClick={() => onSelectStep(index)}
                        >
                          {current.id}
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="font-mono text-sm underline"
                          onClick={() => {
                            onSelectStep(index);
                            setDialog({ kind: "edit", index });
                          }}
                        >
                          {current.id}
                        </button>
                      )}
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
                      <p
                        key={`${issue.code}:${issue.message}`}
                        className="text-xs text-destructive"
                      >
                        {issue.path}: {issue.message}
                      </p>
                    ))}
                  </li>
                );
              })}
            </ol>

            {!readOnly ? (
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  className="rounded border border-border px-3 py-1 text-sm"
                  disabled={atCap}
                  onClick={() => setDialog({ kind: "add" })}
                >
                  {labels.addStepLabel}
                </button>
                {atCap ? (
                  <p className="text-xs text-destructive">
                    {fillWorkflowLabel(labels.stepLimitReachedTemplate, {
                      maxSteps: maxSteps ?? 0,
                    })}
                  </p>
                ) : null}
              </div>
            ) : null}
          </section>

          <section>
            <h3 className="text-sm font-semibold">{labels.selectedStepTitle}</h3>
            {editIndex !== null && draft.steps[editIndex] ? (
              <div className="mt-2 space-y-2">
                <p className="text-sm">
                  <code>{draft.steps[editIndex]?.id}</code>{" "}
                  <span className="text-muted-foreground">{draft.steps[editIndex]?.kind}</span>
                </p>
                <pre className="max-h-64 overflow-auto rounded border border-border bg-muted/20 p-2 text-[11px]">
                  {JSON.stringify(draft.steps[editIndex]?.params ?? {}, null, 2)}
                </pre>
                {!readOnly ? (
                  <button
                    type="button"
                    className="rounded border border-border px-3 py-1 text-sm"
                    onClick={() => setDialog({ kind: "edit", index: editIndex })}
                  >
                    {allLabels.editStepLabel}
                  </button>
                ) : null}
              </div>
            ) : (
              <p className="mt-1 text-sm text-muted-foreground">{labels.selectStepHint}</p>
            )}
          </section>
        </div>
      )}

      {viewMode === "canvas" && editIndex !== null && draft.steps[editIndex] ? (
        <section>
          <h3 className="text-sm font-semibold">{labels.selectedStepTitle}</h3>
          <div className="mt-2 space-y-2">
            <p className="text-sm">
              <code>{draft.steps[editIndex]?.id}</code>{" "}
              <span className="text-muted-foreground">{draft.steps[editIndex]?.kind}</span>
            </p>
            <pre className="max-h-64 overflow-auto rounded border border-border bg-muted/20 p-2 text-[11px]">
              {JSON.stringify(draft.steps[editIndex]?.params ?? {}, null, 2)}
            </pre>
          </div>
        </section>
      ) : null}

      {!readOnly ? (
        <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
          <button
            type="button"
            className="rounded border border-border px-3 py-1 text-sm"
            disabled={!ready || saving}
            onClick={() => setDialog({ kind: "saveDraft" })}
          >
            {saving ? labels.builderSavingLabel : labels.saveVersionLabel}
          </button>
          <button
            type="button"
            className="rounded border border-border px-3 py-1 text-sm"
            disabled={!ready || saving}
            onClick={() => setDialog({ kind: "publish" })}
          >
            {saving ? labels.publishingLabel : labels.saveAndPublishLabel}
          </button>
          {!ready && verdict ? (
            <span className="text-xs text-muted-foreground">{labels.fixIssuesHint}</span>
          ) : null}
          {!ready && verdict && onAiFix ? (
            <button
              type="button"
              className="rounded border border-border px-3 py-1 text-sm"
              disabled={saving}
              onClick={onAiFix}
            >
              {fillWorkflowLabel(allLabels.aiFixIssuesLabel, { count: verdict.issues.length })}
            </button>
          ) : null}
        </div>
      ) : null}

      <TemplatePreview steps={draft.steps} labels={labels} />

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

      {dialog?.kind === "add" ? (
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
      {dialog?.kind === "edit" ? (
        <StepEditDialog
          draft={draft}
          index={dialog.index}
          capabilities={capabilities}
          audiences={audiences}
          issues={issues}
          labels={allLabels}
          onDraftChange={onDraftChange}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog?.kind === "json" ? (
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
      {dialog?.kind === "saveDraft" ? (
        <ConfirmDialog
          title={fillWorkflowLabel(allLabels.saveDraftConfirmTitleTemplate, {
            name: draft.name,
            version: "",
          })}
          body={allLabels.saveDraftConfirmBody}
          confirmLabel={labels.saveVersionLabel}
          busy={saving}
          labels={allLabels}
          onClose={() => setDialog(null)}
          onConfirm={() => {
            onSave(false);
            setDialog(null);
          }}
        />
      ) : null}
      {dialog?.kind === "publish" ? (
        <ConfirmDialog
          title={fillWorkflowLabel(allLabels.publishConfirmTitleTemplate, {
            name: draft.name,
            version: "",
          })}
          body={allLabels.publishConfirmBody}
          confirmLabel={allLabels.publishConfirmActionLabel}
          busy={saving}
          labels={allLabels}
          onClose={() => setDialog(null)}
          onConfirm={() => {
            onSave(true);
            setDialog(null);
          }}
        />
      ) : null}
      {dialog?.kind === "validate" ? (
        <ModalDialog
          title={allLabels.validateDialogTitle}
          labels={allLabels}
          onClose={() => setDialog(null)}
          footer={
            <button
              type="button"
              className="rounded border border-border px-3 py-1 text-sm"
              onClick={() => setDialog(null)}
            >
              {allLabels.dialogDoneLabel}
            </button>
          }
        >
          {validating || (verdict !== null && !verdictIsCurrent(verdict, revision)) ? (
            <p className="text-sm text-muted-foreground">{labels.validatingLabel}</p>
          ) : verdict === null ? (
            <p className="whitespace-pre-line text-sm text-muted-foreground">
              {validationError ?? labels.notValidatedLabel}
            </p>
          ) : verdict.valid ? (
            <p className="text-sm text-emerald-600">{labels.publishableLabel}</p>
          ) : (
            <>
              <p className="text-sm text-destructive">
                {fillWorkflowLabel(labels.issueCountTemplate, { count: verdict.issues.length })}
              </p>
              <ul className="mt-2 space-y-1 text-xs text-destructive">
                {verdict.issues.map((issue) => (
                  <li key={`${issue.code}:${issue.path}:${issue.message}`}>
                    {issue.path ? `${issue.path}: ` : ""}
                    {issue.message}
                  </li>
                ))}
              </ul>
            </>
          )}
        </ModalDialog>
      ) : null}
    </section>
  );
}
