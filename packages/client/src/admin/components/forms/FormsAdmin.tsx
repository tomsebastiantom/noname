import { useActions, useStateStore, useStateValue } from "@json-render/react";
import { FORM_PASSWORD_MIN_LENGTH } from "@noname/contracts";
import type { GeneratedFormDto } from "@noname/contracts/ai";
import { labelOf, resolveFieldLabel } from "@noname/documents";
import { useEffect, useMemo, useState } from "react";
import { Button } from "../../../components/ui/button";
import { Input } from "../../../components/ui/input";
import { Label } from "../../../components/ui/label";
import type {
  FormAdminField,
  FormAdminRow,
  FormAiError,
  FormDistribution,
  FormExportPreset,
  FormSubmissionBulkAction,
  FormSubmissionBulkResult,
  FormSubmissionPage,
  FormSubmissionRow,
  UploadUsage,
} from "../../../core/actions/forms-admin";
import { formPatchDigest } from "../../../core/actions/forms-ai-model";
import { ADMIN_STATE } from "../../../core/admin-state";
import {
  closeAfterFromInput,
  closeAtFromLocal,
  localFromCloseAt,
} from "../../../core/components/forms/close-settings";
import { presetSummaryParts } from "../../../core/components/forms/export-preset-model";
import { FormRetentionPanel } from "../../../core/components/forms/FormRetentionPanel";
import { FormSharePanel } from "../../../core/components/forms/FormSharePanel";
import { LogicEditor } from "../../../core/components/forms/logic-editor";
import {
  draftDefinition,
  draftProblems,
  type LogicDraft,
  type LogicLabels,
  moveFieldInDraft,
  removeFieldInDraft,
  renameFieldKeyInDraft,
  saveBody,
  type TransitionResult,
} from "../../../core/components/forms/logic-model";
import { SubmissionBulkBar } from "../../../core/components/forms/SubmissionBulkBar";
import {
  dateRangeProblem,
  type SubmissionListFilter,
  selectAllOnPage,
  toggleSelected,
} from "../../../core/components/forms/submission-filter";
import { useMountAction } from "../../../core/components/MountAction";
import type { ComponentCtx } from "../../../core/components/types";
import { FormAiAuthoring } from "./FormAiAuthoring";
import { FormDraftPreview } from "./FormDraftPreview";

/**
 * Form builder panel — one surface, five views.
 *
 * 1. **list** — every form with its slug, status and published revision, plus the create box.
 * 2. **edit** — the field contract (the thing that validates every submission) and the publish gate.
 * 3. **logic** — conditions, calculated values, steps, endings and the test-case table (RFC-FORM-002 L8).
 * 4. **submissions** — what came back, with export and delete.
 * 5. **ai** — B4 A3: describe a form (or a change), review the proposal diff, apply it as a draft. A
 *    creation mode on the list and a scoped regeneration in the editor, not a separate screen
 *    (RFC-FORM-004 §3, §9 Q2).
 *
 * It renders `$state` written by the action handlers and never calls `fetch` itself (spec-driven-ui checklist).
 * The one exception — a CSV download — is also an action: the handler puts the text in state, this component turns
 * it into a file.
 *
 * Every string the logic builder shows comes from the flat layout props; the builder's nested label object is
 * assembled here, at the catalog boundary. The AI authoring view takes the same flat form-panel props.
 */
export type FormsAdminProps = import("@noname/catalog").AdminComponentProps<"FormsAdmin">;

type View = "list" | "edit" | "logic" | "preview" | "submissions" | "share" | "ai";

/**
 * Which views require a loaded form.
 *
 * `ai` is the exception: it is also the **creation** mode, entered from the list with no form open, so
 * requiring `activeForm` there rendered "That form is no longer available." under the prompt box on the
 * primary entry point. Exported so the rule has a test of its own.
 */
export function missingViewTarget(view: View, hasActiveForm: boolean): boolean {
  return view !== "list" && view !== "ai" && !hasActiveForm;
}

/** The statuses the panel offers for a new preset, and the ones a preset starts with (the export default). */
const EXPORT_STATUS_OPTIONS = ["submitted", "partial", "awaiting_payment", "paid", "spam"] as const;
const DEFAULT_PRESET_STATUSES: string[] = ["submitted", "awaiting_payment", "paid"];

type Draft = LogicDraft;

const FIELD_TYPES = [
  "text",
  "longText",
  "email",
  "phone",
  "url",
  "number",
  "date",
  "select",
  "multiselect",
  "checkbox",
  "consent",
  "rating",
] as const;

export function FormsAdmin({ props }: Readonly<ComponentCtx<FormsAdminProps>>) {
  const { execute } = useActions();
  const { set } = useStateStore();
  const forms = useStateValue<FormAdminRow[]>(ADMIN_STATE.forms.list) ?? [];
  const listNextCursor = useStateValue<string | null>(ADMIN_STATE.forms.listNextCursor) ?? null;
  const listCursors = useStateValue<Array<string | null>>(ADMIN_STATE.forms.listCursors) ?? [null];
  const loading = useStateValue<boolean>(ADMIN_STATE.forms.loading) ?? false;
  const error = useStateValue<string | null>(ADMIN_STATE.forms.error);
  const notice = useStateValue<string | null>(ADMIN_STATE.forms.notice);
  const page = useStateValue<FormSubmissionPage | null>(ADMIN_STATE.forms.submissions);
  const submissionCursors = useStateValue<Array<string | null>>(
    ADMIN_STATE.forms.submissionsCursors,
  ) ?? [null];
  const submissionsLoading = useStateValue<boolean>(ADMIN_STATE.forms.submissionsLoading) ?? false;
  const submissionsError = useStateValue<string | null>(ADMIN_STATE.forms.submissionsError);
  const csv = useStateValue<{ formId: string; text: string; preset?: string } | null>(
    ADMIN_STATE.forms.csv,
  );
  const locales = useStateValue<string[]>(ADMIN_STATE.forms.locales) ?? [];
  const defaultLocale =
    useStateValue<string>(ADMIN_STATE.forms.defaultLocale) ?? locales[0] ?? "en";
  const share = useStateValue<FormDistribution | null>(ADMIN_STATE.forms.share) ?? null;
  const qr = useStateValue<string | null>(ADMIN_STATE.forms.qr) ?? null;
  const shareLoading = useStateValue<boolean>(ADMIN_STATE.forms.shareLoading) ?? false;
  const shareError = useStateValue<string | null>(ADMIN_STATE.forms.shareError);
  const presets = useStateValue<FormExportPreset[]>(ADMIN_STATE.forms.presets) ?? [];
  const presetsError = useStateValue<string | null>(ADMIN_STATE.forms.presetsError);
  const aiProposal = useStateValue<GeneratedFormDto | null>(ADMIN_STATE.forms.ai.proposal) ?? null;
  const aiError = useStateValue<FormAiError | null>(ADMIN_STATE.forms.ai.error) ?? null;
  const aiLoading = useStateValue<boolean>(ADMIN_STATE.forms.ai.loading) ?? false;
  const aiApplied = useStateValue<FormAdminRow | null>(ADMIN_STATE.forms.ai.applied) ?? null;
  /** The stored draft's digest at generation time: the apply-time concurrency re-read compares to it. */
  const aiBaseline = useStateValue<string | null>(ADMIN_STATE.forms.ai.baseline) ?? null;
  const usage = useStateValue<UploadUsage | null>(ADMIN_STATE.forms.usage) ?? null;
  const usageError = useStateValue<string | null>(ADMIN_STATE.forms.usageError);
  const bulkResult =
    useStateValue<FormSubmissionBulkResult | null>(ADMIN_STATE.forms.bulkResult) ?? null;
  const bulkLoading = useStateValue<boolean>(ADMIN_STATE.forms.bulkLoading) ?? false;
  const bulkError = useStateValue<string | null>(ADMIN_STATE.forms.bulkError);
  const retentionSaved = useStateValue<boolean>(ADMIN_STATE.forms.retentionSaved) ?? false;
  const retentionError = useStateValue<string | null>(ADMIN_STATE.forms.retentionError);
  const retentionLoading = useStateValue<boolean>(ADMIN_STATE.forms.retentionLoading) ?? false;
  const passwordSaved = useStateValue<boolean>(ADMIN_STATE.forms.passwordSaved) ?? false;
  const passwordError = useStateValue<string | null>(ADMIN_STATE.forms.passwordError);
  const passwordLoading = useStateValue<boolean>(ADMIN_STATE.forms.passwordLoading) ?? false;

  const [view, setView] = useState<View>("list");
  const [draft, setDraft] = useState<Draft | null>(null);
  /** A refused transition (e.g. a move that would interleave two steps), shown next to the notice. */
  const [stepProblem, setStepProblem] = useState<string | null>(null);
  const [activeForm, setActiveForm] = useState<FormAdminRow | null>(null);
  const [newTitle, setNewTitle] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  /** The list's search term and date window (§6). Applied on submit, not per keystroke: one query per intent. */
  const [search, setSearch] = useState("");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  /** One label filter (§6), applied with the rest of the window. */
  const [tagFilter, setTagFilter] = useState("");
  /** The bulk selection. Reset whenever the filter changes, so a hidden row is never acted on unseen. */
  const [selected, setSelected] = useState<string[]>([]);
  const [expanded, setExpanded] = useState<string | null>(null);
  /** The draft no longer matches the proposal's `baseHash`; Apply is not offered (see the effect below). */
  const [aiStale, setAiStale] = useState(false);
  /**
   * Create mode has no base — a draft left over from a previous edit must not turn "describe a form" into
   * "regenerate that form". The mode is chosen at the entry point, not inferred from `draft`.
   */
  const [aiRegenerate, setAiRegenerate] = useState(false);

  useMountAction("loadFormsAdmin");

  /** The definition a regeneration is generated against, and re-digested at Apply time. */
  const aiBase = useMemo(
    () => (aiRegenerate && draft ? draftDefinition(draft) : null),
    [aiRegenerate, draft],
  );

  // The CSV arrives as state (an action fetched it); turn it into a file and clear it.
  useEffect(() => {
    if (!csv) return;
    const blob = new Blob([csv.text], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `form-${csv.formId}${csv.preset ? `-${csv.preset}` : ""}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
    set(ADMIN_STATE.forms.csv, null);
  }, [csv, set]);

  const noticeText = useMemo(() => {
    switch (notice) {
      case "published":
        return props.publishedMessage;
      case "saved":
        return props.savedMessage;
      case "archived":
        return props.archivedMessage;
      case "deleted":
        return props.deletedMessage;
      case "savedPreset":
        return props.savedPresetMessage;
      case "generatedDraft":
        return props.generatedDraftMessage;
      case "appliedProposal":
        return props.appliedProposalMessage;
      default:
        return null;
    }
  }, [notice, props]);

  const labels = useMemo<LogicLabels>(
    () => ({
      policyHeading: props.policyHeading,
      policyHint: props.policyHint,
      policyReject: props.policyReject,
      policyDrop: props.policyDrop,
      visibilityHeading: props.visibilityHeading,
      visibilityHint: props.visibilityHint,
      showOnlyWhen: props.showOnlyWhen,
      requiredOnlyWhen: props.requiredOnlyWhen,
      firstFieldHint: props.firstFieldHint,
      addCondition: props.addCondition,
      clearCondition: props.clearCondition,
      alwaysShown: props.alwaysShown,
      allOf: props.allOf,
      anyOf: props.anyOf,
      remove: props.remove,
      value: props.value,
      valueList: props.valueList,
      chooseAnswer: props.chooseAnswer,
      computedHeading: props.computedHeading,
      computedHint: props.computedHint,
      addValue: props.addValue,
      key: props.key,
      label: props.label,
      showToVisitor: props.showToVisitor,
      stepsHeading: props.stepsHeading,
      stepsHint: props.stepsHint,
      addStep: props.addStep,
      stepTitle: props.stepTitle,
      stepShowOnlyWhen: props.stepShowOnlyWhen,
      removeStep: props.removeStep,
      endingsHeading: props.endingsHeading,
      endingsHint: props.endingsHint,
      addEnding: props.addEnding,
      redirect: props.redirect,
      message: props.message,
      messagePlaceholder: props.messagePlaceholder,
      pipingHint: props.pipingHint,
      makeDefault: props.makeDefault,
      defaultLastHint: props.defaultLastHint,
      reachWhen: props.reachWhen,
      removeEnding: props.removeEnding,
      casesHeading: props.casesHeading,
      casesHint: props.casesHint,
      caseName: props.caseName,
      caseAnswers: props.caseAnswers,
      caseExpected: props.caseExpected,
      caseResult: props.caseResult,
      casePass: props.casePass,
      caseFail: props.caseFail,
      recordCase: props.recordCase,
      noCases: props.noCases,
      noAnswers: props.noAnswers,
      booleanTrue: props.booleanTrue,
      booleanFalse: props.booleanFalse,
      addTerm: props.addTerm,
      unsupportedHere: props.unsupportedHere,
      problemsHeading: props.problemsHeading,
      mapExample: props.mapExample,
      redirectExample: props.redirectExample,
      operators: props.operators,
      expressions: props.expressions,
    }),
    [props],
  );
  // The server's own validator decides whether Save is offered: a definition it would refuse must not be sent, and
  // the operator sees the message before the round trip, not after it.
  const problems = useMemo(() => (draft ? draftProblems(draftDefinition(draft)) : []), [draft]);
  const canSave = draft !== null && problems.length === 0;

  const run = (action: string, params?: Record<string, unknown>) =>
    void execute({ action, ...(params ? { params } : {}) });

  function openEditor(form: FormAdminRow) {
    setActiveForm(form);
    setView("edit");
    void formPatchDigest(form.definition).then((baseHash) =>
      setDraft(draftFromRow(form, baseHash)),
    );
  }

  function nextFormsPage(): void {
    if (!listNextCursor) return;
    run("nextFormsPage");
  }

  function previousFormsPage(): void {
    if (listCursors.length <= 1) return;
    run("previousFormsPage");
  }

  function openSubmissions(form: FormAdminRow) {
    setActiveForm(form);
    setExpanded(null);
    setStatusFilter("");
    setSearch("");
    setFromDate("");
    setToDate("");
    setTagFilter("");
    setSelected([]);
    setView("submissions");
    run("loadFormSubmissionsAdmin", { formId: form.id });
    // The picker's options; a failed load leaves the panel on the plain export rather than blocking it.
    run("loadFormExportPresetsAdmin", { formId: form.id });
    // The retention panel's storage half; a deployment without upload storage answers with a named refusal.
    run("loadFormStorageUsageAdmin", {});
  }

  /** The filter the submissions view is showing — one object, so a reload cannot lose half of it. */
  function currentFilter(overrides: Partial<SubmissionListFilter> = {}): SubmissionListFilter {
    return {
      ...(statusFilter ? { status: statusFilter } : {}),
      ...(search.trim() ? { q: search.trim() } : {}),
      ...(tagFilter.trim() ? { tag: tagFilter.trim() } : {}),
      ...(fromDate ? { from: fromDate } : {}),
      ...(toDate ? { to: toDate } : {}),
      ...overrides,
    };
  }

  function reloadSubmissions(filter: SubmissionListFilter, formId = activeForm?.id): void {
    if (!formId) return;
    // A filter change invalidates the selection: acting on rows the operator can no longer see is exactly the
    // mistake a bulk surface must not permit.
    setSelected([]);
    run("loadFormSubmissionsAdmin", { formId, ...filter });
  }

  const currentSubmissionCursor = submissionCursors[submissionCursors.length - 1] ?? null;

  /** The applied filters plus the current page position, for reloads after a write. */
  function currentPageFilter(overrides: Partial<SubmissionListFilter> = {}): SubmissionListFilter {
    return {
      ...currentFilter(overrides),
      ...(currentSubmissionCursor ? { cursor: currentSubmissionCursor } : {}),
    };
  }

  function nextSubmissionsPage(): void {
    if (!activeForm || !page?.nextCursor) return;
    run("nextFormSubmissionsPage");
  }

  function previousSubmissionsPage(): void {
    if (!activeForm || submissionCursors.length <= 1) return;
    run("previousFormSubmissionsPage");
  }

  function openShare(form: FormAdminRow) {
    setActiveForm(form);
    setView("share");
    run("loadFormShareAdmin", { formId: form.id });
  }

  /**
   * A regeneration is bound to the draft it was derived from: when the digest of the *current* draft no
   * longer matches the proposal's `baseHash`, the Apply offer disappears before the click. The action
   * re-checks at the write boundary, so a disabled button is never the only guard.
   */
  useEffect(() => {
    const patch = aiProposal?.proposal.kind === "patch" ? aiProposal.proposal.patch : null;
    if (!patch || !aiBase) {
      setAiStale(false);
      return;
    }
    let cancelled = false;
    void formPatchDigest(aiBase).then((digest) => {
      if (!cancelled) setAiStale(digest !== patch.baseHash);
    });
    return () => {
      cancelled = true;
    };
  }, [aiProposal, aiBase]);

  /**
   * Applying opens the result in the ordinary editor — RFC-FORM-004 §3: it is the same editor.
   *
   * The draft is built here rather than through `openEditor` so the effect's dependencies are only the
   * store setter and the row: a function dependency would re-run the effect on every render.
   */
  useEffect(() => {
    if (!aiApplied) return;
    let cancelled = false;
    setActiveForm(aiApplied);
    setView("edit");
    void formPatchDigest(aiApplied.definition).then((baseHash) => {
      if (!cancelled) setDraft(draftFromRow(aiApplied, baseHash));
    });
    set(ADMIN_STATE.forms.ai.applied, null);
    return () => {
      cancelled = true;
    };
  }, [aiApplied, set]);

  /** Runs one gated transition and reports a refusal where it happened. */
  function transition(run: (draft: LogicDraft) => TransitionResult): void {
    setStepProblem(null);
    setDraft((current) => {
      if (!current) return current;
      const outcome = run(current);
      if (outcome.problem) setStepProblem(outcome.problem);
      return outcome.draft;
    });
  }

  function updateField(index: number, patch: Partial<FormAdminField>) {
    setDraft((current) => {
      if (!current) return current;
      // A rename is not a patch: steps and every condition/expression name the field by key, so the references are
      // rewritten in the same transition (`renameFieldKeyInDraft`). Any other edit is local.
      if (patch.key !== undefined && patch.key !== current.fields[index]?.key) {
        const renamed = renameFieldKeyInDraft(current, index, patch.key);
        if (renamed.problem) {
          setStepProblem(renamed.problem);
          return current;
        }
        return {
          ...renamed.draft,
          fields: renamed.draft.fields.map((field, position) =>
            position === index ? { ...field, ...patch } : field,
          ),
        };
      }
      const fields = current.fields.map((field, position) =>
        position === index ? { ...field, ...patch } : field,
      );
      return { ...current, fields };
    });
  }

  function moveField(index: number, direction: -1 | 1) {
    // Reordering questions can interleave two steps' questions or move a question above the one its condition reads;
    // the gate refuses either and the message is shown where the operator clicked.
    transition((current) => moveFieldInDraft(current, index, direction));
  }

  function addField() {
    setDraft((current) => {
      if (!current) return current;
      const key = `question_${current.fields.length + 1}`;
      return {
        ...current,
        fields: [...current.fields, { key, type: "text", label: props.newQuestionLabel }],
      };
    });
  }

  function removeField(index: number) {
    transition((current) => removeFieldInDraft(current, index));
  }

  function save() {
    if (!draft) return;
    // `saveBody` carries the draft's id (the one `draftFromRow` copied from the row this editor opened), and the
    // handler destructures it for `PUT /api/forms/:id`. Without it this click sent `/api/forms/` and 404'd
    // (walk-b DEF-WB-2): the body is the only place the id travels, so the two can never disagree.
    run("saveFormAdmin", saveBody(draft));
  }

  function saveAndPublish() {
    if (!draft) return;
    // Publish saves the supplied draft first (the handler does both), so this never ships a stale revision — and it
    // needs the same id-bearing body: without it the handler used to return silently and nothing was published.
    run("publishFormAdmin", saveBody(draft));
  }

  return (
    <section className="space-y-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold">{props.title ?? props.panelTitleFallback}</h1>
          <p className="text-sm text-muted-foreground">
            {props.description ?? props.panelDescriptionFallback}
          </p>
        </div>
        {view !== "list" ? (
          <Button variant="outline" onClick={() => setView("list")}>
            {props.backLabel}
          </Button>
        ) : null}
      </header>

      {noticeText ? (
        <p className="rounded-md border border-border bg-muted px-3 py-2 text-sm" role="status">
          {noticeText}
        </p>
      ) : null}
      {stepProblem ? (
        <p
          className="rounded-md border border-destructive/40 px-3 py-2 text-sm text-destructive"
          role="alert"
        >
          {stepProblem}
        </p>
      ) : null}
      {error ? (
        <p
          className="rounded-md border border-destructive/40 px-3 py-2 text-sm text-destructive"
          role="alert"
        >
          {error}
        </p>
      ) : null}

      {view === "list" ? (
        <Listview
          props={props}
          forms={forms}
          loading={loading}
          nextCursor={listNextCursor}
          hasPrevious={listCursors.length > 1}
          onNext={nextFormsPage}
          onPrevious={previousFormsPage}
          newTitle={newTitle}
          onNewTitle={setNewTitle}
          onCreate={() => {
            if (!newTitle.trim()) return;
            run("createFormAdmin", { title: newTitle.trim() });
            setNewTitle("");
          }}
          onEdit={openEditor}
          onPublish={(form) => run("publishFormAdmin", { id: form.id })}
          onArchive={(form) => run("archiveFormAdmin", { id: form.id })}
          onSubmissions={openSubmissions}
          onShare={openShare}
          onDescribe={() => {
            // A fresh entry into create mode starts from a definition proposal; a patch left over from
            // an earlier regeneration would have no draft to apply to here.
            setAiRegenerate(false);
            set(ADMIN_STATE.forms.ai.proposal, null);
            set(ADMIN_STATE.forms.ai.error, null);
            setView("ai");
          }}
        />
      ) : null}

      {view === "edit" && draft ? (
        <EditorView
          props={props}
          locales={locales}
          defaultLocale={defaultLocale}
          draft={draft}
          problems={problems}
          problemsHeading={labels.problemsHeading}
          onDraft={setDraft}
          onField={updateField}
          onMove={moveField}
          onRemove={removeField}
          onAdd={addField}
          onSave={save}
          onPublish={saveAndPublish}
          onLogic={() => setView("logic")}
          onPreview={() => setView("preview")}
          onRegenerate={() => {
            setAiRegenerate(true);
            // A definition proposal has no base to patch, and this mode edits the draft: keeping it
            // would offer an Apply that creates a different form.
            if (aiProposal?.proposal.kind === "definition") {
              set(ADMIN_STATE.forms.ai.proposal, null);
            }
            set(ADMIN_STATE.forms.ai.error, null);
            setView("ai");
          }}
          canSave={canSave}
          passwordProtected={activeForm?.definition.settings?.passwordProtected === true}
          passwordSaved={passwordSaved}
          passwordError={passwordError ?? null}
          passwordLoading={passwordLoading}
          onPassword={(password) =>
            run("saveFormPasswordAdmin", { formId: activeForm?.id, password })
          }
        />
      ) : null}

      {view === "logic" && draft ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold">{draft.title || draft.id}</h2>
              <p className="text-xs text-muted-foreground">{props.logicViewHint}</p>
            </div>
            <Button variant="outline" onClick={() => setView("edit")}>
              {props.backToFieldsAction}
            </Button>
          </div>
          <LogicEditor
            draft={draft}
            labels={labels}
            locales={locales}
            defaultLocale={defaultLocale}
            onDraft={setDraft}
          />
          <div className="flex flex-wrap gap-2">
            <Button onClick={save} disabled={!canSave}>
              {props.saveLabel}
            </Button>
            <Button variant="outline" onClick={saveAndPublish} disabled={!canSave}>
              {props.publishLabel}
            </Button>
          </div>
        </div>
      ) : null}

      {view === "preview" && draft && activeForm ? (
        <FormDraftPreview
          definition={draftDefinition(draft)}
          revision={activeForm.revision}
          statusLabel={statusText(props, activeForm.status)}
          formId={activeForm.id}
          labels={props}
          onBackToFields={() => setView("edit")}
        />
      ) : null}

      {view === "submissions" && activeForm ? (
        <SubmissionsView
          props={props}
          form={activeForm}
          page={page ?? null}
          presets={presets}
          presetsError={presetsError ?? null}
          loading={submissionsLoading}
          error={submissionsError ?? null}
          usage={usage}
          usageError={usageError ?? null}
          bulkResult={bulkResult}
          bulkLoading={bulkLoading}
          bulkError={bulkError ?? null}
          retentionSaved={retentionSaved}
          retentionError={retentionError ?? null}
          retentionLoading={retentionLoading}
          status={statusFilter}
          search={search}
          fromDate={fromDate}
          toDate={toDate}
          tagFilter={tagFilter}
          selected={selected}
          expanded={expanded}
          hasNextPage={page?.nextCursor != null}
          hasPreviousPage={submissionCursors.length > 1}
          onNextPage={nextSubmissionsPage}
          onPreviousPage={previousSubmissionsPage}
          onStatus={(status) => {
            setStatusFilter(status);
            setExpanded(null);
            reloadSubmissions(currentFilter({ status }));
          }}
          onSearch={setSearch}
          onFromDate={setFromDate}
          onToDate={setToDate}
          onTagFilter={setTagFilter}
          reloadWithTag={(tag) => reloadSubmissions(currentFilter({ tag }))}
          onApplyFilter={() => reloadSubmissions(currentFilter())}
          onClearFilter={() => {
            setSearch("");
            setFromDate("");
            setToDate("");
            setTagFilter("");
            setStatusFilter("");
            reloadSubmissions({});
          }}
          onToggleSelected={(id, next) =>
            setSelected((current) => toggleSelected(current, id, next))
          }
          onSelectAll={(ids) => setSelected(selectAllOnPage(ids))}
          onClearSelection={() => setSelected([])}
          onBulk={async (action) => {
            if (!activeForm || selected.length === 0) return;
            // The selection is cleared *after* the call resolves, not when it is issued: clearing first threw the
            // ids away on a network failure, leaving the operator to re-select rows that had not changed.
            await execute({
              action: "bulkFormSubmissionsAdmin",
              params: {
                formId: activeForm.id,
                action,
                ids: selected,
                filter: currentPageFilter(),
              },
            });
            setSelected([]);
          }}
          onTag={async (input) => {
            if (!activeForm || selected.length === 0) return;
            await execute({
              action: "bulkFormSubmissionsAdmin",
              params: {
                formId: activeForm.id,
                action: input.action,
                ids: selected,
                tags: input.tags,
                filter: currentPageFilter(),
              },
            });
            // Labels do not remove a row from the list, so the selection is kept: an operator tagging 12 rows often
            // tags them twice ("vip", then "follow-up") and clearing would make the second click impossible.
          }}
          onForceDelete={async () => {
            if (!activeForm || selected.length === 0) return;
            await execute({
              action: "bulkFormSubmissionsAdmin",
              params: {
                formId: activeForm.id,
                action: "delete",
                ids: selected,
                // The settlement decision, stated: the server records the amount and the currency per row.
                force: true,
                filter: currentPageFilter(),
              },
            });
            setSelected([]);
          }}
          onSaveRetention={(days) =>
            run("saveFormRetentionAdmin", {
              formId: activeForm.id,
              days,
              filter: currentPageFilter(),
            })
          }
          onExpand={(id) => setExpanded((current) => (current === id ? null : id))}
          onArchive={(id) =>
            // One row is a batch of one: the same guarded action, the same per-id outcome, the same audit row — and
            // the same meaning as the bulk button ("Archive", not "Delete": the bytes stay).
            run("bulkFormSubmissionsAdmin", {
              formId: activeForm.id,
              action: "archive",
              ids: [id],
              filter: currentPageFilter(),
            })
          }
          onExport={(preset) =>
            run("exportFormSubmissionsAdmin", {
              formId: activeForm.id,
              ...(preset ? { preset } : {}),
            })
          }
          onSavePreset={(preset) =>
            run("saveFormExportPresetAdmin", {
              formId: activeForm.id,
              ...preset,
            })
          }
          onDeletePreset={(key) =>
            run("deleteFormExportPresetAdmin", { formId: activeForm.id, key })
          }
          onRetryPresets={() => run("loadFormExportPresetsAdmin", { formId: activeForm.id })}
        />
      ) : null}

      {view === "share" && activeForm ? (
        <FormSharePanel
          distribution={share}
          qrSvg={qr}
          loading={shareLoading}
          error={shareError ?? null}
          title={filled(props.shareTitleTemplate, { title: activeForm.definition.title })}
          labels={props}
        />
      ) : null}

      {view === "ai" ? (
        <FormAiAuthoring
          base={aiBase}
          proposal={aiProposal}
          error={aiError}
          loading={aiLoading}
          locales={locales}
          defaultLocale={defaultLocale}
          stale={aiStale}
          labels={props}
          onGenerate={({ prompt, context }) =>
            run("generateFormDraftAdmin", {
              prompt,
              context,
              // The form id is what makes the generation record the stored row's digest (`baseline`),
              // the value the apply-time concurrency re-read compares against.
              ...(aiBase ? { base: aiBase } : {}),
              ...(aiBase && draft ? { formId: draft.id } : {}),
            })
          }
          onApplyDefinition={(definition) => run("applyGeneratedFormAdmin", { definition })}
          onApplyPatch={(patch) => {
            const formId = draft?.id;
            if (!formId || !aiBase) {
              // Never a silent no-op: the panel hides Apply in this state, so reaching it means the
              // draft closed underneath the proposal — say so instead of dropping the click.
              set(ADMIN_STATE.forms.ai.error, {
                code: "FORM_PATCH_STALE",
                status: 409,
                message: props.aiDraftClosedMessage,
              } satisfies FormAiError);
              return;
            }
            run("applyGeneratedPatchAdmin", {
              formId,
              base: aiBase,
              patch,
              baseline: aiBaseline,
            });
          }}
          onCancel={() => setView(aiRegenerate ? "edit" : "list")}
        />
      ) : null}

      {missingViewTarget(view, activeForm !== null) ? (
        <p className="text-sm">{props.notFoundLabel}</p>
      ) : null}
    </section>
  );
}

/** The editor's draft for a row — one builder, used by the Edit button and by an applied proposal. */
function draftFromRow(form: FormAdminRow, baseHash: string): Draft {
  return {
    id: form.id,
    baseHash,
    title: form.definition.title,
    description: form.definition.description ?? "",
    fields: form.definition.fields.map((field) => ({ ...field })),
    settings: { ...(form.definition.settings ?? {}) },
    steps: (form.definition.steps ?? []).map((step) => ({ ...step })),
    endings: (form.definition.endings ?? []).map((ending) => ({ ...ending })),
    computed: (form.definition.computed ?? []).map((entry) => ({ ...entry })),
    logicTests: (form.definition.logicTests ?? []).map((entry) => ({ ...entry })),
  };
}

function Listview({
  props,
  forms,
  loading,
  nextCursor,
  hasPrevious,
  onNext,
  onPrevious,
  newTitle,
  onNewTitle,
  onCreate,
  onEdit,
  onPublish,
  onArchive,
  onSubmissions,
  onShare,
  onDescribe,
}: {
  props: FormsAdminProps;
  forms: FormAdminRow[];
  loading: boolean;
  nextCursor: string | null;
  hasPrevious: boolean;
  onNext: () => void;
  onPrevious: () => void;
  newTitle: string;
  onNewTitle: (value: string) => void;
  onCreate: () => void;
  onEdit: (form: FormAdminRow) => void;
  onPublish: (form: FormAdminRow) => void;
  onArchive: (form: FormAdminRow) => void;
  onSubmissions: (form: FormAdminRow) => void;
  onShare: (form: FormAdminRow) => void;
  /** The AI authoring entry point: a description instead of a title (RFC-FORM-004 §9 Q2 — on the list). */
  onDescribe: () => void;
}) {
  return (
    <div className="space-y-4">
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          onCreate();
        }}
      >
        <div className="space-y-2">
          <Label htmlFor="new-form-title">{props.newFormTitleLabel}</Label>
          <Input
            id="new-form-title"
            value={newTitle}
            placeholder={props.newFormLabel}
            onChange={(event) => onNewTitle(event.target.value)}
          />
        </div>
        <Button type="submit" disabled={!newTitle.trim()}>
          {props.createLabel}
        </Button>
      </form>

      <div className="rounded-md border border-border p-3">
        <h2 className="text-sm font-semibold">{props.describeHeading}</h2>
        <p className="text-xs text-muted-foreground">{props.describeBody}</p>
        <Button className="mt-2" size="sm" variant="outline" onClick={onDescribe}>
          {props.describeAction}
        </Button>
      </div>

      {loading ? <p className="text-sm text-muted-foreground">…</p> : null}
      {!loading && forms.length === 0 ? (
        <p className="text-sm text-muted-foreground">{props.empty}</p>
      ) : null}

      {forms.length > 0 ? (
        <div className="overflow-x-auto rounded-md border border-border">
          <table className="w-full text-sm">
            <thead className="bg-muted/50 text-left">
              <tr>
                <th className="px-3 py-2 font-medium">{props.formTitleColumnLabel}</th>
                <th className="px-3 py-2 font-medium">{props.formSlugColumnLabel}</th>
                <th className="px-3 py-2 font-medium">{props.statusLabel}</th>
                <th className="px-3 py-2 font-medium">{props.revisionColumnLabel}</th>
                <th className="px-3 py-2 font-medium" />
              </tr>
            </thead>
            <tbody>
              {forms.map((form) => (
                <tr key={form.id} className="border-t border-border align-middle">
                  <td className="px-3 py-2">{form.definition.title}</td>
                  <td className="px-3 py-2 font-mono text-xs text-muted-foreground">{form.slug}</td>
                  <td className="px-3 py-2">
                    <span className="rounded bg-muted px-1.5 py-0.5 text-xs">
                      {statusText(props, form.status)}
                    </span>
                  </td>
                  <td className="px-3 py-2">{form.revision}</td>
                  <td className="px-3 py-2">
                    <div className="flex flex-wrap justify-end gap-1.5">
                      <Button size="sm" variant="outline" onClick={() => onEdit(form)}>
                        {props.editLabel}
                      </Button>
                      <Button size="sm" variant="outline" onClick={() => onPublish(form)}>
                        {props.publishLabel}
                      </Button>
                      <Button size="sm" variant="outline" onClick={() => onSubmissions(form)}>
                        {props.submissionsLabel}
                      </Button>
                      {form.status === "published" ? (
                        <Button size="sm" variant="outline" onClick={() => onShare(form)}>
                          {props.shareLabel}
                        </Button>
                      ) : null}
                      {form.status === "published" ? (
                        <Button size="sm" variant="ghost" onClick={() => onArchive(form)}>
                          {props.archiveLabel}
                        </Button>
                      ) : null}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {forms.length > 0 || hasPrevious ? (
        <div className="flex items-center justify-end gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={!hasPrevious || loading}
            onClick={onPrevious}
          >
            {props.previousPageLabel}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={nextCursor === null || loading}
            onClick={onNext}
          >
            {props.nextPageLabel}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function EditorView({
  props,
  locales,
  defaultLocale,
  draft,
  onDraft,
  onField,
  onMove,
  onRemove,
  onAdd,
  onSave,
  onPublish,
  onLogic,
  onPreview,
  onRegenerate,
  canSave,
  problems,
  problemsHeading,
  passwordProtected,
  passwordSaved,
  passwordError,
  passwordLoading,
  onPassword,
}: {
  props: FormsAdminProps;
  /** Tenant locales; the first is the default the primary label input edits. */
  locales: string[];
  /** The tenant's configured default, independent of the list order. */
  defaultLocale: string;
  draft: Draft;
  onDraft: (draft: Draft) => void;
  onField: (index: number, patch: Partial<FormAdminField>) => void;
  onMove: (index: number, direction: -1 | 1) => void;
  onRemove: (index: number) => void;
  onAdd: () => void;
  onSave: () => void;
  onPublish: () => void;
  onLogic: () => void;
  /** Open the client-only draft preview; no submission is saved from there. */
  onPreview: () => void;
  /** Regenerate this draft from a description (RFC-FORM-004 §3: scoped, never destructive). */
  onRegenerate: () => void;
  /** False while the draft is one the server's validator would refuse. */
  canSave: boolean;
  /** The validator's messages, shown next to Save so a refused draft is never silent. */
  problems: string[];
  /** The validator's heading — `LogicLabels.problemsHeading`, the same sentence the logic view uses. */
  problemsHeading: string;
  /** Whether the **stored** form carries a password gate (the read projection, never the hash). */
  passwordProtected: boolean;
  passwordSaved: boolean;
  passwordError: string | null;
  passwordLoading: boolean;
  /** Set (`string`) or clear (`null`) the gate. A separate save: a credential is not part of the draft. */
  onPassword: (password: string | null) => void;
}) {
  const otherLocales = locales.filter((locale) => locale !== defaultLocale);
  const notifyEmails = Array.isArray(draft.settings.notifyEmails)
    ? (draft.settings.notifyEmails as string[]).join(", ")
    : "";
  const confirmationTrigger =
    typeof draft.settings.confirmationTrigger === "string"
      ? draft.settings.confirmationTrigger
      : "";
  const successMessage =
    typeof draft.settings.successMessage === "string" ? draft.settings.successMessage : "";
  /** §5.3's close controls. `closedMessage` is a plain string, `closeAfter` a whole number, `closeAt` local time. */
  const closedMessage =
    typeof draft.settings.closedMessage === "string" ? draft.settings.closedMessage : "";
  const closeAfter =
    typeof draft.settings.closeAfter === "number" ? String(draft.settings.closeAfter) : "";
  const closeAt = typeof draft.settings.closeAt === "string" ? draft.settings.closeAt : "";

  return (
    <div className="space-y-5">
      <div className="grid gap-3 md:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="form-title">{props.formTitleLabel}</Label>
          <Input
            id="form-title"
            value={draft.title}
            onChange={(event) => onDraft({ ...draft, title: event.target.value })}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="form-description">{props.formDescriptionLabel}</Label>
          <Input
            id="form-description"
            value={draft.description}
            onChange={(event) => onDraft({ ...draft, description: event.target.value })}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="form-notify">{props.notifyLabel}</Label>
          <Input
            id="form-notify"
            value={notifyEmails}
            placeholder={props.notifyPlaceholder}
            onChange={(event) =>
              onDraft({
                ...draft,
                settings: {
                  ...draft.settings,
                  notifyEmails: event.target.value
                    .split(",")
                    .map((address) => address.trim())
                    .filter(Boolean),
                },
              })
            }
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="form-confirm">{props.confirmationTriggerLabel}</Label>
          <Input
            id="form-confirm"
            value={confirmationTrigger}
            placeholder={props.confirmationTriggerPlaceholder}
            onChange={(event) =>
              onDraft({
                ...draft,
                settings: { ...draft.settings, confirmationTrigger: event.target.value || null },
              })
            }
          />
        </div>
        <div className="space-y-2 md:col-span-2">
          <Label htmlFor="form-success">{props.successMessageLabel}</Label>
          <Input
            id="form-success"
            value={successMessage}
            placeholder={props.savedMessage}
            onChange={(event) =>
              onDraft({
                ...draft,
                settings: { ...draft.settings, successMessage: event.target.value || null },
              })
            }
          />
        </div>

        {/* §5.3's close conditions, where they are authored. The three controls are what make "the configured
            closed message" configurable: the page they produce is the same for the cap and the date. */}
        <div className="space-y-2 md:col-span-2">
          <Label htmlFor="form-closed-message">{props.closedMessageLabel}</Label>
          <Input
            id="form-closed-message"
            value={closedMessage}
            placeholder={props.closedMessagePlaceholder}
            onChange={(event) =>
              onDraft({
                ...draft,
                settings: { ...draft.settings, closedMessage: event.target.value || null },
              })
            }
          />
          <p className="text-[11px] text-muted-foreground">{props.closedMessageHint}</p>
        </div>
        <div className="space-y-2">
          <Label htmlFor="form-close-after">{props.closeAfterLabel}</Label>
          <Input
            id="form-close-after"
            className="w-32"
            inputMode="numeric"
            placeholder={props.closeAfterPlaceholder}
            value={closeAfter}
            onChange={(event) =>
              onDraft({
                ...draft,
                settings: {
                  ...draft.settings,
                  closeAfter: closeAfterFromInput(event.target.value.replace(/[^0-9]/g, "")),
                },
              })
            }
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="form-close-at">{props.closeAtLabel}</Label>
          <Input
            id="form-close-at"
            type="datetime-local"
            value={localFromCloseAt(closeAt)}
            onChange={(event) =>
              onDraft({
                ...draft,
                settings: { ...draft.settings, closeAt: closeAtFromLocal(event.target.value) },
              })
            }
          />
          <p className="text-[11px] text-muted-foreground">{props.closeAtHint}</p>
        </div>

        {/* §5.3's password gate. It is NOT part of the draft: a credential is saved by its own request, into its own
            field, and the read projection is the only thing that comes back. Setting one needs a publish before a
            visitor sees it, because the gate is frozen with the revision like every other setting. */}
        <PasswordGateControl
          props={props}
          protectedNow={passwordProtected}
          saved={passwordSaved}
          error={passwordError}
          loading={passwordLoading}
          onSave={onPassword}
        />
      </div>

      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold">{props.fieldsHeading}</h2>
          <Button size="sm" variant="outline" onClick={onAdd}>
            {props.addFieldLabel}
          </Button>
        </div>

        <div className="space-y-3">
          {draft.fields.map((field, index) => (
            // Rows are addressed by position (move/remove), and the key changes as the operator types it, so there is
            // no stable identity to use here that would be better than the index.
            // biome-ignore lint/suspicious/noArrayIndexKey: positional editor rows
            <div key={`${field.key}-${index}`} className="rounded-md border border-border p-3">
              <div className="grid gap-2 md:grid-cols-12">
                <div className="space-y-1 md:col-span-4">
                  <Label htmlFor={`label-${index}`}>{props.fieldLabelLabel}</Label>
                  <Input
                    id={`label-${index}`}
                    value={resolveFieldLabel(field.label, defaultLocale)}
                    onChange={(event) =>
                      onField(index, {
                        label: withLocaleLabel(
                          field.label,
                          defaultLocale,
                          defaultLocale,
                          event.target.value,
                        ),
                      })
                    }
                  />
                </div>
                <div className="space-y-1 md:col-span-3">
                  <Label htmlFor={`key-${index}`}>{props.fieldKeyLabel}</Label>
                  <Input
                    id={`key-${index}`}
                    className="font-mono text-xs"
                    value={field.key}
                    onChange={(event) => onField(index, { key: event.target.value })}
                  />
                </div>
                <div className="space-y-1 md:col-span-3">
                  <Label htmlFor={`type-${index}`}>{props.fieldTypeLabel}</Label>
                  <select
                    id={`type-${index}`}
                    className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                    value={field.type}
                    onChange={(event) =>
                      onField(index, { type: event.target.value as FormAdminField["type"] })
                    }
                  >
                    {FIELD_TYPES.map((type) => (
                      <option key={type} value={type}>
                        {type}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="flex items-end gap-2 md:col-span-2">
                  <label className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={field.required === true || field.type === "consent"}
                      disabled={field.type === "consent"}
                      onChange={(event) => onField(index, { required: event.target.checked })}
                    />
                    {props.fieldRequiredLabel}
                  </label>
                </div>
              </div>

              {field.type === "select" || field.type === "multiselect" ? (
                <div className="mt-2 space-y-1">
                  <Label htmlFor={`options-${index}`}>{props.optionsLabel}</Label>
                  <textarea
                    id={`options-${index}`}
                    rows={3}
                    className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                    placeholder={props.fieldOptionsPlaceholder}
                    value={(field.options ?? []).map((option) => option.label).join("\n")}
                    onChange={(event) =>
                      onField(index, {
                        options: event.target.value
                          .split("\n")
                          .map((line) => line.trim())
                          .filter(Boolean)
                          .map((label) => ({
                            value: label.toLowerCase().replace(/[^a-z0-9]+/g, "_"),
                            label,
                          })),
                      })
                    }
                  />
                </div>
              ) : null}

              {otherLocales.length > 0 ? (
                <details className="mt-2">
                  <summary className="cursor-pointer text-xs text-muted-foreground">
                    {filled(props.translationsSummaryTemplate, {
                      locales: otherLocales.join(", "),
                    })}
                  </summary>
                  <div className="mt-2 grid gap-2 md:grid-cols-2">
                    {otherLocales.map((locale) => (
                      <div key={locale} className="space-y-1">
                        <Label htmlFor={`label-${index}-${locale}`}>{locale}</Label>
                        <Input
                          id={`label-${index}-${locale}`}
                          value={resolveFieldLabel(field.label, locale)}
                          onChange={(event) =>
                            onField(index, {
                              label: withLocaleLabel(
                                field.label,
                                defaultLocale,
                                locale,
                                event.target.value,
                              ),
                            })
                          }
                        />
                      </div>
                    ))}
                  </div>
                </details>
              ) : null}

              {field.type === "consent" ? (
                <ConsentRecordsHint props={props} version={field.consent?.version ?? "v1"} />
              ) : null}

              <div className="mt-2 flex flex-wrap justify-end gap-1.5">
                <Button size="sm" variant="ghost" onClick={() => onMove(index, -1)}>
                  {props.moveUpLabel}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => onMove(index, 1)}>
                  {props.moveDownLabel}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => onRemove(index)}>
                  {props.removeLabel}
                </Button>
              </div>
            </div>
          ))}
        </div>
      </div>

      {problems.length > 0 ? (
        <div
          className="rounded-md border border-destructive/40 px-3 py-2 text-sm text-destructive"
          role="alert"
        >
          <p className="font-medium">{problemsHeading}</p>
          <ul className="mt-1 list-inside list-disc text-xs">
            {problems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <Button onClick={onSave} disabled={!canSave}>
          {props.saveLabel}
        </Button>
        <Button variant="outline" onClick={onPublish} disabled={!canSave}>
          {props.publishLabel}
        </Button>
        <Button variant="outline" onClick={onLogic}>
          {props.logicAction}
        </Button>
        <Button variant="outline" onClick={onPreview}>
          {props.previewAction}
        </Button>
        <Button variant="outline" onClick={onRegenerate}>
          {props.regenerateAction}
        </Button>
      </div>
    </div>
  );
}

function SubmissionsView({
  props,
  form,
  page,
  presets,
  presetsError,
  loading,
  error,
  usage,
  usageError,
  bulkResult,
  bulkLoading,
  bulkError,
  retentionSaved,
  retentionError,
  retentionLoading,
  status,
  search,
  fromDate,
  toDate,
  tagFilter,
  selected,
  expanded,
  hasNextPage,
  hasPreviousPage,
  onNextPage,
  onPreviousPage,
  onStatus,
  onSearch,
  onFromDate,
  onToDate,
  onTagFilter,
  onApplyFilter,
  onClearFilter,
  onToggleSelected,
  onSelectAll,
  onClearSelection,
  onBulk,
  onTag,
  onForceDelete,
  onSaveRetention,
  onExpand,
  onArchive,
  onExport,
  onSavePreset,
  onDeletePreset,
  onRetryPresets,
  reloadWithTag,
}: {
  props: FormsAdminProps;
  form: FormAdminRow;
  page: FormSubmissionPage | null;
  presets: FormExportPreset[];
  presetsError: string | null;
  loading: boolean;
  error: string | null;
  usage: UploadUsage | null;
  usageError: string | null;
  bulkResult: FormSubmissionBulkResult | null;
  bulkLoading: boolean;
  bulkError: string | null;
  retentionSaved: boolean;
  retentionError: string | null;
  /** True while a retention save is in flight: the panel disables its button so one click is one write. */
  retentionLoading: boolean;
  status: string;
  search: string;
  fromDate: string;
  toDate: string;
  /** One label filter (§6), beside the search and the date window. */
  tagFilter: string;
  selected: string[];
  expanded: string | null;
  hasNextPage: boolean;
  hasPreviousPage: boolean;
  onNextPage: () => void;
  onPreviousPage: () => void;
  onStatus: (status: string) => void;
  onSearch: (value: string) => void;
  onFromDate: (value: string) => void;
  onToDate: (value: string) => void;
  onTagFilter: (value: string) => void;
  /** Applies the search box, the label and the date window as one request (one intent, one query). */
  onApplyFilter: () => void;
  /** Clears every filter, including the status badge — the "back to everything" affordance. */
  onClearFilter: () => void;
  onToggleSelected: (id: string, next: boolean) => void;
  onSelectAll: (ids: string[]) => void;
  onClearSelection: () => void;
  onBulk: (action: FormSubmissionBulkAction) => void;
  /** Apply labels to the selection (RFC-FORM-003 §6); the panel passes the bar's parsed tags through. */
  onTag: (input: { action: "tag" | "untag"; tags: string[] }) => void;
  /** Delete the selection including settled rows, recording the settlement in the trail. */
  onForceDelete: () => void;
  onSaveRetention: (days: number | null) => void;
  /** Filters the list by one label; the chip in the table and the box in the filter row share this. */
  reloadWithTag: (tag: string) => void;
  onExpand: (id: string) => void;
  onArchive: (id: string) => void;
  onExport: (preset?: string) => void;
  onSavePreset: (preset: {
    name: string;
    columns: "all" | "contact";
    statuses?: string[];
    from?: string;
    to?: string;
    lastDays?: number;
  }) => void;
  onDeletePreset: (key: string) => void;
  onRetryPresets: () => void;
}) {
  const items = page?.items ?? [];
  const counts = page?.counts ?? null;
  const retention = page?.retention ?? null;
  const [preset, setPreset] = useState("");
  const [presetName, setPresetName] = useState("");
  const [presetColumns, setPresetColumns] = useState<"all" | "contact">("all");
  const [presetStatuses, setPresetStatuses] = useState<string[]>(DEFAULT_PRESET_STATUSES);
  const [presetFrom, setPresetFrom] = useState("");
  const [presetTo, setPresetTo] = useState("");
  const [presetDays, setPresetDays] = useState("");
  const selectedPreset = presets.find((entry) => entry.key === preset) ?? null;
  // The range rule is refused in the panel rather than sent as a query that returns nothing: an empty table must
  // never be the answer to "did I break the filter". The module answers "reversed?"; the label bundle says what to do.
  const rangeProblem = dateRangeProblem(fromDate, toDate) ? props.rangeFromAfterToMessage : null;
  const pageIds = items.map((row) => row.id);
  const allOnPageSelected = pageIds.length > 0 && pageIds.every((id) => selected.includes(id));
  // Label each row with the revision it was validated against; fall back to the current definition only when the
  // snapshot could not be resolved (e.g. a row from outside this form's history).
  const labelsFor = (row: FormSubmissionRow): Map<string, string> => {
    const pinned = page?.definitions?.[`${row.formId}:${row.formVersion}`];
    const fields = pinned?.fields ?? form.definition.fields;
    return new Map(fields.map((field) => [field.key, labelOf(field)]));
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div className="space-y-1">
          <h2 className="text-sm font-semibold">{form.definition.title}</h2>
          <p className="font-mono text-xs text-muted-foreground">
            {filled(props.submissionsMetaTemplate, {
              slug: form.slug,
              revision: form.revision,
              status: statusText(props, form.status),
            })}
          </p>
        </div>
        <div className="flex items-end gap-2">
          <div className="space-y-1">
            <Label htmlFor="submission-status">{props.statusLabel}</Label>
            <select
              id="submission-status"
              className="h-10 rounded-md border border-input bg-background px-3 py-2 text-sm"
              value={status}
              onChange={(event) => onStatus(event.target.value)}
            >
              <option value="">{props.allStatusLabel}</option>
              <option value="submitted">{props.statusSubmittedLabel}</option>
              {/* A real lifecycle status, not a filter value: half-finished rows are counted and listed. */}
              <option value="partial">{props.statusPartialLabel}</option>
              <option value="awaiting_payment">{props.statusAwaitingPaymentLabel}</option>
              <option value="paid">{props.statusPaidLabel}</option>
              <option value="spam">{props.statusSpamLabel}</option>
            </select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="submission-preset">{props.exportPresetLabel}</Label>
            <select
              id="submission-preset"
              className="h-10 rounded-md border border-input bg-background px-3 py-2 text-sm"
              value={preset}
              onChange={(event) => setPreset(event.target.value)}
            >
              {/* Not "completed": the default set is submitted + paid + awaiting_payment — a response whose checkout
                  was abandoned is still a response, just unpaid. Partial and spam are separate filters. */}
              <option value="">{props.exportPresetDefaultLabel}</option>
              {presets.map((entry) => (
                <option key={entry.key} value={entry.key}>
                  {entry.name}
                </option>
              ))}
            </select>
            {selectedPreset ? (
              <p className="text-xs text-muted-foreground" data-preset-summary>
                {presetSummaryText(props, selectedPreset)}
              </p>
            ) : null}
          </div>
          <Button variant="outline" onClick={() => onExport(preset || undefined)}>
            {props.exportLabel}
          </Button>
          {selectedPreset ? (
            <Button
              variant="ghost"
              onClick={() => {
                onDeletePreset(selectedPreset.key);
                setPreset("");
              }}
            >
              {props.deletePresetAction}
            </Button>
          ) : null}
        </div>
      </div>

      {presetsError ? (
        <p
          className="rounded-md border border-destructive/40 px-3 py-2 text-sm text-destructive"
          role="alert"
        >
          {presetsError}{" "}
          <button type="button" className="underline" onClick={onRetryPresets}>
            {props.retryAction}
          </button>
        </p>
      ) : null}

      {/* Search + date window (RFC-FORM-003 §6). One form, one submit: the operator states an intent and the list
          answers it, instead of firing a request per keystroke against a table that may hold 10k rows. */}
      <form
        className="flex flex-wrap items-end gap-2 rounded-md border border-border p-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (rangeProblem) return;
          onApplyFilter();
        }}
        data-submission-filter
      >
        <div className="space-y-1">
          <Label htmlFor="submission-search">{props.searchAnswersLabel}</Label>
          <Input
            id="submission-search"
            className="w-56"
            value={search}
            placeholder={props.searchAnswersPlaceholder}
            onChange={(event) => onSearch(event.target.value)}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="submission-from">{props.fromLabel}</Label>
          <Input
            id="submission-from"
            type="date"
            value={fromDate}
            onChange={(event) => onFromDate(event.target.value)}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="submission-to">{props.toLabel}</Label>
          <Input
            id="submission-to"
            type="date"
            value={toDate}
            onChange={(event) => onToDate(event.target.value)}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="submission-tag">{props.tagLabel}</Label>
          <Input
            id="submission-tag"
            className="w-40"
            value={tagFilter}
            placeholder={props.tagPlaceholder}
            onChange={(event) => onTagFilter(event.target.value)}
          />
        </div>
        <Button type="submit" variant="outline" disabled={rangeProblem !== null}>
          {props.applyFilterAction}
        </Button>
        <Button type="button" variant="ghost" onClick={onClearFilter}>
          {props.clearFilterAction}
        </Button>
        {rangeProblem ? (
          <p className="basis-full text-xs text-destructive" role="alert">
            {rangeProblem}
          </p>
        ) : null}
        <p className="basis-full text-[11px] text-muted-foreground">{props.searchHint}</p>
      </form>

      {counts ? (
        <div className="flex flex-wrap gap-2 text-xs" data-submission-counts>
          {(
            [
              ["submitted", counts.submitted],
              ["partial", counts.partial],
              ["awaiting_payment", counts.awaiting_payment],
              ["paid", counts.paid],
              ["spam", counts.spam],
            ] as const
          ).map(([key, value]) => (
            <button
              key={key}
              type="button"
              className={`rounded border px-2 py-0.5 ${
                status === key ? "border-foreground bg-muted font-medium" : "border-border"
              }`}
              onClick={() => onStatus(status === key ? "" : key)}
            >
              {statusText(props, key)} {value}
            </button>
          ))}
          <span className="px-1 py-0.5 text-muted-foreground">
            {filled(props.totalCountTemplate, { count: counts.total })}
          </span>
        </div>
      ) : null}

      <FormRetentionPanel
        retention={retention}
        usage={usage}
        usageError={usageError}
        retentionDays={retention?.retentionDays ?? null}
        partialRetentionDays={
          typeof form.definition.settings?.partialCapture?.retentionDays === "number"
            ? form.definition.settings.partialCapture.retentionDays
            : null
        }
        saving={retentionLoading}
        saved={retentionSaved}
        error={retentionError}
        onSave={onSaveRetention}
        labels={props}
      />

      <SubmissionBulkBar
        selectedCount={selected.length}
        busy={bulkLoading}
        result={bulkResult}
        error={bulkError}
        onAction={onBulk}
        onTag={onTag}
        onForceDelete={onForceDelete}
        onClear={onClearSelection}
        labels={props}
      />

      <form
        className="flex flex-wrap items-end gap-2 rounded-md border border-border p-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (!presetName.trim()) return;
          // Absolute bounds win over the rolling window: the contract refuses both, and a UI that sent both would be
          // asking the server to pick. `to` is inclusive in the UI, exclusive in the query — end of day.
          const from = presetFrom
            ? new Date(`${presetFrom}T00:00:00.000Z`).toISOString()
            : undefined;
          const to = presetTo ? new Date(`${presetTo}T23:59:59.999Z`).toISOString() : undefined;
          onSavePreset({
            name: presetName.trim(),
            columns: presetColumns,
            statuses: presetStatuses,
            ...(from || to ? { ...(from ? { from } : {}), ...(to ? { to } : {}) } : {}),
            ...(!from && !to && Number(presetDays) > 0 ? { lastDays: Number(presetDays) } : {}),
          });
          setPresetName("");
          setPresetDays("");
          setPresetFrom("");
          setPresetTo("");
        }}
      >
        <div className="space-y-1">
          <Label htmlFor="preset-name">{props.presetNameLabel}</Label>
          <Input
            id="preset-name"
            value={presetName}
            placeholder={props.presetNamePlaceholder}
            onChange={(event) => setPresetName(event.target.value)}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="preset-columns">{props.presetColumnsLabel}</Label>
          <select
            id="preset-columns"
            className="h-10 rounded-md border border-input bg-background px-3 py-2 text-sm"
            value={presetColumns}
            onChange={(event) =>
              setPresetColumns(event.target.value === "contact" ? "contact" : "all")
            }
          >
            <option value="all">{props.presetColumnsAllLabel}</option>
            <option value="contact">{props.presetColumnsContactLabel}</option>
          </select>
        </div>
        <fieldset className="space-y-1">
          <legend className="text-sm font-medium">{props.presetStatusesLegend}</legend>
          <div className="flex flex-wrap gap-2 text-xs">
            {EXPORT_STATUS_OPTIONS.map((status) => (
              <label key={status} className="flex items-center gap-1">
                <input
                  type="checkbox"
                  checked={presetStatuses.includes(status)}
                  onChange={(event) =>
                    setPresetStatuses((current) =>
                      event.target.checked
                        ? [...current, status]
                        : current.filter((entry) => entry !== status),
                    )
                  }
                />
                {statusText(props, status)}
              </label>
            ))}
          </div>
        </fieldset>
        <div className="space-y-1">
          <Label htmlFor="preset-days">{props.presetDaysLabel}</Label>
          <Input
            id="preset-days"
            className="w-24"
            inputMode="numeric"
            value={presetDays}
            placeholder={props.presetDaysPlaceholder}
            onChange={(event) => setPresetDays(event.target.value.replace(/[^0-9]/g, ""))}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="preset-from">{props.presetFromLabel}</Label>
          <Input
            id="preset-from"
            type="date"
            value={presetFrom}
            onChange={(event) => setPresetFrom(event.target.value)}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="preset-to">{props.presetToLabel}</Label>
          <Input
            id="preset-to"
            type="date"
            value={presetTo}
            onChange={(event) => setPresetTo(event.target.value)}
          />
        </div>
        <Button
          type="submit"
          variant="outline"
          disabled={!presetName.trim() || presetStatuses.length === 0}
        >
          {props.savePresetAction}
        </Button>
      </form>

      {error ? (
        <p
          className="rounded-md border border-destructive/40 px-3 py-2 text-sm text-destructive"
          role="alert"
        >
          {error}
        </p>
      ) : null}
      {loading ? <p className="text-sm text-muted-foreground">…</p> : null}
      {!loading && items.length === 0 ? (
        <p className="text-sm text-muted-foreground">{props.noSubmissionsLabel}</p>
      ) : null}

      {items.length > 0 ? (
        <div className="overflow-x-auto rounded-md border border-border">
          <table className="w-full text-sm">
            <thead className="bg-muted/50 text-left">
              <tr>
                <th className="w-10 px-3 py-2 font-medium">
                  <input
                    type="checkbox"
                    aria-label={props.selectAllAriaLabel}
                    checked={allOnPageSelected}
                    onChange={(event) =>
                      event.target.checked ? onSelectAll(pageIds) : onClearSelection()
                    }
                  />
                </th>
                <th className="px-3 py-2 font-medium">{props.receivedLabel}</th>
                <th className="px-3 py-2 font-medium">{props.statusLabel}</th>
                <th className="px-3 py-2 font-medium">{props.tagsColumnLabel}</th>
                <th className="px-3 py-2 font-medium" />
              </tr>
            </thead>
            <tbody>
              {items.map((row) => (
                <tr key={row.id} className="border-t border-border align-top">
                  <td className="px-3 py-2">
                    <input
                      type="checkbox"
                      aria-label={filled(props.selectRowAriaTemplate, {
                        at: new Date(row.createdAt).toLocaleString(),
                      })}
                      checked={selected.includes(row.id)}
                      onChange={(event) => onToggleSelected(row.id, event.target.checked)}
                    />
                  </td>
                  <td className="px-3 py-2">
                    <button
                      type="button"
                      className="text-left underline-offset-2 hover:underline"
                      onClick={() => onExpand(row.id)}
                    >
                      {new Date(row.createdAt).toLocaleString()}
                    </button>
                    <span className="ml-2 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                      {filled(props.revisionBadgeTemplate, { revision: row.formVersion })}
                    </span>
                    {expanded === row.id ? (
                      <dl className="mt-2 space-y-1">
                        {Object.entries(row.data).map(([key, value]) => (
                          <div key={key} className="grid grid-cols-[minmax(8rem,auto)_1fr] gap-2">
                            <dt className="text-xs text-muted-foreground">
                              {labelsFor(row).get(key) ?? key}
                            </dt>
                            <dd className="break-words text-sm">{formatAnswer(value, props)}</dd>
                          </div>
                        ))}
                        {row.consentVersion ? (
                          <div className="grid grid-cols-[minmax(8rem,auto)_1fr] gap-2">
                            <dt className="text-xs text-muted-foreground">
                              {props.consentColumnLabel}
                            </dt>
                            <dd className="text-sm">{row.consentVersion}</dd>
                          </div>
                        ) : null}
                      </dl>
                    ) : null}
                  </td>
                  <td className="px-3 py-2">
                    <span className="rounded bg-muted px-1.5 py-0.5 text-xs">
                      {statusText(props, row.status)}
                    </span>
                  </td>
                  <td className="px-3 py-2">
                    {/* The row's labels (RFC-FORM-003 §6): a chip each, and "—" so an untagged row does not read as a
                        rendering gap. Clicking one filters the list by it, which is what makes labels navigable. */}
                    {row.tags.length === 0 ? (
                      <span className="text-xs text-muted-foreground">—</span>
                    ) : (
                      <span className="flex flex-wrap gap-1">
                        {row.tags.map((tag) => (
                          <button
                            key={tag}
                            type="button"
                            className="rounded border border-border px-1.5 py-0.5 text-[11px] hover:bg-muted"
                            data-submission-tag={tag}
                            onClick={() => {
                              onTagFilter(tag);
                              reloadWithTag(tag);
                            }}
                          >
                            {tag}
                          </button>
                        ))}
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2 text-right">
                    <Button size="sm" variant="ghost" onClick={() => onArchive(row.id)}>
                      {props.archiveLabel}
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {items.length > 0 || hasPreviousPage ? (
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={loading || !hasPreviousPage}
            onClick={onPreviousPage}
          >
            {props.previousPageLabel}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={loading || !hasNextPage}
            onClick={onNextPage}
          >
            {props.nextPageLabel}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/**
 * The password gate's control (RFC-FORM-003 §5.3).
 *
 * A separate save from the draft, on purpose: a credential is not a field of the document the editor posts, and the
 * one thing the client ever learns back is `passwordProtected`. "Remove password" is its own button because removing a
 * gate is a different intent from "save an empty string", which the wire refuses.
 */
function PasswordGateControl({
  props,
  protectedNow,
  saved,
  error,
  loading,
  onSave,
}: {
  props: FormsAdminProps;
  protectedNow: boolean;
  saved: boolean;
  error: string | null;
  loading: boolean;
  onSave: (password: string | null) => void;
}) {
  const [password, setPassword] = useState("");
  const tooShort = password.length > 0 && password.length < FORM_PASSWORD_MIN_LENGTH;
  return (
    <div className="space-y-2 rounded-md border border-border p-3 md:col-span-2" data-password-gate>
      <Label htmlFor="form-password-gate">{props.passwordGateLabel}</Label>
      <p className="text-[11px] text-muted-foreground">
        {protectedNow ? props.passwordGateProtectedHint : props.passwordGateOpenHint}
      </p>
      <div className="flex flex-wrap items-end gap-2">
        <Input
          id="form-password-gate"
          type="password"
          autoComplete="new-password"
          className="w-64"
          placeholder={
            protectedNow ? props.passwordGateReplacePlaceholder : props.passwordGateNewPlaceholder
          }
          value={password}
          onChange={(event) => setPassword(event.target.value)}
        />
        <Button
          type="button"
          variant="outline"
          disabled={loading || password.length === 0}
          onClick={() => {
            onSave(password);
            setPassword("");
          }}
        >
          {props.passwordGateSaveAction}
        </Button>
        {protectedNow ? (
          <Button type="button" variant="ghost" disabled={loading} onClick={() => onSave(null)}>
            {props.passwordGateRemoveAction}
          </Button>
        ) : null}
      </div>
      {tooShort ? (
        <p className="text-[11px] text-destructive" role="alert">
          {filled(props.passwordGateTooShortTemplate, { min: FORM_PASSWORD_MIN_LENGTH })}
        </p>
      ) : null}
      {saved ? (
        <p className="text-[11px] text-muted-foreground" role="status">
          {props.passwordGateSavedMessage}
        </p>
      ) : null}
      {error ? (
        <p className="text-[11px] text-destructive" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** Set one locale's label, promoting a plain string to a locale map when a translation is added. */ function withLocaleLabel(
  label: string | Record<string, string> | undefined,
  defaultLocale: string,
  locale: string,
  value: string,
): Record<string, string> {
  const map = typeof label === "string" ? { [defaultLocale]: label } : { ...(label ?? {}) };
  map[locale] = value;
  return map;
}

/**
 * The preset picker's one line: columns · statuses · window.
 *
 * `presetSummaryParts` answers which parts; every word and the separator come from the label bundle, so a store can
 * reword the summary without touching the model.
 */
function presetSummaryText(props: FormsAdminProps, preset: FormExportPreset): string {
  const parts = presetSummaryParts(preset);
  const columns =
    parts.columns === "contact" ? props.presetColumnsContactLabel : props.presetColumnsAllLabel;
  const statuses =
    parts.statuses.length > 0
      ? parts.statuses.map((code) => statusText(props, code)).join("/")
      : props.presetDefaultStatusLabel;
  const range =
    parts.range.kind === "lastDays"
      ? filled(props.presetLastDaysTemplate, { days: parts.range.days })
      : parts.range.kind === "range"
        ? props.presetDateRangeLabel
        : props.presetNoDateLimitLabel;
  return [columns, statuses, range].join(props.presetSummarySeparator);
}

/**
 * Interpolate a label template's `{token}` placeholders with data.
 *
 * The sentence is the document's; the value is the server's. An unknown token is left as written, so a typo shows
 * itself in review instead of silently deleting a word.
 */
function filled(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in values ? String(values[key]) : match,
  );
}

/** A lifecycle status is a code on the wire and a word on screen; the label bundle owns the word. */
function statusText(props: FormsAdminProps, status: string): string {
  switch (status) {
    case "submitted":
      return props.statusSubmittedLabel;
    case "partial":
      return props.statusPartialLabel;
    case "awaiting_payment":
      return props.statusAwaitingPaymentLabel;
    case "paid":
      return props.statusPaidLabel;
    case "spam":
      return props.statusSpamLabel;
    default:
      return status;
  }
}

/**
 * The consent explainer around the stored shape.
 *
 * The shape (`{ granted, version, at }`) is rendered as code, so the template is split at `{shape}` and the two
 * halves are label text; `{version}` is the record's value.
 */
function ConsentRecordsHint({ props, version }: { props: FormsAdminProps; version: string }) {
  const [before = "", after = ""] = props.consentRecordsHintTemplate.split("{shape}");
  return (
    <p className="mt-2 text-xs text-muted-foreground">
      {before}
      <code>{"{ granted, version, at }"}</code>
      {filled(after, { version })}
    </p>
  );
}

function formatAnswer(value: unknown, props: FormsAdminProps): string {
  if (value === null || value === undefined) return "—";
  if (Array.isArray(value)) return value.join(", ");
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (typeof record.granted === "boolean") {
      return record.granted
        ? filled(props.answerGrantedTemplate, { version: String(record.version ?? "") })
        : props.answerNotGrantedLabel;
    }
    return JSON.stringify(record);
  }
  return String(value);
}
