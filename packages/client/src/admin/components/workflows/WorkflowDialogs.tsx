import { specValueEqual } from "@noname/collab/spec-equal";
import type {
  WorkflowCapabilitiesDto,
  WorkflowValidationIssueDto,
} from "@noname/contracts/workflows";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { isJsonObject } from "../../../core/workflows/json-schema";
import {
  type AudienceOption,
  type DraftDocument,
  type DraftStep,
  documentFromDefinition,
  factNameFromAudienceKey,
  issuesForStep,
  resolveStepsForAudience,
  retryBounds,
  serializeDocument,
  setStepKind,
  setStepParams,
  setStepRetry,
  setStepTarget,
  stepAllowsNext,
  stepParameters,
  stepParamsObject,
  targetOptionsFor,
} from "../../../core/workflows/model";
import { ParamEditor } from "./ParamEditor";
import {
  fillWorkflowLabel,
  type ParamEditorLabels,
  type WorkflowsAdminLabels,
} from "./workflows-admin-labels";

/**
 * The dialog layer of the workflow authoring surface (DECISION-WORKFLOW-AUTHORING-UX D5).
 *
 * Add step, edit step, raw JSON and the save/publish confirmation are modal dialogs. Every visible string comes from
 * the layout label layer; the dialogs own only transient UI state (which field is open, the JSON text) and never make
 * a server call — the panel's `onDraftChange` / `onSave` callbacks are the single path to the server's verdict.
 */

interface ModalProps {
  title: string;
  labels: WorkflowsAdminLabels;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
}

/** A modal shell: overlay, role=dialog, aria-modal, Escape closes, initial focus inside and focus restored on close. */
export function ModalDialog({ title, labels, onClose, children, footer }: ModalProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const panel = panelRef.current;
    const focusable = () =>
      panel
        ? [
            ...panel.querySelectorAll<HTMLElement>(
              'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
            ),
          ].filter((element) => !element.hasAttribute("disabled"))
        : [];
    // Focus moves to the first control, not the panel itself, so keyboard users land on something actionable.
    (focusable()[0] ?? panel)?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (event.key !== "Tab" || !panel) return;
      const elements = focusable();
      if (elements.length === 0) return;
      const first = elements[0] as HTMLElement;
      const last = elements[elements.length - 1] as HTMLElement;
      const active = document.activeElement;
      if (event.shiftKey && (active === first || active === panel)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      previous?.focus?.();
    };
  }, []);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        className="max-h-[90vh] w-full max-w-2xl overflow-auto rounded-lg border border-border bg-background p-4 shadow-lg outline-none"
      >
        <header className="mb-3 flex items-center justify-between gap-2">
          <h2 className="text-base font-semibold">{title}</h2>
          <button type="button" className="text-xs underline" onClick={onClose}>
            {labels.dialogCloseLabel}
          </button>
        </header>
        {children}
        {footer ? <footer className="mt-4 flex justify-end gap-2">{footer}</footer> : null}
      </div>
    </div>
  );
}

export function ConfirmDialog({
  title,
  body,
  confirmLabel,
  busy,
  labels,
  onConfirm,
  onClose,
}: {
  title: string;
  body: string;
  confirmLabel: string;
  busy?: boolean;
  labels: WorkflowsAdminLabels;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <ModalDialog
      title={title}
      labels={labels}
      onClose={onClose}
      footer={
        <>
          <button
            type="button"
            className="rounded border border-border px-3 py-1 text-sm"
            onClick={onClose}
          >
            {labels.dialogCancelLabel}
          </button>
          <button
            type="button"
            className="rounded border border-border px-3 py-1 text-sm"
            disabled={busy}
            onClick={onConfirm}
          >
            {confirmLabel}
          </button>
        </>
      }
    >
      <p className="whitespace-pre-line text-sm text-muted-foreground">{body}</p>
    </ModalDialog>
  );
}

export function AddStepDialog({
  capabilities,
  labels,
  onAdd,
  onClose,
}: {
  capabilities: WorkflowCapabilitiesDto | null;
  labels: WorkflowsAdminLabels;
  onAdd: (kind: string) => void;
  onClose: () => void;
}) {
  const stepKinds = capabilities?.steps ?? [];
  const [kind, setKind] = useState(stepKinds[0]?.type ?? "");
  const summary = stepKinds.find((entry) => entry.type === kind)?.summary;
  return (
    <ModalDialog
      title={labels.addStepDialogTitle}
      labels={labels}
      onClose={onClose}
      footer={
        <>
          <button
            type="button"
            className="rounded border border-border px-3 py-1 text-sm"
            onClick={onClose}
          >
            {labels.dialogCancelLabel}
          </button>
          <button
            type="button"
            className="rounded border border-border px-3 py-1 text-sm"
            disabled={stepKinds.length === 0}
            onClick={() => onAdd(kind)}
          >
            {labels.dialogAddLabel}
          </button>
        </>
      }
    >
      <label className="block text-sm">
        <span className="block text-muted-foreground">{labels.stepKindLabel}</span>
        <select
          className="mt-1 w-full rounded border border-border px-2 py-1"
          value={kind}
          onChange={(event) => setKind(event.target.value)}
        >
          {stepKinds.map((entry) => (
            <option key={entry.type} value={entry.type}>
              {entry.type}
              {entry.blocking ? labels.stepKindParksSuffix : ""}
            </option>
          ))}
        </select>
      </label>
      {summary ? <p className="mt-2 text-xs text-muted-foreground">{summary}</p> : null}
    </ModalDialog>
  );
}

export function StepEditBody({
  draft,
  index,
  capabilities,
  audiences,
  issues,
  labels,
  onDraftChange,
}: {
  draft: DraftDocument;
  index: number;
  capabilities: WorkflowCapabilitiesDto | null;
  audiences: AudienceOption[];
  issues: WorkflowValidationIssueDto[];
  labels: WorkflowsAdminLabels;
  onDraftChange: (draft: DraftDocument) => void;
}) {
  const step = draft.steps[index];
  if (!step) return null;
  const stepKinds = capabilities?.steps ?? [];
  const stepIds = draft.steps.map((entry) => entry.id);
  const targetIds = targetOptionsFor(stepIds);
  const audienceFacts = audiences.flatMap((audience) =>
    resolveStepsForAudience(draft, audience.key).map((resolve) => ({
      audienceKey: audience.key,
      fact: resolve.fact,
    })),
  );
  const allowsNext = stepAllowsNext(capabilities, step.kind);
  const retryProperties = retryBounds(capabilities);
  const stepIssues = issuesForStep(issues, index);
  const paramLabels: ParamEditorLabels = labels;
  return (
    <div className="space-y-3">
      {stepIssues.map((issue) => (
        <p key={`${issue.code}:${issue.message}`} className="text-xs text-destructive">
          {issue.path ? `${issue.path}: ` : ""}
          {issue.message}
        </p>
      ))}
      <div className="flex flex-wrap items-end gap-2">
        <div className="text-sm">
          <span className="block text-muted-foreground">{labels.stepIdLabel}</span>
          <code className="rounded border border-border px-2 py-1 text-xs">{step.id}</code>
        </div>
        <label className="text-sm">
          <span className="block text-muted-foreground">{labels.stepKindFieldLabel}</span>
          <select
            className="rounded border border-border px-2 py-1 text-sm"
            value={step.kind}
            onChange={(event) => {
              const kind = event.target.value;
              onDraftChange(
                setStepKind(
                  draft,
                  index,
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
        key={index}
        schema={stepParameters(capabilities, step.kind) ?? {}}
        value={step.params}
        onChange={(next) => onDraftChange(setStepParams(draft, index, next))}
        context={{ stepIds, audiences, audienceFacts }}
        labels={paramLabels}
        issuePath={`steps[${index}].params`}
        issues={issues}
        notes={{ userId: labels.userIdParamNote }}
      />
      <div className="grid gap-2 sm:grid-cols-3">
        <label className={allowsNext ? "text-xs" : "hidden"}>
          <span className="block text-muted-foreground">{labels.nextLabel}</span>
          <select
            className="w-full rounded border border-border px-2 py-1"
            value={step.next ?? ""}
            onChange={(event) =>
              onDraftChange(setStepTarget(draft, index, "next", event.target.value || null))
            }
          >
            <option value="">{labels.followingStepOptionLabel}</option>
            {targetIds.map((target) => (
              <option key={target} value={target}>
                {target}
              </option>
            ))}
          </select>
        </label>
        <label className="text-xs">
          <span className="block text-muted-foreground">{labels.catchLabel}</span>
          <select
            className="w-full rounded border border-border px-2 py-1"
            value={step.catch ?? ""}
            onChange={(event) =>
              onDraftChange(setStepTarget(draft, index, "catch", event.target.value || null))
            }
          >
            <option value="">{labels.failRunOptionLabel}</option>
            {targetIds.map((target) => (
              <option key={target} value={target}>
                {target}
              </option>
            ))}
          </select>
        </label>
        <label className="text-xs">
          <span className="block text-muted-foreground">{labels.retryAttemptsLabel}</span>
          <input
            type="number"
            min={retryProperties.min ?? undefined}
            max={retryProperties.max ?? undefined}
            className="w-24 rounded border border-border px-2 py-1"
            value={step.retry?.attempts ?? ""}
            onChange={(event) =>
              onDraftChange(
                setStepRetry(
                  draft,
                  index,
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
            {labels.audienceLabel}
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
                  setStepParams(draft, index, { ...params, key: event.target.value, fact }),
                );
              }}
            >
              <option value="">{labels.chooseAudienceOptionLabel}</option>
              {audiences.map((audience) => (
                <option key={audience.key} value={audience.key}>
                  {audience.key}
                  {audience.status === "active" ? "" : ` (${audience.status})`}
                </option>
              ))}
            </select>
          </label>
          <p className="mt-1 text-xs text-muted-foreground">{labels.audienceHint}</p>
        </div>
      ) : null}
      {step.kind === "switch" ? (
        <p className="text-xs text-muted-foreground">{labels.switchAudienceHint}</p>
      ) : null}
    </div>
  );
}

export function StepEditDialog({
  draft,
  index,
  capabilities,
  audiences,
  issues,
  labels,
  onDraftChange,
  onClose,
}: {
  draft: DraftDocument;
  index: number;
  capabilities: WorkflowCapabilitiesDto | null;
  audiences: AudienceOption[];
  issues: WorkflowValidationIssueDto[];
  labels: WorkflowsAdminLabels;
  onDraftChange: (draft: DraftDocument) => void;
  onClose: () => void;
}) {
  const step: DraftStep | undefined = draft.steps[index];
  return (
    <ModalDialog
      title={fillWorkflowLabel(labels.editStepDialogTitleTemplate, { id: step?.id ?? "" })}
      labels={labels}
      onClose={onClose}
      footer={
        <button
          type="button"
          className="rounded border border-border px-3 py-1 text-sm"
          onClick={onClose}
        >
          {labels.dialogDoneLabel}
        </button>
      }
    >
      <StepEditBody
        draft={draft}
        index={index}
        capabilities={capabilities}
        audiences={audiences}
        issues={issues}
        labels={labels}
        onDraftChange={onDraftChange}
      />
    </ModalDialog>
  );
}

export function RawJsonDialog({
  draft,
  labels,
  onApply,
  onClose,
}: {
  draft: DraftDocument;
  labels: WorkflowsAdminLabels;
  onApply: (document: DraftDocument) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState(() => JSON.stringify(serializeDocument(draft), null, 2));
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <ModalDialog
      title={labels.rawJsonDialogTitle}
      labels={labels}
      onClose={onClose}
      footer={
        <>
          <button
            type="button"
            className="rounded border border-border px-3 py-1 text-sm"
            onClick={onClose}
          >
            {labels.dialogCancelLabel}
          </button>
          <button
            type="button"
            className="rounded border border-border px-3 py-1 text-sm"
            onClick={() => {
              let parsed: unknown;
              try {
                parsed = JSON.parse(text);
              } catch {
                setProblem(labels.rawJsonInvalidLabel);
                return;
              }
              if (!isJsonObject(parsed)) {
                setProblem(labels.rawJsonInvalidLabel);
                return;
              }
              const next = documentFromDefinition(parsed);
              if (!specValueEqual(serializeDocument(next), parsed)) {
                // Re-shaping would silently drop fields the operator typed (or coerce malformed modifiers);
                // refuse to apply rather than letting the server judge a document different from this text.
                setProblem(labels.rawJsonUnrepresentableLabel);
                return;
              }
              onApply(next);
              onClose();
            }}
          >
            {labels.rawJsonApplyLabel}
          </button>
        </>
      }
    >
      <p className="mb-2 text-xs text-muted-foreground">{labels.rawJsonHint}</p>
      <textarea
        className="h-80 w-full rounded border border-border p-2 font-mono text-xs"
        value={text}
        spellCheck={false}
        onChange={(event) => {
          setText(event.target.value);
          setProblem(null);
        }}
      />
      {problem ? <p className="mt-1 text-xs text-destructive">{problem}</p> : null}
    </ModalDialog>
  );
}
