import { useActions, useStateStore } from "@json-render/react";
import type { WorkflowDocumentDto, WorkflowDto } from "@noname/contracts/workflows";
import { useRef, useState } from "react";
import { ADMIN_STATE } from "../../../core/admin-state";
import { liveOf, versionsNewestFirst, workflowTime } from "../../../core/workflows/grouping";
import { documentFromDefinition } from "../../../core/workflows/model";
import { fillWorkflowLabel, type WorkflowsAdminLabels } from "./workflows-admin-labels";

/**
 * The Version history tab inside the workflow editor (V1, identity Option A + S1).
 *
 * Versions are history inside the workflow: newest first, each read "v3 · live · 15 Dec 17:33"-style (never a raw
 * id). A version can be previewed read-only; Restore copies its content into the working draft (the live version is
 * untouched until Publish); Copy makes a new workflow with a new id. A version can also be retired. Restore/Copy need
 * `workflows:draft`; Retire needs `runtime:define`; View is read-only.
 */
export function HistoryTab({
  workflow,
  labels,
  canEditDraft,
  canCopyAsWorkflow,
  canPublish,
  onUseDraft,
}: {
  workflow: WorkflowDto;
  labels: WorkflowsAdminLabels;
  /** Restore writes the working draft (`workflows:draft`). */
  canEditDraft: boolean;
  /** Copy creates a new workflow (`workflows:draft`). */
  canCopyAsWorkflow: boolean;
  /** Retire a published version (`runtime:define`). */
  canPublish: boolean;
  /** Hand a document to the editor as the working draft (Restore). */
  onUseDraft: (document: Record<string, unknown>) => void;
}) {
  const { execute } = useActions();
  const executeRef = useRef(execute);
  executeRef.current = execute;
  const { get } = useStateStore();
  const [preview, setPreview] = useState<WorkflowDocumentDto | null>(null);

  const versions = versionsNewestFirst(workflow.versions);
  const liveVersion = liveOf(workflow)?.version ?? null;

  // Restore copies content into the working draft: the server's saveDraft is the one write path.
  const restore = async (version: WorkflowDocumentDto) => {
    await executeRef.current({
      action: "saveWorkflowDraft",
      params: {
        workflowId: workflow.id,
        document: { ...(version.document as Record<string, unknown>), name: workflow.name },
      },
    });
    // Same rule as Save-and-Publish in the editor: only a save the server accepted replaces the working draft here.
    if (get(ADMIN_STATE.workflows.error)) return;
    onUseDraft({ ...(version.document as Record<string, unknown>), name: workflow.name });
  };

  const copy = async (version: WorkflowDocumentDto) => {
    await executeRef.current({
      action: "createWorkflow",
      params: {
        document: {
          ...(version.document as Record<string, unknown>),
          name: `${workflow.name} copy`,
        },
      },
    });
  };

  return (
    <section className="space-y-3">
      <p className="text-sm text-muted-foreground">{labels.historyDescription}</p>
      {versions.length === 0 ? (
        <p className="text-sm text-muted-foreground">{labels.historyEmptyLabel}</p>
      ) : (
        <ul className="space-y-1 text-sm">
          {versions.map((version) => {
            // Only the newest published version is the live one; older published versions remain history.
            const status =
              version.status === "draft"
                ? labels.historyDraftLabel
                : version.status === "archived"
                  ? labels.historyArchivedLabel
                  : version.version === liveVersion
                    ? labels.historyLiveLabel
                    : labels.historyPreviousLabel;
            const when = version.publishedAt ?? version.createdAt;
            return (
              <li
                key={version.id}
                className="flex flex-wrap items-center gap-2 rounded border border-border px-2 py-1"
              >
                <span className="font-medium">
                  {fillWorkflowLabel(labels.historyDateTemplate, {
                    version: version.version,
                    status,
                    date: workflowTime(when),
                  })}
                </span>
                <span className="text-xs text-muted-foreground">
                  {fillWorkflowLabel(labels.historyByTemplate, { author: version.createdBy })}
                </span>
                <span className="ml-auto space-x-2 text-xs">
                  <button type="button" className="underline" onClick={() => setPreview(version)}>
                    {labels.viewLabel}
                  </button>
                  {canEditDraft && workflow.source === null && version.version !== liveVersion ? (
                    <button
                      type="button"
                      className="underline"
                      onClick={() => void restore(version)}
                    >
                      {labels.historyRestoreLabel}
                    </button>
                  ) : null}
                  {canCopyAsWorkflow ? (
                    <button type="button" className="underline" onClick={() => void copy(version)}>
                      {labels.historyCopyLabel}
                    </button>
                  ) : null}
                  {canPublish && version.status === "published" ? (
                    <button
                      type="button"
                      className="underline"
                      onClick={() =>
                        void executeRef.current({
                          action: "retireWorkflowVersion",
                          params: { workflowId: workflow.id, versionId: version.id },
                        })
                      }
                    >
                      {labels.historyRetireLabel}
                    </button>
                  ) : null}
                </span>
                {preview?.id === version.id ? (
                  <div className="w-full rounded border border-border bg-muted/20 p-2 text-xs">
                    <header className="flex items-center justify-between">
                      <span className="font-medium">
                        {fillWorkflowLabel(labels.historyPreviewTitleTemplate, {
                          version: version.version,
                        })}
                      </span>
                      <button type="button" className="underline" onClick={() => setPreview(null)}>
                        {labels.historyClosePreviewLabel}
                      </button>
                    </header>
                    <VersionPreview document={version.document} labels={labels} />
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/**
 * V1 "preview it read only": the version's content as a read-only step list (id, kind, then its params), never edit
 * controls — the shared viewer shape a generated workflow also opens with. The raw stored JSON is not the preview.
 */
function VersionPreview({
  document,
  labels,
}: {
  document: Record<string, unknown>;
  labels: WorkflowsAdminLabels;
}) {
  const draft = documentFromDefinition(document);
  const steps = draft.steps;
  return (
    <div className="mt-1 space-y-1">
      <p className="text-muted-foreground">
        {labels.triggerEventLabel} <code>{draft.trigger.event || "\u2014"}</code>
        {draft.description ? (
          <span className="ml-2 text-muted-foreground">{draft.description}</span>
        ) : null}
      </p>
      <p className="font-medium">{labels.historyPreviewStepsLabel}</p>
      {steps.length === 0 ? (
        <p className="text-muted-foreground">{labels.historyPreviewEmptyLabel}</p>
      ) : (
        <ol className="space-y-1">
          {steps.map((step) => (
            <li key={step.id} className="rounded border border-border p-1">
              <p>
                <code>{step.id}</code> <span className="text-muted-foreground">{step.kind}</span>
              </p>
              <pre className="max-h-40 overflow-auto whitespace-pre-wrap text-[11px]">
                {JSON.stringify(step.params, null, 2)}
              </pre>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
