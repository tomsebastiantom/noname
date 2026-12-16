import { ApiFailureError, formatApiError } from "../../lib/api";
import { ADMIN_STATE } from "../admin-state";
import { verdictFor } from "../workflows/model";
import {
  cancelWorkflowRun,
  createWorkflowDraft,
  generateWorkflowDraft,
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
} from "../workflows/wire";
import type { CatalogActionHandler } from "./types";

/**
 * Workflow admin actions — the panel family's only way to the API (no `fetch` in a catalog component).
 *
 * Every read writes `$state` the components read; every write re-reads the definitions (or run detail) so the
 * operator sees the server's answer. Notices are structured (`WorkflowNotice` / `WorkflowRunNotice`) and mapped to
 * layout-owned copy in the component, so the handler never owns a sentence.
 */
const STATE = ADMIN_STATE.workflows;

/** The server's coded refusal is kept beside its message so the panel can render layout-owned copy for known codes. */
function refusalCode(cause: unknown): string | null {
  return cause instanceof ApiFailureError ? cause.code : null;
}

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
    setState(STATE.errorCode, null);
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

  refreshWorkflowDocuments: (async (_params, setState) => {
    setState(STATE.error, null);
    try {
      const definitions = await loadWorkflowDocuments();
      setState(STATE.definitions, definitions.definitions);
    } catch (cause) {
      setState(STATE.error, formatApiError(cause));
      setState(STATE.errorCode, refusalCode(cause));
    }
  }) satisfies CatalogActionHandler,

  validateWorkflowDraft: (async (params, setState) => {
    const { document, revision } = (params ?? {}) as {
      document?: Record<string, unknown>;
      revision?: number;
    };
    if (!document) return;
    setState(STATE.error, null);
    setState(STATE.errorCode, null);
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
    setState(STATE.errorCode, null);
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
      setState(STATE.errorCode, refusalCode(cause));
    }
  }) satisfies CatalogActionHandler,

  publishWorkflowDocument: (async (params, setState) => {
    const { id } = (params ?? {}) as { id?: string };
    if (!id) return;
    setState(STATE.error, null);
    setState(STATE.errorCode, null);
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
      setState(STATE.errorCode, refusalCode(cause));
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
