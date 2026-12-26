import { useActions, useStateStore, useStateValue } from "@json-render/react";
import type { GeneratedWorkflowDto } from "@noname/contracts/ai";
import { WORKFLOW_STARTER_TEMPLATES } from "@noname/contracts/workflow-templates";
import {
  WORKFLOW_DISPLAY_NAME_MAX,
  type WorkflowCapabilitiesDto,
  type WorkflowDto,
  workflowDisplayNameSchema,
} from "@noname/contracts/workflows";
import { useEffect, useMemo, useRef, useState } from "react";
import { useAdminSession } from "../../../auth/admin-access";
import type { WorkflowNotice } from "../../../core/actions/workflows";
import { ADMIN_STATE } from "../../../core/admin-state";
import type { ComponentCtx } from "../../../core/components/types";
import {
  workflowAuthoringGate,
  workflowEditorAffordances,
  workflowHistoryAffordances,
} from "../../../core/workflows/authoring";
import { draftOf, liveOf, newestVersion, workflowStatus } from "../../../core/workflows/grouping";
import {
  type AudienceOption,
  type DraftDocument,
  type DraftVerdict,
  documentFromDefinition,
  documentNeedsUserId,
  emptyDocument,
  serializeDocument,
  setDraftName,
} from "../../../core/workflows/model";
import { saveDraftCommand } from "../../../core/workflows/save-command";
import { navigateApp } from "../../../platform/app-navigation";
import { RunHistory } from "./RunHistory";
import { WorkflowAiPanel } from "./WorkflowAiPanel";
import { WorkflowBuilder } from "./WorkflowBuilder";
import { HistoryTab } from "./WorkflowHistory";
import { fillWorkflowLabel, type WorkflowsAdminLabels } from "./workflows-admin-labels";

/**
 * The dedicated workflow editor page (`/admin/workflows/:workflowId`; U1/E1/V1/S1).
 *
 * The page is addressed by the immutable workflow id only. Its header is single-purpose: the display name (editable,
 * in the draft), the status, Save draft, Publish, and the Editor / Version history tabs. Save updates the one working
 * draft in place; Publish freezes it as the next numbered version. A generated workflow opens read-only with a Copy.
 */
export function WorkflowEditorAdmin({
  props: labels,
}: Readonly<ComponentCtx<WorkflowsAdminLabels>>) {
  const { execute } = useActions();
  const executeRef = useRef(execute);
  executeRef.current = execute;
  const { set, get } = useStateStore();
  const { session: adminSession } = useAdminSession();
  const authoring = workflowAuthoringGate(adminSession?.permissions ?? []);

  const workflow = useStateValue<WorkflowDto | null>(ADMIN_STATE.workflows.current) ?? null;
  const workflows = useStateValue<WorkflowDto[] | null>(ADMIN_STATE.workflows.workflows) ?? null;
  const loading = useStateValue<boolean>(ADMIN_STATE.workflows.currentLoading) ?? false;
  const error = useStateValue<string | null>(ADMIN_STATE.workflows.error) ?? null;
  const errorCode = useStateValue<string | null>(ADMIN_STATE.workflows.errorCode) ?? null;
  const notice = useStateValue<WorkflowNotice | null>(ADMIN_STATE.workflows.notice) ?? null;
  const verdict = useStateValue<DraftVerdict | null>(ADMIN_STATE.workflows.verdict) ?? null;
  const audiences = useStateValue<AudienceOption[]>(ADMIN_STATE.workflows.audiences) ?? [];
  const capabilities =
    useStateValue<WorkflowCapabilitiesDto | null>(ADMIN_STATE.workflows.capabilities) ?? null;
  const startedRunId = useStateValue<string | null>(ADMIN_STATE.workflows.startedRunId) ?? null;
  const createdWorkflowId =
    useStateValue<string | null>(ADMIN_STATE.workflows.createdWorkflowId) ?? null;
  const aiProposal =
    useStateValue<GeneratedWorkflowDto | null>(ADMIN_STATE.workflows.aiProposal) ?? null;
  const aiError = useStateValue<string | null>(ADMIN_STATE.workflows.aiError) ?? null;
  const aiLoading = useStateValue<boolean>(ADMIN_STATE.workflows.aiLoading) ?? false;

  // The route parameter: `/admin/workflows/:workflowId` (or `/new`).
  const pathname = typeof window === "undefined" ? "" : window.location.pathname;
  const workflowId = useMemo(() => {
    const match = /^\/admin\/workflows\/([^/]+)$/.exec(pathname);
    return match ? decodeURIComponent(match[1] ?? "") : "";
  }, [pathname]);
  const isNew = workflowId === "new";

  const [draft, setDraft] = useState<DraftDocument | null>(null);
  const [selectedStep, setSelectedStep] = useState<number | null>(null);
  const [revision, setRevision] = useState(0);
  const [validating, setValidating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [tab, setTab] = useState<"editor" | "history">("editor");
  const [runTo, setRunTo] = useState("");
  const [runUser, setRunUser] = useState("");
  const [copyName, setCopyName] = useState("");
  const [aiOpen, setAiOpen] = useState(false);
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const renameRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (renaming) renameRef.current?.focus();
  }, [renaming]);

  useEffect(() => {
    if (!workflowId || isNew) return;
    void executeRef.current({ action: "loadWorkflowCurrent", params: { workflowId } });
  }, [workflowId, isNew]);

  // Copy actions create a new workflow id; open that new workflow's page (same hand-off the list page uses).
  useEffect(() => {
    if (!createdWorkflowId || createdWorkflowId === workflowId) return;
    set(ADMIN_STATE.workflows.createdWorkflowId, null);
    navigateApp(`/admin/workflows/${createdWorkflowId}`);
  }, [createdWorkflowId, workflowId, set]);

  // Load the workflow's working draft (or its newest version when it has none) into the editor.
  useEffect(() => {
    if (!workflow || workflow.id !== workflowId || loadedFor === workflow.id) return;
    const source = draftOf(workflow) ?? liveOf(workflow) ?? newestVersion(workflow);
    if (!source) return;
    setDraft(documentFromDefinition(source.document));
    setSelectedStep(null);
    setLoadedFor(workflow.id);
    setRevision((current) => current + 1);
    setCopyName(`${workflow.name} copy`);
  }, [workflow, workflowId, loadedFor]);

  // A new workflow page starts from a blank draft (name from the route state if any).
  useEffect(() => {
    if (!isNew) return;
    setDraft(emptyDocument());
    setLoadedFor("new");
    setRevision((current) => current + 1);
  }, [isNew]);

  useEffect(() => {
    if (!draft || !workflow || workflow.source !== null) {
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
          params: {
            document: serializeDocument(draft),
            revision: judged,
            ...(isNew ? {} : { workflowId }),
          },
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
  }, [draft, revision, workflow, workflowId, isNew]);

  useEffect(() => {
    if (!startedRunId) return;
    setTab("history");
    set(ADMIN_STATE.workflows.startedRunId, null);
  }, [startedRunId, set]);

  const changeDraft = (next: DraftDocument) => {
    setDraft(next);
    setRevision((current) => current + 1);
  };

  const generatedReadOnly = workflow !== null && workflow.source !== null;
  const affordances = workflowEditorAffordances(authoring, generatedReadOnly);
  const historyActions = workflowHistoryAffordances(affordances);
  // Editing/saving needs `workflows:draft`; publish/start stay independent on `runtime:define`; AI needs both.
  const readOnly = !affordances.canEditDraft;

  const save = async (publish: boolean) => {
    if (!draft || !workflow) return;
    setSaving(true);
    try {
      if (publish && !affordances.canSaveDraft) {
        // A runtime:define session without workflows:draft may publish the stored draft, but must not save first (the
        // save route would refuse it). Publish is independent of editing (review P2).
        await executeRef.current({
          action: "publishWorkflow",
          params: { workflowId: workflow.id },
        });
        return;
      }
      // saveDraftCommand stops before publishing when the save was refused (a failed save must never freeze the older
      // stored draft and report success — S1).
      await saveDraftCommand(
        (binding) => executeRef.current(binding),
        (path) => get(path),
        workflow.id,
        serializeDocument(draft),
        publish,
      );
    } finally {
      setSaving(false);
    }
  };

  const startRun = async () => {
    if (!workflowId || !runTo.trim()) return;
    await executeRef.current({
      action: "startWorkflowRun",
      params: {
        workflowId,
        to: runTo.trim(),
        ...(runUser.trim() ? { userId: runUser.trim() } : {}),
      },
    });
  };

  const noticeText = (() => {
    if (!notice) return null;
    switch (notice.kind) {
      case "savedDraft":
        return labels.draftSavedNotice;
      case "published":
        return fillWorkflowLabel(labels.publishedNoticeTemplate, {
          name: notice.name,
          version: notice.version,
        });
      case "retired":
        return fillWorkflowLabel(labels.historyRetiredNoticeTemplate, { version: notice.version });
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

  const errorText =
    errorCode === "WORKFLOW_COMPILED_FAMILY"
      ? labels.compiledFamilyError
      : errorCode === "WORKFLOW_HAND_AUTHORED_FAMILY"
        ? labels.handAuthoredFamilyError
        : error;

  if (!isNew && !workflow && !loading) {
    return (
      <section className="space-y-3">
        <BackLink labels={labels} />
        <p className="text-sm text-muted-foreground">{labels.workflowNotFoundLabel}</p>
      </section>
    );
  }

  if (!isNew && !workflow) {
    return (
      <section className="space-y-3">
        <BackLink labels={labels} />
        <p className="text-sm text-muted-foreground">{labels.loadingWorkflowLabel}</p>
      </section>
    );
  }

  if (isNew) {
    return <NewWorkflowPage labels={labels} />;
  }

  const summary = workflow ? workflowStatus(workflow) : null;
  const needsUserId = draft ? documentNeedsUserId(serializeDocument(draft)) : false;
  const live = workflow ? liveOf(workflow) : null;

  return (
    <section className="space-y-4">
      <BackLink labels={labels} />
      <header className="flex flex-wrap items-center gap-3">
        {renaming && draft && !readOnly ? (
          <input
            ref={renameRef}
            // E1: the header is the one place the name is edited (click-to-rename), not a field buried in the body.
            className="rounded border border-border px-2 py-1 text-lg font-semibold"
            aria-label={labels.workflowNameLabel}
            value={draft.name}
            maxLength={WORKFLOW_DISPLAY_NAME_MAX}
            onChange={(event) => changeDraft(setDraftName(draft, event.target.value))}
            onBlur={() => setRenaming(false)}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === "Escape") {
                setRenaming(false);
                if (event.key === "Escape" && workflow) {
                  // Discard the edit: reload the stored document (the working draft, or the live version without one).
                  const source = draftOf(workflow) ?? liveOf(workflow) ?? newestVersion(workflow);
                  if (source) setDraft(documentFromDefinition(source.document));
                  setRevision((current) => current + 1);
                }
              }
            }}
          />
        ) : (
          <h1 className="text-lg font-semibold">
            {readOnly ? (
              workflow?.name
            ) : (
              <button
                type="button"
                className="text-left"
                title={labels.workflowNameLabel}
                onClick={() => setRenaming(true)}
              >
                {draft?.name || workflow?.name}
              </button>
            )}
          </h1>
        )}
        {summary ? (
          <span className="text-xs text-muted-foreground">
            {summary.liveVersion !== null
              ? fillWorkflowLabel(labels.editorLiveTemplate, { version: summary.liveVersion })
              : labels.draftOnlyLabel}
            {summary.liveVersion !== null && summary.draftVersion !== null
              ? ` \u00b7 ${fillWorkflowLabel(labels.editorDraftTemplate, { version: summary.draftVersion })}`
              : ""}
          </span>
        ) : null}
        <span className="ml-auto flex flex-wrap items-center gap-2">
          {workflow && !generatedReadOnly ? (
            <>
              {affordances.canShowAi && !aiOpen ? (
                <button
                  type="button"
                  className="rounded border border-border px-3 py-1 text-sm"
                  onClick={() => setAiOpen(true)}
                >
                  {labels.aiButtonLabel}
                </button>
              ) : null}
              {affordances.canSaveDraft ? (
                <button
                  type="button"
                  className="rounded border border-border px-3 py-1 text-sm"
                  disabled={saving}
                  onClick={() => void save(false)}
                >
                  {saving ? labels.savingDraftLabel : labels.saveDraftButtonLabel}
                </button>
              ) : null}
              {affordances.canPublish ? (
                <button
                  type="button"
                  className="rounded border border-border px-3 py-1 text-sm"
                  disabled={saving || verdict === null || !verdict.valid}
                  onClick={() => void save(true)}
                >
                  {saving ? labels.publishingWorkflowLabel : labels.publishButtonLabel}
                </button>
              ) : null}
            </>
          ) : null}
        </span>
      </header>

      {generatedReadOnly ? (
        <p className="rounded border border-border bg-muted/30 p-2 text-xs text-muted-foreground">
          {labels.workflowReadOnlyGeneratedLabel}
        </p>
      ) : null}

      {errorText ? <p className="text-sm text-destructive">{errorText}</p> : null}
      {noticeText ? <p className="text-sm text-muted-foreground">{noticeText}</p> : null}

      <nav className="flex gap-3 border-b border-border text-sm">
        <button
          type="button"
          className={`pb-1 ${tab === "editor" ? "border-b-2 border-foreground font-medium" : "text-muted-foreground"}`}
          onClick={() => setTab("editor")}
        >
          {labels.editorTabLabel}
        </button>
        <button
          type="button"
          className={`pb-1 ${tab === "history" ? "border-b-2 border-foreground font-medium" : "text-muted-foreground"}`}
          onClick={() => setTab("history")}
        >
          {labels.historyTabLabel}
        </button>
      </nav>

      {tab === "history" && workflow ? (
        <HistoryTab
          workflow={workflow}
          labels={labels}
          canEditDraft={historyActions.canRestore}
          canCopyAsWorkflow={historyActions.canCopy}
          canPublish={historyActions.canRetire}
          onUseDraft={(document) => {
            setDraft(documentFromDefinition(document));
            setSelectedStep(null);
            setRevision((current) => current + 1);
            setTab("editor");
          }}
        />
      ) : (
        <div className="space-y-4">
          {!readOnly ? (
            <div className="grid gap-2 sm:grid-cols-2">
              <label className="text-sm">
                <span className="block text-muted-foreground">{labels.triggerEventLabel}</span>
                <input
                  className="w-full rounded border border-border px-2 py-1 font-mono text-sm"
                  value={draft?.trigger.event ?? ""}
                  placeholder={labels.triggerEventPlaceholder}
                  onChange={(event) => {
                    if (draft) changeDraft({ ...draft, trigger: { event: event.target.value } });
                  }}
                />
              </label>
              <label className="text-sm">
                <span className="block text-muted-foreground">{labels.descriptionLabel}</span>
                <input
                  className="w-full rounded border border-border px-2 py-1 text-sm"
                  value={draft?.description ?? ""}
                  onChange={(event) => {
                    if (draft) changeDraft({ ...draft, description: event.target.value });
                  }}
                />
              </label>
            </div>
          ) : null}
          <p className="text-xs text-muted-foreground">{labels.duplicateNameHint}</p>

          {/* The builder reads step legality from the manifest, so it mounts only once capabilities have arrived.
              Mounting earlier meant a switch/foreach node first got a connectable handle and lost it a moment later,
              which left the canvas with no edges on a direct page load until the user switched views. */}
          {draft && capabilities ? (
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
              onValidateNow={() => setRevision((current) => current + 1)}
              onSave={(publish) => void save(publish)}
              readOnly={readOnly}
              readOnlyNotice={generatedReadOnly ? labels.workflowReadOnlyGeneratedLabel : null}
            />
          ) : (
            <p className="text-sm text-muted-foreground">{labels.loadingWorkflowLabel}</p>
          )}

          {workflow && live && (affordances.canShowRunHistory || affordances.canShowStartRun) ? (
            <details className="rounded border border-border p-2 text-xs">
              <summary className="cursor-pointer font-medium">{labels.runHistoryTitle}</summary>
              {affordances.canShowStartRun ? (
                <div className="mt-2 flex flex-wrap items-end gap-2">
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
                      {needsUserId ? labels.runUserIdRequiredLabel : labels.runUserIdOptionalLabel}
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
                    disabled={!runTo.trim() || (needsUserId && !runUser.trim())}
                    onClick={() => void startRun()}
                  >
                    {labels.startRunLabel}
                  </button>
                </div>
              ) : null}
              {affordances.canShowRunHistory ? (
                <RunHistory
                  workflows={
                    workflows?.some((entry) => entry.id === workflow.id)
                      ? workflows
                      : [workflow, ...(workflows ?? [])]
                  }
                  openRunId={startedRunId}
                  canManageRuns={affordances.canManageRuns}
                  labels={labels}
                />
              ) : null}
            </details>
          ) : null}

          {aiOpen && affordances.canShowAi ? (
            <WorkflowAiPanel
              labels={labels}
              proposal={aiProposal}
              error={aiError}
              loading={aiLoading}
              hasDraft
              onGenerate={(prompt) => {
                void executeRef.current({
                  action: "generateWorkflowProposal",
                  params: {
                    prompt,
                    ...(draft ? { base: serializeDocument(draft) } : {}),
                  },
                });
              }}
              onApply={() => {
                if (!aiProposal || !affordances.canEditDraft) return;
                setDraft(documentFromDefinition(aiProposal.proposal.document));
                setSelectedStep(null);
                setRevision((current) => current + 1);
                setAiOpen(false);
                set(ADMIN_STATE.workflows.aiProposal, null);
              }}
            />
          ) : null}

          {workflow && affordances.canCopyAsWorkflow ? (
            <div className="flex flex-wrap items-end gap-2 text-xs">
              <label className="text-xs">
                <span className="block text-muted-foreground">
                  {readOnly ? labels.copyNameLabel : labels.workflowNameLabel}
                </span>
                <input
                  className="rounded border border-border px-2 py-1 text-sm"
                  value={copyName}
                  onChange={(event) => setCopyName(event.target.value)}
                />
              </label>
              <button
                type="button"
                className="rounded border border-border px-3 py-1 text-sm"
                disabled={!workflowDisplayNameSchema.safeParse(copyName).success}
                onClick={() => {
                  const source = newestVersion(workflow);
                  if (source) {
                    void executeRef.current({
                      action: "createWorkflow",
                      params: { document: { ...source.document, name: copyName.trim() } },
                    });
                  }
                }}
              >
                {labels.copyWorkflowButtonLabel}
              </button>
            </div>
          ) : null}
        </div>
      )}
    </section>
  );
}

function BackLink({ labels }: { labels: WorkflowsAdminLabels }) {
  return (
    <button
      type="button"
      className="text-sm underline"
      onClick={() => navigateApp("/admin/workflows")}
    >
      {labels.backToWorkflowsLabel}
    </button>
  );
}

/**
 * `/admin/workflows/new` — the C1 template gallery: Blank workflow, three starter templates, or an AI proposal.
 * Everything is ordinary hand-editable content created as a new workflow id.
 */
function NewWorkflowPage({ labels }: { labels: WorkflowsAdminLabels }) {
  const { execute } = useActions();
  const executeRef = useRef(execute);
  executeRef.current = execute;
  const { set, get } = useStateStore();
  const { session: adminSession } = useAdminSession();
  const authoring = workflowAuthoringGate(adminSession?.permissions ?? []);
  const newWorkflowAffordances = workflowEditorAffordances(authoring, false);
  const aiProposal =
    useStateValue<GeneratedWorkflowDto | null>(ADMIN_STATE.workflows.aiProposal) ?? null;
  const aiError = useStateValue<string | null>(ADMIN_STATE.workflows.aiError) ?? null;
  const aiLoading = useStateValue<boolean>(ADMIN_STATE.workflows.aiLoading) ?? false;
  const [name, setName] = useState(labels.workflowNamePlaceholder);
  const [templateId, setTemplateId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [aiPrompt, setAiPrompt] = useState("");

  const templates = useStarterTemplates(labels);

  // C1 "Generate with AI" is a card on this page, not a panel that only exists inside an already-created workflow.
  // A proposal left over from another page is not this page's proposal: start the card clean.
  useEffect(() => {
    set(ADMIN_STATE.workflows.aiProposal, null);
    set(ADMIN_STATE.workflows.aiError, null);
  }, [set]);

  const create = async (document: Record<string, unknown>) => {
    setCreating(true);
    setProblem(null);
    try {
      await executeRef.current({ action: "createWorkflow", params: { document } });
      // The action reports a refusal in state (it never throws). A refused create stays on this page and says why.
      const failure = get(ADMIN_STATE.workflows.error);
      if (failure) {
        setProblem(typeof failure === "string" ? failure : String(failure));
        return;
      }
      navigateApp("/admin/workflows");
    } finally {
      setCreating(false);
    }
  };

  return (
    <section className="space-y-4">
      <BackLink labels={labels} />
      <header>
        <h1 className="text-lg font-semibold">{labels.newWorkflowTitle}</h1>
        <p className="text-sm text-muted-foreground">{labels.newWorkflowDescription}</p>
      </header>

      <label className="block text-sm">
        <span className="block text-muted-foreground">{labels.workflowNameLabel}</span>
        <input
          className="w-full max-w-md rounded border border-border px-2 py-1 text-sm"
          value={name}
          maxLength={WORKFLOW_DISPLAY_NAME_MAX}
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      {!workflowDisplayNameSchema.safeParse(name).success ? (
        <p className="text-xs text-destructive">{labels.nameInvalidLabel}</p>
      ) : null}
      <p className="text-xs text-muted-foreground">{labels.duplicateNameHint}</p>

      <div className="grid gap-2 sm:grid-cols-3">
        <button
          type="button"
          className="rounded border border-border p-3 text-left text-sm"
          disabled={creating || !authoring.canDraft}
          onClick={() => {
            void create({ ...emptyDocument(), name: name.trim() });
          }}
        >
          <span className="block font-medium">{labels.blankStartCardTitle}</span>
          <span className="block text-xs text-muted-foreground">{labels.blankStartCardHint}</span>
        </button>
      </div>

      <section>
        <h2 className="text-sm font-semibold">{labels.templateStartCardTitle}</h2>
        <p className="text-xs text-muted-foreground">{labels.templateStartCardHint}</p>
        <ul className="mt-2 grid gap-2 sm:grid-cols-3">
          {templates.map((template) => (
            <li key={template.id} className="rounded border border-border p-3 text-sm">
              <span className="block font-medium">{template.title}</span>
              <span className="block text-xs text-muted-foreground">{template.description}</span>
              <button
                type="button"
                className="mt-2 rounded border border-border px-2 py-1 text-xs"
                disabled={creating || !authoring.canDraft}
                onClick={() => setTemplateId(template.id)}
              >
                {labels.templateUseLabel}
              </button>
            </li>
          ))}
        </ul>
        {templateId ? (
          <div className="mt-2 text-xs">
            <button
              type="button"
              className="rounded border border-border px-2 py-1"
              disabled={creating || !authoring.canDraft}
              onClick={() => {
                const template = templates.find((entry) => entry.id === templateId);
                if (template) {
                  void create({ ...template.document, name: name.trim() });
                }
              }}
            >
              {labels.createWorkflowLabel}
            </button>
          </div>
        ) : null}
      </section>

      {newWorkflowAffordances.canShowAi ? (
        <section className="rounded border border-border p-3">
          <h2 className="text-sm font-semibold">{labels.aiStartCardTitle}</h2>
          <p className="text-xs text-muted-foreground">{labels.aiStartCardHint}</p>
          <label className="mt-2 block text-xs">
            <span className="block text-muted-foreground">{labels.aiPromptLabel}</span>
            <textarea
              className="mt-1 h-20 w-full rounded border border-border px-2 py-1 text-sm"
              value={aiPrompt}
              placeholder={labels.aiPromptPlaceholder}
              onChange={(event) => setAiPrompt(event.target.value)}
            />
          </label>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="rounded border border-border px-3 py-1 text-sm"
              disabled={
                aiLoading || !aiPrompt.trim() || !workflowDisplayNameSchema.safeParse(name).success
              }
              onClick={() => {
                void executeRef.current({
                  action: "generateWorkflowProposal",
                  params: { prompt: aiPrompt.trim() },
                });
              }}
            >
              {aiLoading ? labels.aiRegeneratingLabel : labels.aiGenerateLabel}
            </button>
            {aiError ? (
              <p className="text-xs text-destructive">
                {fillWorkflowLabel(labels.aiErrorTemplate, { error: aiError })}
              </p>
            ) : null}
          </div>
          {aiProposal ? (
            <div className="mt-2 rounded border border-border p-2 text-xs">
              <p className="text-muted-foreground">
                {fillWorkflowLabel(labels.aiProposalSummaryTemplate, {
                  steps: aiProposal.summary.steps,
                  event: aiProposal.summary.event,
                })}
              </p>
              {aiProposal.mode === "mock" ? (
                <p className="mt-1 text-amber-600">{labels.aiSampleLabel}</p>
              ) : null}
              <div className="mt-2">
                <button
                  type="button"
                  className="rounded border border-border px-3 py-1 text-sm"
                  disabled={creating || !authoring.canDraft || aiProposal.mode === "mock"}
                  onClick={() => {
                    set(ADMIN_STATE.workflows.aiProposal, null);
                    void create({ ...aiProposal.proposal.document, name: name.trim() });
                  }}
                >
                  {labels.createWorkflowLabel}
                </button>
              </div>
            </div>
          ) : null}
        </section>
      ) : null}

      {problem ? <p className="text-xs text-destructive">{problem}</p> : null}
    </section>
  );
}

interface StarterTemplate {
  id: string;
  title: string;
  description: string;
  document: Record<string, unknown>;
}

/**
 * The gallery cards come from the shared starter-template data; the visible copy is layout-owned (the labels), so a
 * tenant's labels stay the only place the operator reads sentences from.
 */
function useStarterTemplates(labels: WorkflowsAdminLabels): StarterTemplate[] {
  return useMemo(() => {
    const copy: Record<string, { title: string; description: string }> = {
      welcome: {
        title: labels.templateWelcomeName,
        description: labels.templateWelcomeDescription,
      },
      "abandoned-cart": {
        title: labels.templateCartName,
        description: labels.templateCartDescription,
      },
      "order-confirmation": {
        title: labels.templateOrderName,
        description: labels.templateOrderDescription,
      },
    };
    return WORKFLOW_STARTER_TEMPLATES.map((template) => ({
      id: template.id,
      title: copy[template.id]?.title ?? template.name,
      description: copy[template.id]?.description ?? template.description,
      document: { ...template.document, name: template.name, description: template.description },
    }));
  }, [labels]);
}
