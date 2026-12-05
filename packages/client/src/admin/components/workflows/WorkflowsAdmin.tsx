import type { WorkflowCapabilitiesDto, WorkflowDefinitionDto } from "@noname/contracts/workflows";
import { useCallback, useEffect, useState } from "react";
import { formatApiError } from "../../../lib/api";
import {
  type AudienceOption,
  type DraftDocument,
  type DraftVerdict,
  documentFromDefinition,
  documentNeedsUserId,
  emptyDocument,
  serializeDocument,
  verdictFor,
} from "./model";
import { RunHistory } from "./RunHistory";
import { definitionStatusTone } from "./runs";
import { WorkflowBuilder } from "./WorkflowBuilder";
import {
  createWorkflowDraft,
  loadWorkflowAudiences,
  loadWorkflowCapabilities,
  loadWorkflowDefinitions,
  publishWorkflowDefinition,
  startWorkflowRun,
  validateWorkflowDraft,
} from "./wire";

/**
 * The workflow admin surface (WORKFLOW-BUILD-SEQUENCE P4).
 *
 * It is a hand-written admin page rather than a spec element because it is one interactive tool, not a document: a
 * step list with a schema-driven editor. The boundary discipline is the same as a catalogue panel's — every response
 * is parsed by `@noname/contracts` at the wire, every path comes from the route table, and the server's own
 * `POST /api/workflows/validate` is the only grammar. The step *authoring* rules live in `model.ts`, where they are
 * testable without a DOM.
 *
 * The surface registers as `WorkflowsAdmin`; the catalogue line and the layout route are handoffs (see
 * `docs/progress/L7.md`), because the registry and layout catalogue are integrator-owned files.
 */

export interface WorkflowsAdminProps {
  title?: string;
  description?: string | null;
}

const TONE_CLASS = {
  ok: "text-emerald-600",
  warn: "text-amber-600",
  bad: "text-destructive",
  muted: "text-muted-foreground",
} as const;

export function WorkflowsAdmin({ props }: Readonly<{ props: WorkflowsAdminProps }>) {
  const [capabilities, setCapabilities] = useState<WorkflowCapabilitiesDto | null>(null);
  const [definitions, setDefinitions] = useState<WorkflowDefinitionDto[] | null>(null);
  const [audiences, setAudiences] = useState<AudienceOption[]>([]);
  const [audienceProblem, setAudienceProblem] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [tab, setTab] = useState<"definitions" | "runs">("definitions");
  const [selectedDefinitionId, setSelectedDefinitionId] = useState<string | null>(null);
  const [draft, setDraft] = useState<DraftDocument | null>(null);
  const [selectedStep, setSelectedStep] = useState<number | null>(null);
  const [revision, setRevision] = useState(0);
  const [verdict, setVerdict] = useState<DraftVerdict | null>(null);
  const [validating, setValidating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [runToOpen, setRunToOpen] = useState<string | null>(null);
  const [runTo, setRunTo] = useState("");
  const [runUser, setRunUser] = useState("");

  const refreshDefinitions = useCallback(async () => {
    const result = await loadWorkflowDefinitions();
    setDefinitions(result.definitions);
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [capabilitiesResult, definitionsResult] = await Promise.all([
          loadWorkflowCapabilities(),
          loadWorkflowDefinitions(),
        ]);
        if (cancelled) return;
        setCapabilities(capabilitiesResult);
        setDefinitions(definitionsResult.definitions);
      } catch (cause) {
        if (!cancelled) setError(formatApiError(cause, "Workflows"));
      }
    })();
    void (async () => {
      try {
        const list = await loadWorkflowAudiences();
        if (!cancelled) setAudiences(list);
      } catch (cause) {
        if (!cancelled) {
          setAudienceProblem(
            `The audience list could not be loaded (${formatApiError(cause)}). A resolve step's key can still be typed in its parameters.`,
          );
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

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
      void validateWorkflowDraft(serializeDocument(draft))
        .then((result) => {
          if (!cancelled) setVerdict(verdictFor(judged, result));
        })
        .catch((cause) => {
          if (!cancelled) {
            setVerdict(null);
            setError(formatApiError(cause, "Validation"));
          }
        })
        .finally(() => {
          if (!cancelled) setValidating(false);
        });
    }, 350);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [draft, revision]);

  const changeDraft = (next: DraftDocument) => {
    setDraft(next);
    setRevision((current) => current + 1);
  };

  const openEditor = (definition: WorkflowDefinitionDto) => {
    setDraft(documentFromDefinition(definition.document));
    setSelectedDefinitionId(definition.id);
    setSelectedStep(null);
    setVerdict(null);
    setRevision((current) => current + 1);
    setNotice(null);
  };

  const newFlow = () => {
    setDraft(emptyDocument());
    setSelectedDefinitionId(null);
    setSelectedStep(null);
    setVerdict(null);
    setRevision((current) => current + 1);
    setNotice("New draft. Add steps, then save it as a version.");
  };

  const save = async (publish: boolean) => {
    if (!draft) return;
    setSaving(true);
    setNotice(null);
    setError(null);
    try {
      const created = await createWorkflowDraft(serializeDocument(draft));
      const final = publish ? await publishWorkflowDefinition(created.id) : created;
      await refreshDefinitions();
      setSelectedDefinitionId(final.id);
      setNotice(
        publish
          ? `Saved as v${created.version} and published.`
          : `Saved as v${created.version} (draft). Edit again to save another version.`,
      );
    } catch (cause) {
      setError(formatApiError(cause, publish ? "Save and publish" : "Save"));
    } finally {
      setSaving(false);
    }
  };

  const publishRow = async (definition: WorkflowDefinitionDto) => {
    setError(null);
    try {
      await publishWorkflowDefinition(definition.id);
      await refreshDefinitions();
      setNotice(`${definition.name} v${definition.version} published.`);
    } catch (cause) {
      setError(formatApiError(cause, "Publish"));
    }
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
    setError(null);
    try {
      const view = await startWorkflowRun(selectedDefinition.name, {
        to: runTo.trim(),
        ...(runUser.trim() ? { userId: runUser.trim() } : {}),
      });
      setNotice(`Started run ${view.run.id} (${view.run.status}).`);
      setRunToOpen(view.run.id);
      setTab("runs");
      if (view.run.status === "failed") {
        setNotice(`Run ${view.run.id} failed: ${view.run.error ?? "no error recorded"}`);
      }
    } catch (cause) {
      setError(formatApiError(cause, "Start run"));
    }
  };

  return (
    <section className="space-y-5">
      <header>
        <h1 className="text-lg font-semibold">{props.title ?? "Workflows"}</h1>
        <p className="text-sm text-muted-foreground">
          {props.description ??
            "Author automation as steps, publish it, and read what each run recorded — including why a send was skipped."}
        </p>
      </header>

      <nav className="flex gap-3 border-b border-border text-sm">
        <button
          type="button"
          className={`pb-1 ${tab === "definitions" ? "border-b-2 border-foreground font-medium" : "text-muted-foreground"}`}
          onClick={() => setTab("definitions")}
        >
          Definitions
        </button>
        <button
          type="button"
          className={`pb-1 ${tab === "runs" ? "border-b-2 border-foreground font-medium" : "text-muted-foreground"}`}
          onClick={() => setTab("runs")}
        >
          Run history
        </button>
      </nav>

      {error ? <p className="text-sm text-destructive">{error}</p> : null}
      {notice ? <p className="text-sm text-muted-foreground">{notice}</p> : null}
      {audienceProblem ? <p className="text-xs text-muted-foreground">{audienceProblem}</p> : null}

      {tab === "runs" ? (
        <RunHistory definitions={definitions ?? []} openRunId={runToOpen} />
      ) : draft ? (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <p className="text-xs text-muted-foreground">
              {selectedDefinition
                ? `Editing ${selectedDefinition.name} v${selectedDefinition.version}; saving creates a new version.`
                : "Editing a new workflow. Saving creates its first version."}
            </p>
            <button
              type="button"
              className="text-xs underline"
              onClick={() => {
                setDraft(null);
                setSelectedStep(null);
                setVerdict(null);
              }}
            >
              Close editor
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
            onDraftChange={changeDraft}
            onSelectStep={setSelectedStep}
            onValidateNow={() => {
              setVerdict(null);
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
              New workflow
            </button>
            <button
              type="button"
              className="text-sm underline"
              onClick={() => {
                setError(null);
                void refreshDefinitions().catch((cause) =>
                  setError(formatApiError(cause, "Definitions")),
                );
              }}
            >
              Refresh
            </button>
          </div>

          {definitions === null ? (
            <p className="text-sm text-muted-foreground">Loading definitions…</p>
          ) : definitions.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No workflow definitions yet. Create one, or run the platform seed to publish the demo
              flow.
            </p>
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left">
                  <th className="py-1">Workflow</th>
                  <th className="py-1">Version</th>
                  <th className="py-1">Status</th>
                  <th className="py-1">Steps</th>
                  <th className="py-1">Published</th>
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
                          setSelectedDefinitionId(definition.id);
                          setDraft(null);
                          setNotice(null);
                        }}
                      >
                        {definition.name}
                      </button>
                    </td>
                    <td className="py-1">v{definition.version}</td>
                    <td className={`py-1 ${TONE_CLASS[definitionStatusTone(definition.status)]}`}>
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
                        Edit as draft
                      </button>
                      {definition.status === "draft" ? (
                        <button
                          type="button"
                          className="ml-2 underline"
                          onClick={() => void publishRow(definition)}
                        >
                          Publish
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
                  className={`text-sm ${TONE_CLASS[definitionStatusTone(selectedDefinition.status)]}`}
                >
                  {selectedDefinition.status}
                </span>
              </header>
              <p className="text-xs text-muted-foreground">
                Trigger:{" "}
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
                  <span className="block text-muted-foreground">Run for recipient (input.to)</span>
                  <input
                    className="rounded border border-border px-2 py-1 text-sm"
                    value={runTo}
                    onChange={(event) => setRunTo(event.target.value)}
                    placeholder="sam@example.com"
                  />
                </label>
                <label className="text-xs">
                  <span className="block text-muted-foreground">
                    {selectedNeedsUserId
                      ? "userId (required: this flow resolves an audience)"
                      : "userId (optional)"}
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
                    ? `Start latest published (v${latestPublished?.version})`
                    : "Start a run"}
                </button>
                {selectedDefinition.status !== "published" ? (
                  <span className="text-xs text-muted-foreground">
                    Only a published version can be started.
                  </span>
                ) : selectedNeedsUserId && !runUser.trim() ? (
                  <span className="text-xs text-muted-foreground">
                    This flow resolves an audience for input.userId; without it that step fails.
                  </span>
                ) : runsOlderVersion ? (
                  <span className="text-xs text-muted-foreground">
                    This row is not the latest published version; the run starts v
                    {latestPublished?.version}.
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
