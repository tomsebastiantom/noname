import { useActions, useStateStore, useStateValue } from "@json-render/react";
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
import { documentStatusTone } from "./runs";
import { WorkflowBuilder } from "./WorkflowBuilder";
import { fillWorkflowLabel, type WorkflowsAdminLabels } from "./workflows-admin-labels";

/**
 * The workflow admin surface (WORKFLOW-BUILD-SEQUENCE P4).
 *
 * A catalogue panel (`WorkflowsAdmin`) loaded from the layout seed: its `MountAction` loads capabilities, definitions
 * and audiences through catalog actions, every string is a flat prop, and every write goes through
 * `useActions().execute`. The step *authoring* rules live in `model.ts`, where they are testable without a DOM; the
 * server's own `POST /api/workflows/validate` is the only grammar.
 */

const TONE_CLASS = {
  ok: "text-emerald-600",
  warn: "text-amber-600",
  bad: "text-destructive",
  muted: "text-muted-foreground",
} as const;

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
  const notice = useStateValue<WorkflowNotice | null>(ADMIN_STATE.workflows.notice) ?? null;
  const verdict = useStateValue<DraftVerdict | null>(ADMIN_STATE.workflows.verdict) ?? null;
  const selectedDefinitionId =
    useStateValue<string | null>(ADMIN_STATE.workflows.selectedDefinitionId) ?? null;
  const startedRunId = useStateValue<string | null>(ADMIN_STATE.workflows.startedRunId) ?? null;

  const [tab, setTab] = useState<"definitions" | "runs">("definitions");
  const [draft, setDraft] = useState<DraftDocument | null>(null);
  const [selectedStep, setSelectedStep] = useState<number | null>(null);
  const [revision, setRevision] = useState(0);
  const [validating, setValidating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [runToOpen, setRunToOpen] = useState<string | null>(null);
  const [runTo, setRunTo] = useState("");
  const [runUser, setRunUser] = useState("");

  // Inline validation: every draft change is judged by the server's publish gate, tagged with the revision it saw.
  useEffect(() => {
    if (!draft) {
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
  }, [draft, revision]);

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
    setDraft(documentFromDefinition(definition.document));
    set(ADMIN_STATE.workflows.selectedDefinitionId, definition.id);
    setSelectedStep(null);
    set(ADMIN_STATE.workflows.verdict, null);
    setRevision((current) => current + 1);
    set(ADMIN_STATE.workflows.notice, null);
  };

  const newFlow = () => {
    setDraft(emptyDocument());
    set(ADMIN_STATE.workflows.selectedDefinitionId, null);
    setSelectedStep(null);
    set(ADMIN_STATE.workflows.verdict, null);
    setRevision((current) => current + 1);
    set(ADMIN_STATE.workflows.notice, { kind: "newDraft" } satisfies WorkflowNotice);
  };

  const save = async (publish: boolean) => {
    if (!draft) return;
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
    await executeRef.current({
      action: "publishWorkflowDocument",
      params: { id: definition.id },
    });
  };

  const selectedDefinition =
    definitions?.find((definition) => definition.id === selectedDefinitionId) ?? null;
  // Derived from the document itself: only a flow that resolves an audience needs input.userId.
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

      {error ? <p className="text-sm text-destructive">{error}</p> : null}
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
            onDraftChange={changeDraft}
            onSelectStep={setSelectedStep}
            onValidateNow={() => {
              set(ADMIN_STATE.workflows.verdict, null);
              setRevision((current) => current + 1);
            }}
            onSave={(publish) => void save(publish)}
          />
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
            <button
              type="button"
              className="text-sm underline"
              onClick={() => {
                void executeRef.current({ action: "refreshWorkflowDefinitions" });
              }}
            >
              {labels.refreshLabel}
            </button>
          </div>

          {definitions === null ? (
            <p className="text-sm text-muted-foreground">{labels.loadingDefinitionsLabel}</p>
          ) : definitions.length === 0 ? (
            <p className="text-sm text-muted-foreground">{labels.emptyDefinitionsLabel}</p>
          ) : (
            <table className="w-full text-sm">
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
                {definitions.map((definition) => (
                  <tr key={definition.id} className="border-t border-border align-top">
                    <td className="py-1">
                      <button
                        type="button"
                        className="font-medium underline"
                        onClick={() => {
                          set(ADMIN_STATE.workflows.selectedDefinitionId, definition.id);
                          setDraft(null);
                          set(ADMIN_STATE.workflows.notice, null);
                        }}
                      >
                        {definition.name}
                      </button>
                    </td>
                    <td className="py-1">v{definition.version}</td>
                    <td className={`py-1 ${TONE_CLASS[documentStatusTone(definition.status)]}`}>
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
                        : "—"}
                    </td>
                    <td className="py-1 text-right text-xs">
                      <button
                        type="button"
                        className="underline"
                        onClick={() => openEditor(definition)}
                      >
                        {labels.editAsDraftLabel}
                      </button>
                      {definition.status === "draft" ? (
                        <button
                          type="button"
                          className="ml-2 underline"
                          onClick={() => void publishRow(definition)}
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

          {selectedDefinition ? (
            <article className="space-y-2 rounded border border-border p-3">
              <header className="flex flex-wrap items-baseline gap-2">
                <h2 className="text-base font-semibold">{selectedDefinition.name}</h2>
                <span className="text-sm text-muted-foreground">v{selectedDefinition.version}</span>
                <span
                  className={`text-sm ${TONE_CLASS[documentStatusTone(selectedDefinition.status)]}`}
                >
                  {selectedDefinition.status}
                </span>
              </header>
              <p className="text-xs text-muted-foreground">
                {labels.triggerLabel}{" "}
                <code>
                  {(() => {
                    const trigger = selectedDefinition.document.trigger;
                    return typeof trigger === "object" &&
                      trigger !== null &&
                      typeof (trigger as { event?: unknown }).event === "string"
                      ? (trigger as { event: string }).event
                      : "—";
                  })()}
                </code>
              </p>
              <ol className="space-y-1 text-xs">
                {Array.isArray(selectedDefinition.document.steps)
                  ? selectedDefinition.document.steps.map((step, index) => {
                      const object =
                        typeof step === "object" && step !== null
                          ? (step as Record<string, unknown>)
                          : {};
                      return (
                        <li
                          key={`${String(object.id ?? "")}:${String(object.kind ?? "")}`}
                          className="rounded border border-border p-1"
                        >
                          <code>{String(object.id ?? `step-${index + 1}`)}</code>{" "}
                          <span className="text-muted-foreground">{String(object.kind ?? "")}</span>
                          <pre className="mt-1 overflow-x-auto whitespace-pre-wrap text-[11px] text-muted-foreground">
                            {JSON.stringify(object.params ?? {}, null, 2)}
                          </pre>
                        </li>
                      );
                    })
                  : null}
              </ol>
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
            </article>
          ) : null}
        </div>
      )}
    </section>
  );
}
