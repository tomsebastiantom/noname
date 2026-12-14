import { verdictFor } from "../../admin/components/workflows/model";
import {
  cancelWorkflowRun,
  createWorkflowDraft,
  isMissingRoute,
  loadWorkflowAudiences,
  loadWorkflowCapabilities,
  loadWorkflowDocuments,
  loadWorkflowRun,
  loadWorkflowRuns,
  publishWorkflowDocument,
  type RunListQuery,
  resumeWorkflowRun,
  startWorkflowRun,
  validateWorkflowDraft,
} from "../../admin/components/workflows/wire";
import { formatApiError } from "../../lib/api";
import { ADMIN_STATE } from "../admin-state";
import type { CatalogActionHandler } from "./types";

/**
 * Workflow admin actions — the panel family's only way to the API (no `fetch` in a catalog component).
 *
 * Every read writes `$state` the components read; every write re-reads the definitions (or run detail) so the
 * operator sees the server's answer. Notices are structured (`WorkflowNotice` / `WorkflowRunNotice`) and mapped to
 * layout-owned copy in the component, so the handler never owns a sentence.
 */
const STATE = ADMIN_STATE.workflows;

export type WorkflowNotice =
  | { kind: "newDraft" }
  | { kind: "savedDraft"; version: number }
  | { kind: "savedPublished"; version: number }
  | { kind: "published"; name: string; version: number }
  | { kind: "runStarted"; runId: string; status: string }
  | { kind: "runFailed"; runId: string; error: string | null };

export type WorkflowRunNotice = "resumed" | "cancelled";

export const workflowActions = {
  loadWorkflowsAdmin: (async (_params, setState) => {
    setState(STATE.loading, true);
    setState(STATE.error, null);
    setState(STATE.audienceProblem, null);
    await Promise.all([
      (async () => {
        try {
          const [capabilities, definitions] = await Promise.all([
            loadWorkflowCapabilities(),
            loadWorkflowDocuments(),
          ]);
          setState(STATE.capabilities, capabilities);
          setState(STATE.definitions, definitions.definitions);
        } catch (cause) {
          setState(STATE.error, formatApiError(cause));
        }
      })(),
      (async () => {
        try {
          setState(STATE.audiences, await loadWorkflowAudiences());
        } catch (cause) {
          setState(STATE.audiences, []);
          setState(STATE.audienceProblem, formatApiError(cause));
        }
      })(),
    ]);
    setState(STATE.loading, false);
  }) satisfies CatalogActionHandler,

  refreshWorkflowDefinitions: (async (_params, setState) => {
    setState(STATE.error, null);
    try {
      const definitions = await loadWorkflowDocuments();
      setState(STATE.definitions, definitions.definitions);
    } catch (cause) {
      setState(STATE.error, formatApiError(cause));
    }
  }) satisfies CatalogActionHandler,

  validateWorkflowDraft: (async (params, setState) => {
    const { document, revision } = (params ?? {}) as {
      document?: Record<string, unknown>;
      revision?: number;
    };
    if (!document) return;
    try {
      const result = await validateWorkflowDraft(document);
      setState(STATE.verdict, verdictFor(revision ?? 0, result));
    } catch (cause) {
      setState(STATE.verdict, null);
      setState(STATE.error, formatApiError(cause));
    }
  }) satisfies CatalogActionHandler,

  createWorkflowDraft: (async (params, setState) => {
    const { document, publish } = (params ?? {}) as {
      document?: Record<string, unknown>;
      publish?: boolean;
    };
    if (!document) return;
    setState(STATE.error, null);
    setState(STATE.notice, null);
    try {
      const created = await createWorkflowDraft(document);
      const final = publish ? await publishWorkflowDocument(created.id) : created;
      const definitions = await loadWorkflowDocuments();
      setState(STATE.definitions, definitions.definitions);
      setState(STATE.selectedDefinitionId, final.id);
      setState(
        STATE.notice,
        publish
          ? { kind: "savedPublished", version: created.version }
          : { kind: "savedDraft", version: created.version },
      );
    } catch (cause) {
      setState(STATE.error, formatApiError(cause));
    }
  }) satisfies CatalogActionHandler,

  publishWorkflowDocument: (async (params, setState) => {
    const { id } = (params ?? {}) as { id?: string };
    if (!id) return;
    setState(STATE.error, null);
    setState(STATE.notice, null);
    try {
      const published = await publishWorkflowDocument(id);
      const definitions = await loadWorkflowDocuments();
      setState(STATE.definitions, definitions.definitions);
      setState(STATE.notice, {
        kind: "published",
        name: published.name,
        version: published.version,
      });
    } catch (cause) {
      setState(STATE.error, formatApiError(cause));
    }
  }) satisfies CatalogActionHandler,

  startWorkflowRun: (async (params, setState) => {
    const { name, to, userId } = (params ?? {}) as {
      name?: string;
      to?: string;
      userId?: string;
    };
    if (!name || !to?.trim()) return;
    setState(STATE.error, null);
    setState(STATE.notice, null);
    try {
      const view = await startWorkflowRun(name, {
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
};
