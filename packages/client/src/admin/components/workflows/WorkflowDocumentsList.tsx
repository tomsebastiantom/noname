import {
  WORKFLOW_DOCUMENT_NAME_PATTERN,
  type WorkflowDocumentDto,
} from "@noname/contracts/workflows";
import { useState } from "react";
import {
  compiledGroupKey,
  forkName,
  groupWorkflowDocuments,
} from "../../../core/workflows/grouping";
import { documentStatusTone, STATUS_TONE_CLASS } from "./runs";
import { ModalDialog } from "./WorkflowDialogs";
import { fillWorkflowLabel, type WorkflowsAdminLabels } from "./workflows-admin-labels";

function copyNameIsValid(name: string, allNames: readonly string[]): boolean {
  return WORKFLOW_DOCUMENT_NAME_PATTERN.test(name) && !allNames.includes(name);
}

/**
 * The grouped definitions list (DECISION-WORKFLOW-AUTHORING-UX D3/D4).
 *
 * One panel, two groups: documents compiled from a state machine are listed under that machine version with their
 * events collapsed; hand-authored workflows keep an editable list of their own. Compiled rows expose View and Copy
 * as workflow, never Edit-as-draft or Publish-by-hand — their owner is the machine. Copy opens a dialog that names the
 * new hand-authored family before creating the draft.
 */
export function WorkflowDocumentsList({
  documents,
  labels,
  onOpen,
  onView,
  onPublish,
  onCopy,
  onRefresh,
}: {
  documents: readonly WorkflowDocumentDto[];
  labels: WorkflowsAdminLabels;
  onOpen: (definition: WorkflowDocumentDto) => void;
  onView: (definition: WorkflowDocumentDto) => void;
  onPublish: (definition: WorkflowDocumentDto) => void;
  onCopy: (definition: WorkflowDocumentDto, name: string) => void;
  onRefresh: () => void;
}) {
  const groups = groupWorkflowDocuments(documents);
  const allNames = documents.map((document) => document.name);
  const [copying, setCopying] = useState<WorkflowDocumentDto | null>(null);
  const [copyName, setCopyName] = useState("");
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const toggle = (key: string) => setExpanded((current) => ({ ...current, [key]: !current[key] }));

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="text-sm underline" onClick={onRefresh}>
          {labels.refreshLabel}
        </button>
      </div>

      <section>
        <h2 className="text-sm font-semibold">{labels.generatedGroupTitle}</h2>
        {groups.compiled.length === 0 ? (
          <p className="mt-1 text-xs text-muted-foreground">{labels.emptyDefinitionsLabel}</p>
        ) : (
          <ul className="mt-2 space-y-2">
            {groups.compiled.map((group) => {
              const key = compiledGroupKey(group.stateMachine, group.stateMachineVersion);
              const open = expanded[key] ?? false;
              return (
                <li key={key} className="rounded border border-border p-2">
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <button
                      type="button"
                      aria-expanded={open}
                      className="font-medium"
                      onClick={() => toggle(key)}
                    >
                      {group.stateMachine}{" "}
                      {fillWorkflowLabel(labels.versionLabelTemplate, {
                        version: group.stateMachineVersion,
                      })}
                    </button>
                    <span className="text-xs text-muted-foreground">
                      {fillWorkflowLabel(labels.compiledGroupSummaryTemplate, {
                        published: group.publishedCount,
                        total: group.documents.length,
                      })}
                    </span>
                    <span className="ml-auto text-xs text-muted-foreground">
                      {labels.readonlyLabel}
                    </span>
                  </div>
                  {open ? (
                    <ul className="mt-1 space-y-1 text-xs">
                      {group.documents.map((document) => {
                        const event = document.source?.event ?? "";
                        return (
                          <li
                            key={document.id}
                            className="flex flex-wrap items-center gap-2 rounded border border-border/60 px-2 py-1"
                          >
                            <span className="font-mono">{document.name}</span>
                            <span className="text-muted-foreground">
                              {fillWorkflowLabel(labels.versionLabelTemplate, {
                                version: document.version,
                              })}
                            </span>
                            <span
                              className={STATUS_TONE_CLASS[documentStatusTone(document.status)]}
                            >
                              {document.status}
                            </span>
                            {event ? <span className="text-muted-foreground">{event}</span> : null}
                            <span className="ml-auto space-x-2">
                              <button
                                type="button"
                                className="underline"
                                onClick={() => onView(document)}
                              >
                                {labels.viewLabel}
                              </button>
                              <button
                                type="button"
                                className="underline"
                                onClick={() => {
                                  setCopying(document);
                                  setCopyName(forkName(document.name, allNames));
                                }}
                              >
                                {labels.copyAsWorkflowLabel}
                              </button>
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                  ) : (
                    <p className="mt-1 text-xs text-muted-foreground">
                      {fillWorkflowLabel(labels.collapsedEventsTemplate, {
                        count: group.documents.length,
                      })}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section>
        <h2 className="text-sm font-semibold">{labels.manualGroupTitle}</h2>
        {groups.manual.length === 0 ? (
          <p className="mt-1 text-xs text-muted-foreground">{labels.emptyDefinitionsLabel}</p>
        ) : (
          <table className="mt-2 w-full text-sm">
            <thead>
              <tr className="text-left">
                <th className="py-1">{labels.workflowColumnHeader}</th>
                <th className="py-1">{labels.versionColumnHeader}</th>
                <th className="py-1">{labels.statusColumnHeader}</th>
                <th className="py-1">{labels.stepsColumnHeader}</th>
                <th className="py-1">{labels.publishedColumnHeader}</th>
                <th className="py-1" />
              </tr>
            </thead>
            <tbody>
              {groups.manual.map((definition) => (
                <tr key={definition.id} className="border-t border-border align-top">
                  <td className="py-1">
                    <button
                      type="button"
                      className="font-medium underline"
                      onClick={() => onOpen(definition)}
                    >
                      {definition.name}
                    </button>
                    <span className="ml-2 text-xs text-muted-foreground">
                      {labels.manualSourceLabel}
                    </span>
                  </td>
                  <td className="py-1">
                    {fillWorkflowLabel(labels.versionLabelTemplate, {
                      version: definition.version,
                    })}
                  </td>
                  <td
                    className={`py-1 ${STATUS_TONE_CLASS[documentStatusTone(definition.status)]}`}
                  >
                    {definition.status}
                  </td>
                  <td className="py-1">
                    {Array.isArray(definition.document.steps)
                      ? definition.document.steps.length
                      : 0}
                  </td>
                  <td className="py-1 text-xs text-muted-foreground">
                    {definition.publishedAt
                      ? new Date(definition.publishedAt).toLocaleString()
                      : labels.notPublishedLabel}
                  </td>
                  <td className="py-1 text-right text-xs">
                    <button type="button" className="underline" onClick={() => onOpen(definition)}>
                      {labels.editAsDraftLabel}
                    </button>
                    {definition.status === "draft" ? (
                      <button
                        type="button"
                        className="ml-2 underline"
                        onClick={() => onPublish(definition)}
                      >
                        {labels.publishLabel}
                      </button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      {copying ? (
        <ModalDialog
          title={fillWorkflowLabel(labels.copyDialogTitleTemplate, { name: copying.name })}
          labels={labels}
          onClose={() => setCopying(null)}
          footer={
            <>
              <button
                type="button"
                className="rounded border border-border px-3 py-1 text-sm"
                onClick={() => setCopying(null)}
              >
                {labels.dialogCancelLabel}
              </button>
              <button
                type="button"
                className="rounded border border-border px-3 py-1 text-sm"
                disabled={!copyNameIsValid(copyName.trim(), allNames)}
                onClick={() => {
                  onCopy(copying, copyName.trim());
                  setCopying(null);
                }}
              >
                {labels.copyConfirmLabel}
              </button>
            </>
          }
        >
          <p className="mb-2 text-xs text-muted-foreground">{labels.copyDialogHint}</p>
          <label className="block text-sm">
            <span className="block text-muted-foreground">{labels.copyNameLabel}</span>
            <input
              className="mt-1 w-full rounded border border-border px-2 py-1 font-mono text-sm"
              value={copyName}
              onChange={(event) => setCopyName(event.target.value)}
            />
          </label>
          {allNames.includes(copyName.trim()) ? (
            <p className="mt-1 text-xs text-destructive">{labels.copyNameTakenLabel}</p>
          ) : copyName.trim() && !WORKFLOW_DOCUMENT_NAME_PATTERN.test(copyName.trim()) ? (
            <p className="mt-1 text-xs text-destructive">{labels.copyNameInvalidLabel}</p>
          ) : null}
        </ModalDialog>
      ) : null}
    </div>
  );
}
