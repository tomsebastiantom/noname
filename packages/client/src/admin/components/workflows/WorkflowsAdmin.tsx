import { useActions, useStateStore, useStateValue } from "@json-render/react";
import type { GeneratedWorkflowDto } from "@noname/contracts/ai";
import type { WorkflowCapabilitiesDto, WorkflowDocumentDto } from "@noname/contracts/workflows";
import { useEffect, useRef, useState } from "react";
import type { WorkflowNotice } from "../../../core/actions/workflows";
import { ADMIN_STATE } from "../../../core/admin-state";
import type { ComponentCtx } from "../../../core/components/types";
import {
  type AudienceOption,
  type DraftDocument,
  type DraftVerdict,
  documentFromDefinition,
  documentNeedsUserId,
  emptyDocument,
  serializeDocument,
} from "../../../core/workflows/model";
import { RunHistory } from "./RunHistory";
import { documentStatusTone, STATUS_TONE_CLASS } from "./runs";
import { WorkflowAiPanel } from "./WorkflowAiPanel";
import { WorkflowBuilder } from "./WorkflowBuilder";
import { WorkflowDocumentsList } from "./WorkflowDocumentsList";
import { fillWorkflowLabel, type WorkflowsAdminLabels } from "./workflows-admin-labels";

/**
 * The workflow admin surface (DECISION-WORKFLOW-AUTHORING-UX 2026-12-15).
 *
 * One panel, two tabs. The definitions tab shows compiled state-machine documents grouped under their machine
 * version (read-only, inspectable, copyable into a new hand-written workflow) and hand-authored workflows in their
 * own editable list. Editing is dialog-based; a canvas view draws the step graph; an AI prompt asks the server for a
 * validated proposal to apply to the editor draft. The panel never invents a rule — every write goes through a
 * `core/actions` handler and the server's publish gate is the only judge.
 */

export function WorkflowsAdmin({ props: labels }: Readonly<ComponentCtx<WorkflowsAdminLabels>>) {
  const { execute } = useActions();
  const executeRef = useRef(execute);
  executeRef.current = execute;
  const { set } = useStateStore();

  const capabilities =
    useStateValue<WorkflowCapabilitiesDto | null>(ADMIN_STATE.workflows.capabilities) ?? null;
  const definitions =
    useStateValue<WorkflowDocumentDto[] | null>(ADMIN_STATE.workflows.definitions) ?? null;
  const audiences = useStateValue<AudienceOption[]>(ADMIN_STATE.workflows.audiences) ?? [];
  const audienceProblem =
    useStateValue<string | null>(ADMIN_STATE.workflows.audienceProblem) ?? null;
  const error = useStateValue<string | null>(ADMIN_STATE.workflows.error) ?? null;
  const errorCode = useStateValue<string | null>(ADMIN_STATE.workflows.errorCode) ?? null;
  const notice = useStateValue<WorkflowNotice | null>(ADMIN_STATE.workflows.notice) ?? null;
  const verdict = useStateValue<DraftVerdict | null>(ADMIN_STATE.workflows.verdict) ?? null;
  const selectedDefinitionId =
    useStateValue<string | null>(ADMIN_STATE.workflows.selectedDefinitionId) ?? null;
  const startedRunId = useStateValue<string | null>(ADMIN_STATE.workflows.startedRunId) ?? null;
  const aiProposal =
    useStateValue<GeneratedWorkflowDto | null>(ADMIN_STATE.workflows.aiProposal) ?? null;
  const aiError = useStateValue<string | null>(ADMIN_STATE.workflows.aiError) ?? null;
  const aiLoading = useStateValue<boolean>(ADMIN_STATE.workflows.aiLoading) ?? false;

  const [tab, setTab] = useState<"definitions" | "runs">("definitions");
  const [draft, setDraft] = useState<DraftDocument | null>(null);
  const [draftReadOnly, setDraftReadOnly] = useState(false);
  const [selectedStep, setSelectedStep] = useState<number | null>(null);
  const [revision, setRevision] = useState(0);
  const [validating, setValidating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [runToOpen, setRunToOpen] = useState<string | null>(null);
  const [runTo, setRunTo] = useState("");
  const [runUser, setRunUser] = useState("");

  // Inline validation: every draft change is judged by the server's publish gate, tagged with the revision it saw.
  useEffect(() => {
    if (!draft || draftReadOnly) {
      setValidating(false);
      return;
    }
    const judged = revision;
    let cancelled = false;
    setValidating(true);
    const timer = setTimeout(() => {
      void executeRef
        .current({
          action: "validateWorkflowDraft",
          params: { document: serializeDocument(draft), revision: judged },
        })
        .catch(() => undefined)
        .finally(() => {
          if (!cancelled) setValidating(false);
        });
    }, 350);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [draft, draftReadOnly, revision]);

  useEffect(() => {
    if (!startedRunId) return;
    setRunToOpen(startedRunId);
    setTab("runs");
    set(ADMIN_STATE.workflows.startedRunId, null);
  }, [startedRunId, set]);

  const changeDraft = (next: DraftDocument) => {
    setDraft(next);
    setRevision((current) => current + 1);
  };

  const openEditor = (definition: WorkflowDocumentDto) => {
    if (definition.source !== null) {
      // A compiled document is never opened as an editable draft: its owner is the state machine, not this form.
      set(ADMIN_STATE.workflows.error, labels.compiledFamilyError);
      set(ADMIN_STATE.workflows.errorCode, "WORKFLOW_COMPILED_FAMILY");
      return;
    }
    setDraft(documentFromDefinition(definition.document));
    setDraftReadOnly(false);
    set(ADMIN_STATE.workflows.selectedDefinitionId, definition.id);
    setSelectedStep(null);
    set(ADMIN_STATE.workflows.verdict, null);
    setRevision((current) => current + 1);
    set(ADMIN_STATE.workflows.notice, null);
  };

  const viewDefinition = (definition: WorkflowDocumentDto) => {
    setDraft(documentFromDefinition(definition.document));
    setDraftReadOnly(true);
    set(ADMIN_STATE.workflows.selectedDefinitionId, definition.id);
    setSelectedStep(null);
    set(ADMIN_STATE.workflows.verdict, null);
    set(ADMIN_STATE.workflows.notice, null);
  };

  const newFlow = () => {
    setDraft(emptyDocument());
    setDraftReadOnly(false);
    set(ADMIN_STATE.workflows.selectedDefinitionId, null);
    setSelectedStep(null);
    set(ADMIN_STATE.workflows.verdict, null);
    setRevision((current) => current + 1);
    set(ADMIN_STATE.workflows.notice, { kind: "newDraft" } satisfies WorkflowNotice);
  };

  const save = async (publish: boolean) => {
    if (!draft || draftReadOnly) return;
    setSaving(true);
    try {
      await executeRef.current({
        action: "createWorkflowDraft",
        params: { document: serializeDocument(draft), ...(publish ? { publish: true } : {}) },
      });
    } finally {
      setSaving(false);
    }
  };

  const publishRow = async (definition: WorkflowDocumentDto) => {
    if (definition.source !== null) {
      // The server refuses this too; the panel does not present what can only fail.
      set(ADMIN_STATE.workflows.error, labels.compiledFamilyError);
      set(ADMIN_STATE.workflows.errorCode, "WORKFLOW_COMPILED_FAMILY");
      return;
    }
    await executeRef.current({
      action: "publishWorkflowDocument",
      params: { id: definition.id },
    });
  };

  const copyAsWorkflow = async (definition: WorkflowDocumentDto, name: string) => {
    await executeRef.current({
      action: "createWorkflowDraft",
      params: {
        document: { ...(definition.document as Record<string, unknown>), name },
      },
    });
  };

  const generateProposal = async (prompt: string) => {
    const trimmed = prompt.trim();
    if (!trimmed) return;
    await executeRef.current({
      action: "generateWorkflowProposal",
      params: {
        prompt: trimmed,
        ...(draft ? { base: serializeDocument(draft) } : {}),
      },
    });
  };

  const applyProposal = () => {
    if (!aiProposal) return;
    setDraft(documentFromDefinition(aiProposal.proposal.document));
    setDraftReadOnly(false);
    set(ADMIN_STATE.workflows.selectedDefinitionId, null);
    setSelectedStep(null);
    set(ADMIN_STATE.workflows.verdict, null);
    setRevision((current) => current + 1);
    set(ADMIN_STATE.workflows.notice, { kind: "newDraft" } satisfies WorkflowNotice);
    set(ADMIN_STATE.workflows.aiProposal, null);
  };

  const fixIssues = () => {
    if (!draft || !verdict || verdict.valid) return;
    void generateProposal(
      fillWorkflowLabel(labels.aiFixIssuesPromptTemplate, {
        issues: verdict.issues
          .map((issue) => `${issue.path ? `${issue.path}: ` : ""}${issue.message}`)
          .join("\n"),
      }),
    );
  };

  const selectedDefinition =
    definitions?.find((definition) => definition.id === selectedDefinitionId) ?? null;
  const selectedNeedsUserId = selectedDefinition
    ? documentNeedsUserId(selectedDefinition.document)
    : false;
  // `POST /runs` starts the latest published version by name, so name the version the button will actually run.
  const latestPublished = selectedDefinition
    ? ((definitions ?? [])
        .filter(
          (definition) =>
            definition.name === selectedDefinition.name && definition.status === "published",
        )
        .sort((left, right) => right.version - left.version)[0] ?? null)
    : null;
  const runsOlderVersion =
    selectedDefinition !== null &&
    latestPublished !== null &&
    latestPublished.id !== selectedDefinition.id;

  const startRun = async () => {
    if (!selectedDefinition || !runTo.trim()) return;
    await executeRef.current({
      action: "startWorkflowRun",
      params: {
        name: selectedDefinition.name,
        to: runTo.trim(),
        ...(runUser.trim() ? { userId: runUser.trim() } : {}),
      },
    });
  };

  const noticeText = (() => {
    if (!notice) return null;
    switch (notice.kind) {
      case "newDraft":
        return labels.newDraftNotice;
      case "savedDraft":
        return fillWorkflowLabel(labels.savedDraftNoticeTemplate, { version: notice.version });
      case "savedPublished":
        return fillWorkflowLabel(labels.savedPublishedNoticeTemplate, {
          version: notice.version,
        });
      case "published":
        return fillWorkflowLabel(labels.publishedNoticeTemplate, {
          name: notice.name,
          version: notice.version,
        });
      case "runStarted":
        return fillWorkflowLabel(labels.runStartedNoticeTemplate, {
          runId: notice.runId,
          status: notice.status,
        });
      case "runFailed":
        return fillWorkflowLabel(labels.runFailedNoticeTemplate, {
          runId: notice.runId,
          error: notice.error ?? labels.noErrorRecordedLabel,
        });
    }
  })();

  const readOnlyNotice =
    draftReadOnly && selectedDefinition
      ? selectedDefinition.source
        ? fillWorkflowLabel(labels.compiledEditHintTemplate, {
            stateMachine: selectedDefinition.source.stateMachine,
            version: selectedDefinition.source.stateMachineVersion,
            event: selectedDefinition.source.event,
          })
        : labels.manualViewHint
      : null;

  // Error sentences are layout-owned; the server's English is shown only for codes the panel does not know.
  const errorText = (() => {
    if (!error) return null;
    if (errorCode === "WORKFLOW_COMPILED_FAMILY") return labels.compiledFamilyError;
    if (errorCode === "WORKFLOW_HAND_AUTHORED_FAMILY") return labels.handAuthoredFamilyError;
    return error;
  })();

  return (
    <section className="space-y-5">
      <header>
        <h1 className="text-lg font-semibold">{labels.title}</h1>
        {labels.description ? (
          <p className="text-sm text-muted-foreground">{labels.description}</p>
        ) : null}
      </header>

      <nav className="flex gap-3 border-b border-border text-sm">
        <button
          type="button"
          className={`pb-1 ${tab === "definitions" ? "border-b-2 border-foreground font-medium" : "text-muted-foreground"}`}
          onClick={() => setTab("definitions")}
        >
          {labels.definitionsTabLabel}
        </button>
        <button
          type="button"
          className={`pb-1 ${tab === "runs" ? "border-b-2 border-foreground font-medium" : "text-muted-foreground"}`}
          onClick={() => setTab("runs")}
        >
          {labels.runHistoryTabLabel}
        </button>
      </nav>

      {errorText ? <p className="text-sm text-destructive">{errorText}</p> : null}
      {noticeText ? <p className="text-sm text-muted-foreground">{noticeText}</p> : null}
      {audienceProblem ? (
        <p className="text-xs text-muted-foreground">
          {fillWorkflowLabel(labels.audienceLoadProblemTemplate, { error: audienceProblem })}
        </p>
      ) : null}

      {tab === "runs" ? (
        <RunHistory definitions={definitions ?? []} openRunId={runToOpen} labels={labels} />
      ) : draft ? (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <p className="text-xs text-muted-foreground">
              {selectedDefinition
                ? fillWorkflowLabel(labels.editingDefinitionTemplate, {
                    name: selectedDefinition.name,
                    version: selectedDefinition.version,
                  })
                : labels.editingNewDraftLabel}
            </p>
            <button
              type="button"
              className="text-xs underline"
              onClick={() => {
                setDraft(null);
                setDraftReadOnly(false);
                setSelectedStep(null);
                set(ADMIN_STATE.workflows.verdict, null);
              }}
            >
              {labels.closeEditorLabel}
            </button>
          </div>
          <WorkflowBuilder
            capabilities={capabilities}
            draft={draft}
            selectedStep={selectedStep}
            verdict={verdict}
            revision={revision}
            validating={validating}
            audiences={audiences}
            saving={saving}
            labels={labels}
            allLabels={labels}
            onDraftChange={changeDraft}
            onSelectStep={setSelectedStep}
            onValidateNow={() => {
              setValidating(true);
              set(ADMIN_STATE.workflows.error, null);
              set(ADMIN_STATE.workflows.errorCode, null);
              set(ADMIN_STATE.workflows.verdict, null);
              setRevision((current) => current + 1);
            }}
            onSave={(publish) => void save(publish)}
            onAiFix={verdict && !verdict.valid ? fixIssues : null}
            validationError={error}
            readOnly={draftReadOnly}
            readOnlyNotice={readOnlyNotice}
          />
          {!draftReadOnly ? (
            <WorkflowAiPanel
              labels={labels}
              proposal={aiProposal}
              error={aiError}
              loading={aiLoading}
              hasDraft
              onGenerate={(prompt) => {
                void generateProposal(prompt);
              }}
              onApply={applyProposal}
            />
          ) : null}
        </div>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="rounded border border-border px-3 py-1 text-sm"
              onClick={newFlow}
            >
              {labels.newWorkflowLabel}
            </button>
          </div>

          <WorkflowAiPanel
            labels={labels}
            proposal={aiProposal}
            error={aiError}
            loading={aiLoading}
            hasDraft={draft !== null}
            onGenerate={(prompt) => {
              void generateProposal(prompt);
            }}
            onApply={applyProposal}
          />

          {definitions === null ? (
            <p className="text-sm text-muted-foreground">{labels.loadingDefinitionsLabel}</p>
          ) : definitions.length === 0 ? (
            <p className="text-sm text-muted-foreground">{labels.emptyDefinitionsLabel}</p>
          ) : (
            <WorkflowDocumentsList
              documents={definitions}
              labels={labels}
              onOpen={openEditor}
              onView={viewDefinition}
              onPublish={(definition) => void publishRow(definition)}
              onCopy={(definition, name) => void copyAsWorkflow(definition, name)}
              onRefresh={() => {
                void executeRef.current({ action: "refreshWorkflowDocuments" });
              }}
            />
          )}

          {selectedDefinition ? (
            <article className="space-y-2 rounded border border-border p-3">
              <header className="flex flex-wrap items-baseline gap-2">
                <h2 className="text-base font-semibold">{selectedDefinition.name}</h2>
                <span className="text-sm text-muted-foreground">
                  {fillWorkflowLabel(labels.versionLabelTemplate, {
                    version: selectedDefinition.version,
                  })}
                </span>
                <span
                  className={`text-sm ${STATUS_TONE_CLASS[documentStatusTone(selectedDefinition.status)]}`}
                >
                  {selectedDefinition.status}
                </span>
                {selectedDefinition.source ? (
                  <span className="text-xs text-muted-foreground">
                    {fillWorkflowLabel(labels.compiledSourceTemplate, {
                      stateMachine: selectedDefinition.source.stateMachine,
                      version: selectedDefinition.source.stateMachineVersion,
                      event: selectedDefinition.source.event,
                    })}
                  </span>
                ) : null}
              </header>
              {!selectedDefinition.source ? (
                <>
                  <p className="text-xs text-muted-foreground">
                    {labels.triggerLabel}{" "}
                    <code>
                      {(() => {
                        const trigger = selectedDefinition.document.trigger;
                        return typeof trigger === "object" &&
                          trigger !== null &&
                          typeof (trigger as { event?: unknown }).event === "string"
                          ? (trigger as { event: string }).event
                          : labels.noTriggerLabel;
                      })()}
                    </code>
                  </p>
                  <div className="flex flex-wrap items-end gap-2">
                    <label className="text-xs">
                      <span className="block text-muted-foreground">{labels.runToLabel}</span>
                      <input
                        className="rounded border border-border px-2 py-1 text-sm"
                        value={runTo}
                        onChange={(event) => setRunTo(event.target.value)}
                        placeholder={labels.runToPlaceholder}
                      />
                    </label>
                    <label className="text-xs">
                      <span className="block text-muted-foreground">
                        {selectedNeedsUserId
                          ? labels.runUserIdRequiredLabel
                          : labels.runUserIdOptionalLabel}
                      </span>
                      <input
                        className="rounded border border-border px-2 py-1 text-sm"
                        value={runUser}
                        onChange={(event) => setRunUser(event.target.value)}
                      />
                    </label>
                    <button
                      type="button"
                      className="rounded border border-border px-3 py-1 text-sm"
                      disabled={
                        selectedDefinition.status !== "published" ||
                        !runTo.trim() ||
                        (selectedNeedsUserId && !runUser.trim())
                      }
                      onClick={() => void startRun()}
                    >
                      {runsOlderVersion
                        ? fillWorkflowLabel(labels.startLatestPublishedTemplate, {
                            version: latestPublished?.version ?? "",
                          })
                        : labels.startRunLabel}
                    </button>
                    {selectedDefinition.status !== "published" ? (
                      <span className="text-xs text-muted-foreground">
                        {labels.startRequiresPublishedLabel}
                      </span>
                    ) : selectedNeedsUserId && !runUser.trim() ? (
                      <span className="text-xs text-muted-foreground">
                        {labels.startUserIdRequiredHint}
                      </span>
                    ) : runsOlderVersion ? (
                      <span className="text-xs text-muted-foreground">
                        {fillWorkflowLabel(labels.startLatestPublishedHintTemplate, {
                          version: latestPublished?.version ?? "",
                        })}
                      </span>
                    ) : null}
                  </div>
                </>
              ) : null}
            </article>
          ) : null}
        </div>
      )}
    </section>
  );
}
