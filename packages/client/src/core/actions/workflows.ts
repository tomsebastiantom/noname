import type { WorkflowDto } from "@noname/contracts/workflows";
import { ApiFailureError, formatApiError } from "../../lib/api";
import { ADMIN_STATE } from "../admin-state";
import { verdictFor } from "../workflows/model";
import {
  cancelWorkflowRun,
  createWorkflow,
  generateWorkflowDraft,
  isMissingRoute,
  loadWorkflow,
  loadWorkflowAudiences,
  loadWorkflowCapabilities,
  loadWorkflowRun,
  loadWorkflowRuns,
  loadWorkflows,
  publishWorkflow,
  type RunListQuery,
  resumeWorkflowRun,
  retireWorkflowVersion,
  saveWorkflowDraft,
  startWorkflowRun,
  validateWorkflowDraft,
} from "../workflows/wire";
import {
  ActionPager,
  applyPagerQuery,
  nextPagerPage,
  pageCursors,
  previousPagerPage,
  reloadOrFirst,
} from "./action-pager";
import type { CatalogActionHandler } from "./types";

/**
 * Workflow admin actions — the panel family's only way to the API (no `fetch` in a catalog component).
 *
 * Every read writes `$state` the components read; every write re-reads the workflow it changed (and the list) so the
 * operator sees the server's answer. Notices are structured (`WorkflowNotice` / `WorkflowRunNotice`) and mapped to
 * layout-owned copy in the component, so the handler never owns a sentence.
 *
 * Identity (Option A) is the immutable workflow id: every write names `workflowId`, never the display label. S1 has one
 * working draft: `saveWorkflowDraft` updates it in place, `publishWorkflow` freezes it as the next numbered version.
 */
const STATE = ADMIN_STATE.workflows;

/** The server's coded refusal is kept beside its message so the panel can render layout-owned copy for known codes. */
function refusalCode(cause: unknown): string | null {
  return cause instanceof ApiFailureError ? cause.code : null;
}

export type WorkflowNotice =
  | { kind: "savedDraft" }
  | { kind: "published"; name: string; version: number }
  | { kind: "retired"; version: number }
  | { kind: "runStarted"; runId: string; status: string }
  | { kind: "runFailed"; runId: string; error: string | null };

export type WorkflowRunNotice = "resumed" | "cancelled";

type WorkflowListQuery = { limit?: number };

/**
 * The workflow-list pager: `CursorPager` owns the cursor stack, the generation/abort guard and the
 * preserve-on-failure state. Capabilities and audiences stay outside this page (they are bounded reads).
 */
const workflowListPager = new ActionPager<WorkflowDto, WorkflowListQuery>(
  async ({ cursor, limit, signal }) => {
    const page = await loadWorkflows(
      {
        ...(limit !== undefined ? { limit } : {}),
        ...(cursor !== null ? { cursor } : {}),
      },
      signal ? { signal } : {},
    );
    return { items: page.items, nextCursor: page.nextCursor };
  },
  (state, setState) => {
    setState(STATE.workflows, state.loading && state.items.length === 0 ? null : [...state.items]);
    setState(STATE.listNextCursor, state.nextCursor);
    setState(STATE.listCursors, pageCursors(state));
    setState(STATE.error, state.error ? formatApiError(state.error) : null);
    setState(STATE.errorCode, refusalCode(state.error));
  },
);

/** Test-only reset of the module-scoped pager between action tests. */
export function resetWorkflowPagerForTests(): void {
  workflowListPager.reset();
}

export const workflowActions = {
  /** The list page: capabilities, one row per workflow, and the audiences the builder's picker offers. */
  loadWorkflowsAdmin: (async (params, setState) => {
    void params;
    setState(STATE.loading, true);
    setState(STATE.error, null);
    setState(STATE.errorCode, null);
    setState(STATE.audienceProblem, null);
    const pager = workflowListPager.attach(setState, {});
    try {
      const [list, capabilities, audiences] = await Promise.allSettled([
        applyPagerQuery(pager, {}),
        loadWorkflowCapabilities(),
        loadWorkflowAudiences(),
      ]);
      void list;
      if (capabilities.status === "fulfilled") {
        setState(STATE.capabilities, capabilities.value);
      }
      if (audiences.status === "fulfilled") {
        setState(STATE.audiences, audiences.value);
      } else {
        setState(STATE.audiences, []);
        setState(STATE.audienceProblem, formatApiError(audiences.reason));
      }
      // The list mirror owns its own error; a capability refusal is reported beside it without
      // discarding the current page or its cursor history.
      const listError = pager.getState().error;
      const capabilityError = capabilities.status === "rejected" ? capabilities.reason : null;
      setState(
        STATE.error,
        listError
          ? formatApiError(listError)
          : capabilityError
            ? formatApiError(capabilityError)
            : null,
      );
      setState(
        STATE.errorCode,
        refusalCode(listError) ?? (capabilityError ? refusalCode(capabilityError) : null),
      );
    } finally {
      setState(STATE.loading, false);
    }
  }) satisfies CatalogActionHandler,

  nextWorkflowsPage: (async (_params, setState) => {
    setState(STATE.loading, true);
    try {
      await nextPagerPage(workflowListPager, setState);
    } finally {
      setState(STATE.loading, false);
    }
  }) satisfies CatalogActionHandler,

  previousWorkflowsPage: (async (_params, setState) => {
    setState(STATE.loading, true);
    try {
      await previousPagerPage(workflowListPager, setState);
    } finally {
      setState(STATE.loading, false);
    }
  }) satisfies CatalogActionHandler,

  refreshWorkflows: (async (_params, setState) => {
    setState(STATE.error, null);
    setState(STATE.errorCode, null);
    await reloadOrFirst(workflowListPager, setState, {});
  }) satisfies CatalogActionHandler,

  /** The dedicated editor page: one workflow by id, its versions nested. */
  loadWorkflowCurrent: (async (params, setState) => {
    const { workflowId } = (params ?? {}) as { workflowId?: string };
    if (!workflowId) return;
    setState(STATE.currentLoading, true);
    setState(STATE.error, null);
    setState(STATE.errorCode, null);
    try {
      setState(STATE.current, await loadWorkflow(workflowId));
      const capabilities = await loadWorkflowCapabilities();
      setState(STATE.capabilities, capabilities);
    } catch (cause) {
      setState(STATE.current, null);
      setState(STATE.error, formatApiError(cause));
      setState(STATE.errorCode, refusalCode(cause));
    } finally {
      setState(STATE.currentLoading, false);
    }
  }) satisfies CatalogActionHandler,

  validateWorkflowDraft: (async (params, setState) => {
    const { document, revision, workflowId } = (params ?? {}) as {
      document?: Record<string, unknown>;
      revision?: number;
      workflowId?: string;
    };
    if (!document) return;
    setState(STATE.error, null);
    setState(STATE.errorCode, null);
    try {
      const result = await validateWorkflowDraft(document, workflowId ? { workflowId } : {});
      setState(STATE.verdict, verdictFor(revision ?? 0, result));
    } catch (cause) {
      setState(STATE.verdict, null);
      setState(STATE.error, formatApiError(cause));
    }
  }) satisfies CatalogActionHandler,

  /** Create a workflow with its first working draft (new id, duplicates allowed), then open its editor page. */
  createWorkflow: (async (params, setState) => {
    const { document } = (params ?? {}) as { document?: Record<string, unknown> };
    if (!document) return;
    setState(STATE.error, null);
    setState(STATE.errorCode, null);
    setState(STATE.notice, null);
    try {
      const created = await createWorkflow(document);
      setState(STATE.current, created);
      setState(STATE.createdWorkflowId, created.id);
      setState(STATE.notice, { kind: "savedDraft" } satisfies WorkflowNotice);
    } catch (cause) {
      setState(STATE.error, formatApiError(cause));
      setState(STATE.errorCode, refusalCode(cause));
    }
  }) satisfies CatalogActionHandler,

  /** S1: save the one working draft in place. No version is allocated; the live version stays untouched. */
  saveWorkflowDraft: (async (params, setState) => {
    const { workflowId, document } = (params ?? {}) as {
      workflowId?: string;
      document?: Record<string, unknown>;
    };
    if (!workflowId || !document) return;
    setState(STATE.error, null);
    setState(STATE.errorCode, null);
    setState(STATE.notice, null);
    try {
      const saved = await saveWorkflowDraft(workflowId, document);
      setState(STATE.current, saved);
      setState(STATE.notice, { kind: "savedDraft" } satisfies WorkflowNotice);
    } catch (cause) {
      setState(STATE.error, formatApiError(cause));
      setState(STATE.errorCode, refusalCode(cause));
    }
  }) satisfies CatalogActionHandler,

  /** Publish the working draft: freeze it as the next numbered version and make it live. */
  publishWorkflow: (async (params, setState) => {
    const { workflowId } = (params ?? {}) as { workflowId?: string };
    if (!workflowId) return;
    setState(STATE.error, null);
    setState(STATE.errorCode, null);
    setState(STATE.notice, null);
    try {
      const published = await publishWorkflow(workflowId);
      setState(STATE.current, published);
      const live = published.versions
        .filter((version) => version.status === "published")
        .sort((left, right) => right.version - left.version)[0];
      setState(STATE.notice, {
        kind: "published",
        name: published.name,
        version: live?.version ?? 0,
      } satisfies WorkflowNotice);
    } catch (cause) {
      setState(STATE.error, formatApiError(cause));
      setState(STATE.errorCode, refusalCode(cause));
    }
  }) satisfies CatalogActionHandler,

  retireWorkflowVersion: (async (params, setState) => {
    const { workflowId, versionId } = (params ?? {}) as {
      workflowId?: string;
      versionId?: string;
    };
    if (!workflowId || !versionId) return;
    setState(STATE.error, null);
    setState(STATE.errorCode, null);
    try {
      const result = await retireWorkflowVersion(workflowId, versionId);
      const current = await loadWorkflow(workflowId);
      setState(STATE.current, current);
      setState(STATE.notice, {
        kind: "retired",
        version: result.definition.version,
      } satisfies WorkflowNotice);
    } catch (cause) {
      setState(STATE.error, formatApiError(cause));
      setState(STATE.errorCode, refusalCode(cause));
    }
  }) satisfies CatalogActionHandler,

  startWorkflowRun: (async (params, setState) => {
    const { workflowId, to, userId } = (params ?? {}) as {
      workflowId?: string;
      to?: string;
      userId?: string;
    };
    if (!workflowId || !to?.trim()) return;
    setState(STATE.error, null);
    setState(STATE.notice, null);
    try {
      const view = await startWorkflowRun(workflowId, {
        to: to.trim(),
        ...(userId?.trim() ? { userId: userId.trim() } : {}),
      });
      setState(STATE.startedRunId, view.run.id);
      setState(
        STATE.notice,
        view.run.status === "failed"
          ? {
              kind: "runFailed",
              runId: view.run.id,
              error: view.run.error ?? null,
            }
          : { kind: "runStarted", runId: view.run.id, status: view.run.status },
      );
    } catch (cause) {
      setState(STATE.error, formatApiError(cause));
    }
  }) satisfies CatalogActionHandler,

  loadWorkflowRuns: (async (params, setState) => {
    // The page request is `{workflowId?, status?, limit?, cursor?}`; the response is the typed
    // cursor page `{items, nextCursor}`. Navigation/cursor history belongs to RunHistory's pager.
    const query = (params ?? {}) as RunListQuery;
    setState(STATE.runsLoading, true);
    setState(STATE.runsError, null);
    setState(STATE.runsMissing, false);
    try {
      setState(STATE.runs, await loadWorkflowRuns(query));
    } catch (cause) {
      if (isMissingRoute(cause)) {
        setState(STATE.runsMissing, true);
        setState(STATE.runs, null);
      } else {
        setState(STATE.runsError, formatApiError(cause));
        setState(STATE.runs, null);
      }
    } finally {
      setState(STATE.runsLoading, false);
    }
  }) satisfies CatalogActionHandler,

  loadWorkflowRun: (async (params, setState) => {
    const { id } = (params ?? {}) as { id?: string };
    const trimmed = id?.trim();
    if (!trimmed) return;
    setState(STATE.runDetailLoading, true);
    setState(STATE.runDetailError, null);
    setState(STATE.runNotice, null);
    try {
      setState(STATE.runDetail, await loadWorkflowRun(trimmed));
    } catch (cause) {
      setState(STATE.runDetail, null);
      setState(STATE.runDetailError, formatApiError(cause));
    } finally {
      setState(STATE.runDetailLoading, false);
    }
  }) satisfies CatalogActionHandler,

  resumeWorkflowRun: (async (params, setState) => {
    const { id } = (params ?? {}) as { id?: string };
    if (!id) return;
    setState(STATE.runNotice, null);
    try {
      setState(STATE.runDetail, await resumeWorkflowRun(id));
      setState(STATE.runNotice, "resumed" satisfies WorkflowRunNotice);
    } catch (cause) {
      setState(STATE.runDetailError, formatApiError(cause));
    }
  }) satisfies CatalogActionHandler,

  cancelWorkflowRun: (async (params, setState) => {
    const { id } = (params ?? {}) as { id?: string };
    if (!id) return;
    setState(STATE.runNotice, null);
    try {
      setState(STATE.runDetail, await cancelWorkflowRun(id));
      setState(STATE.runNotice, "cancelled" satisfies WorkflowRunNotice);
    } catch (cause) {
      setState(STATE.runDetailError, formatApiError(cause));
    }
  }) satisfies CatalogActionHandler,

  /**
   * Ask the server for a validated workflow proposal (DECISION-WORKFLOW-AUTHORING-UX D7). The proposal is stored in
   * state for the panel to show and apply to its draft; no workflow row is written. Errors are kept as a formatted
   * message here (with the server's code) and the component renders the sentence from the layout labels.
   */
  generateWorkflowProposal: (async (params, setState) => {
    const { prompt, base } = (params ?? {}) as {
      prompt?: string;
      base?: Record<string, unknown>;
    };
    if (!prompt?.trim()) return;
    setState(STATE.aiError, null);
    setState(STATE.aiProposal, null);
    setState(STATE.aiLoading, true);
    try {
      setState(STATE.aiProposal, await generateWorkflowDraft(prompt.trim(), base));
    } catch (cause) {
      setState(STATE.aiError, formatApiError(cause));
    } finally {
      setState(STATE.aiLoading, false);
    }
  }) satisfies CatalogActionHandler,
};
