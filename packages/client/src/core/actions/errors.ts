import type {
  ErrorIssue,
  ErrorIssueDetail,
  ErrorIssueStatus,
  ErrorIssueStatusUpdate,
} from "@noname/contracts";
import {
  fetchErrorIssue,
  fetchErrorIssues,
  type ErrorIssueFilters,
  updateErrorIssueStatus,
} from "../../data/errors";
import { ApiFailureError } from "../../lib/api";
import { ADMIN_STATE } from "../admin-state";
import {
  ActionPager,
  applyPagerQuery,
  nextPagerPage,
  pageCursors,
  previousPagerPage,
  reloadOrFirst,
} from "./action-pager";
import type { CatalogActionHandler } from "./types";

/** Stable codes for failures without a server message; the Errors panel maps them to labels. */
export const ERROR_ERROR_CODES = {
  load: "errors.loadFailed",
  detail: "errors.detailLoadFailed",
  notFound: "errors.notFound",
  status: "errors.statusFailed",
} as const;

const STATE = ADMIN_STATE.errors;

function filterText(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function queryFromParams(params: unknown): ErrorIssueFilters {
  const record = params && typeof params === "object" ? (params as Record<string, unknown>) : {};
  const q = filterText(record.q);
  const type = filterText(record.type);
  const route = filterText(record.route);
  const release = filterText(record.release);
  const service = filterText(record.service);
  const status =
    record.status === "open" || record.status === "resolved" || record.status === "snoozed"
      ? record.status
      : undefined;
  return {
    ...(filterText(record.from) ? { from: filterText(record.from) } : {}),
    ...(filterText(record.to) ? { to: filterText(record.to) } : {}),
    ...(q ? { q } : {}),
    ...(type ? { type } : {}),
    ...(route ? { route } : {}),
    ...(status ? { status } : {}),
    ...(release ? { release } : {}),
    ...(service ? { service } : {}),
  };
}

const errorsPager = new ActionPager<ErrorIssue, ErrorIssueFilters>(
  async ({ query, cursor, limit, signal }) =>
    fetchErrorIssues(query, {
      ...(cursor !== null ? { cursor } : {}),
      ...(limit !== undefined ? { limit } : {}),
      signal,
    }),
  (state, setState) => {
    setState(STATE.issues, [...state.items]);
    setState(STATE.nextCursor, state.nextCursor);
    setState(STATE.pageCursors, pageCursors(state));
    setState(STATE.loading, state.loading);
    setState(STATE.error, state.error ? ERROR_ERROR_CODES.load : null);
  },
);

let detailRequestToken = 0;

/** Test-only reset of the module-scoped pager and detail request race guard. */
export function resetErrorsPagerForTests(): void {
  errorsPager.reset();
  detailRequestToken = 0;
}

export const errorsActions = {
  loadErrorsAdmin: (async (params, setState) => {
    const query = queryFromParams(params);
    setState(STATE.error, null);
    setState(STATE.loading, true);
    try {
      const pager = errorsPager.attach(setState, query);
      // A filter change resets to page one; the mount/refresh path reloads the current page.
      await applyPagerQuery(pager, query, "reload");
    } finally {
      setState(STATE.loading, false);
    }
  }) satisfies CatalogActionHandler,

  nextErrorsPage: (async (_params, setState) => {
    setState(STATE.loading, true);
    try {
      await nextPagerPage(errorsPager, setState);
    } finally {
      setState(STATE.loading, false);
    }
  }) satisfies CatalogActionHandler,

  previousErrorsPage: (async (_params, setState) => {
    setState(STATE.loading, true);
    try {
      await previousPagerPage(errorsPager, setState);
    } finally {
      setState(STATE.loading, false);
    }
  }) satisfies CatalogActionHandler,

  loadErrorDetail: (async (params, setState) => {
    const record = params && typeof params === "object" ? (params as Record<string, unknown>) : {};
    const issueId = filterText(record.issueId);
    if (!issueId) return;
    const token = ++detailRequestToken;
    const filters: ErrorIssueFilters = {
      ...(filterText(record.from) ? { from: filterText(record.from) } : {}),
      ...(filterText(record.to) ? { to: filterText(record.to) } : {}),
    };
    setState(STATE.selectedIssueId, issueId);
    setState(STATE.detail, null);
    setState(STATE.detailError, null);
    setState(STATE.statusError, null);
    setState(STATE.detailLoading, true);
    try {
      const detail: ErrorIssueDetail = await fetchErrorIssue(issueId, filters);
      if (token !== detailRequestToken) return;
      setState(STATE.detail, detail);
    } catch (err) {
      if (token !== detailRequestToken) return;
      setState(
        STATE.detailError,
        err instanceof ApiFailureError && (err.code === "NOT_FOUND" || err.code === "HTTP_404")
          ? ERROR_ERROR_CODES.notFound
          : ERROR_ERROR_CODES.detail,
      );
    } finally {
      if (token === detailRequestToken) setState(STATE.detailLoading, false);
    }
  }) satisfies CatalogActionHandler,

  setErrorIssueStatus: (async (params, setState, currentState) => {
    const record = params && typeof params === "object" ? (params as Record<string, unknown>) : {};
    const issueId = filterText(record.issueId);
    const status = record.status;
    if (!issueId || (status !== "open" && status !== "resolved" && status !== "snoozed")) {
      return;
    }
    const snoozedUntil = filterText(record.snoozedUntil);
    if (status === "snoozed" && !snoozedUntil) return;
    const update: ErrorIssueStatusUpdate = {
      status: status as ErrorIssueStatus,
      ...(status === "snoozed" ? { snoozedUntil: snoozedUntil as string } : {}),
    };
    setState(STATE.statusError, null);
    setState(STATE.statusLoading, true);
    try {
      const from = filterText(record.from);
      const to = filterText(record.to);
      const issue =
        from || to
          ? await updateErrorIssueStatus(issueId, update, {
              ...(from ? { from } : {}),
              ...(to ? { to } : {}),
            })
          : await updateErrorIssueStatus(issueId, update);
      const state = currentState ?? {};
      const detail = state[STATE.detail] as ErrorIssueDetail | null | undefined;
      if (detail && detail.issue.issueId === issueId) {
        setState(STATE.detail, {
          issue,
          occurrences: detail.occurrences,
        } satisfies ErrorIssueDetail);
      }
      const issues = state[STATE.issues] as ErrorIssue[] | undefined;
      if (Array.isArray(issues)) {
        setState(
          STATE.issues,
          issues.map((item) => (item.issueId === issueId ? issue : item)),
        );
      }
      const query = errorsPager.current?.getState().query;
      if (query) await reloadOrFirst(errorsPager, setState, query);
    } catch {
      setState(STATE.statusError, ERROR_ERROR_CODES.status);
    } finally {
      setState(STATE.statusLoading, false);
    }
  }) satisfies CatalogActionHandler,
};
