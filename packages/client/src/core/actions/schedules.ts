import {
  type ScheduleDefinitionDto,
  type ScheduleViewDto,
  schedulePath,
  scheduleRouteTable,
} from "@noname/contracts";
import { apiFetchDataParsed, apiFetchVoid } from "../../lib/api";
import { buildPageUrl, CursorPager } from "../../lib/pagination";
import { ADMIN_STATE } from "../admin-state";
import { actionError } from "./action-error";
import { applyPagerQuery } from "./action-pager";
import type { CatalogActionHandler } from "./types";

/**
 * Schedule actions — read, run, pause, adjust.
 *
 * There is deliberately no "create schedule" action: definitions live in `definitions.ts` because a schedule is
 * behaviour and behaviour is reviewed. The panel says so instead of offering a form that could never be honest.
 */
const STATE = ADMIN_STATE.schedules;

type ScheduleListState = {
  items: ScheduleViewDto[];
  nextCursor: string | null;
  definitions: ScheduleDefinitionDto[];
  pageCursors: Array<string | null>;
};

let schedulePager: CursorPager<ScheduleViewDto, Record<string, never>> | null = null;
let scheduleSink: ((path: string, value: unknown) => void) | null = null;
let scheduleUnsubscribe: (() => void) | null = null;
let scheduleDefinitions: ScheduleDefinitionDto[] = [];

function mirrorScheduleState(): void {
  if (!schedulePager || !scheduleSink) return;
  const state = schedulePager.getState();
  scheduleSink(STATE.list, {
    items: [...state.items],
    nextCursor: state.nextCursor,
    definitions: scheduleDefinitions,
    pageCursors:
      state.currentCursor === null && state.previousCursors.length === 0
        ? [null]
        : [
            ...state.previousCursors,
            ...(state.currentCursor === null ? [] : [state.currentCursor]),
          ],
  } satisfies ScheduleListState);
  scheduleSink(STATE.listError, state.error ? messageOf(state.error) : null);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function attachSchedulePager(setState: (path: string, value: unknown) => void) {
  scheduleSink = setState;
  if (!schedulePager) {
    schedulePager = new CursorPager<ScheduleViewDto, Record<string, never>>({
      query: {},
      fetchPage: async ({ cursor, limit, signal }) => {
        const page = await apiFetchDataParsed(
          buildPageUrl(scheduleRouteTable.list.path, {
            ...(limit !== undefined ? { limit } : {}),
            ...(cursor !== null ? { cursor } : {}),
          }),
          scheduleRouteTable.list.response,
          signal ? { signal } : {},
        );
        scheduleDefinitions = page.definitions;
        return { items: page.items, nextCursor: page.nextCursor };
      },
    });
  }
  if (!scheduleUnsubscribe) {
    const pager = schedulePager;
    scheduleUnsubscribe = pager.subscribe(() => mirrorScheduleState());
  }
  return schedulePager;
}

/** Test-only reset of the module-scoped pager between action tests. */
export function resetSchedulePagerForTests(): void {
  schedulePager?.dispose();
  schedulePager = null;
  scheduleSink = null;
  scheduleUnsubscribe = null;
  scheduleDefinitions = [];
}

/** Stable codes for failures without a server message; `SchedulesAdmin` maps them to its label props. */
export const SCHEDULE_ERROR_CODES = {
  load: "schedules.loadFailed",
  run: "schedules.runFailed",
  pause: "schedules.pauseFailed",
  pattern: "schedules.patternChangeFailed",
  dryRun: "schedules.dryRunChangeFailed",
  create: "schedules.createFailed",
  delete: "schedules.deleteFailed",
} as const;

export type ScheduleNotice =
  | { kind: "ran"; name: string; items: number; dryRun: boolean }
  | { kind: "paused"; name: string; paused: boolean }
  | { kind: "rescheduled"; pattern: string }
  | { kind: "dryRunChanged"; dryRun: boolean }
  | { kind: "scheduled"; definition: string; pattern: string }
  | { kind: "deleted" };

async function loadSchedules(setState: (path: string, value: unknown) => void): Promise<void> {
  setState(STATE.loading, true);
  setState(STATE.listError, null);
  try {
    const pager = attachSchedulePager(setState);
    // First load starts at page one; a refresh (mount, write or explicit reload) keeps the current
    // page and history. The shared pager preserves them on failure and stores the error.
    await applyPagerQuery(pager, {}, "reload");
    setState(STATE.listError, pager.getState().error ? SCHEDULE_ERROR_CODES.load : null);
  } finally {
    setState(STATE.loading, false);
  }
}

async function changeSchedulePage(
  direction: "next" | "previous",
  setState: (path: string, value: unknown) => void,
): Promise<void> {
  setState(STATE.loading, true);
  setState(STATE.listError, null);
  try {
    const pager = attachSchedulePager(setState);
    await (direction === "next" ? pager.next() : pager.previous());
    setState(STATE.listError, pager.getState().error ? SCHEDULE_ERROR_CODES.load : null);
  } finally {
    setState(STATE.loading, false);
  }
}

export const scheduleActions = {
  loadSchedules: (async (_params, setState) => {
    await loadSchedules(setState);
  }) satisfies CatalogActionHandler,

  nextSchedulePage: (async (_params, setState) => {
    await changeSchedulePage("next", setState);
  }) satisfies CatalogActionHandler,

  previousSchedulePage: (async (_params, setState) => {
    await changeSchedulePage("previous", setState);
  }) satisfies CatalogActionHandler,

  runSchedule: (async (params, setState) => {
    const name = String((params as { id?: string }).id ?? "");
    if (!name) return;
    setState(STATE.notice, null);
    try {
      // The run result is parsed like every other schedule response (CON-01).
      const result = await apiFetchDataParsed(
        schedulePath(scheduleRouteTable.run, { id: name }),
        scheduleRouteTable.run.response,
        { method: "POST" },
      );
      setState(STATE.notice, {
        kind: "ran",
        name,
        items: result.items,
        dryRun: result.dryRun,
      } satisfies ScheduleNotice);
      await loadSchedules(setState);
    } catch (cause) {
      setState(STATE.error, actionError(cause, SCHEDULE_ERROR_CODES.run));
    }
  }) satisfies CatalogActionHandler,

  pauseSchedule: (async (params, setState) => {
    const { id: name, paused } = params as { id?: string; paused?: boolean };
    if (!name) return;
    try {
      await apiFetchVoid(
        schedulePath(paused ? scheduleRouteTable.pause : scheduleRouteTable.resume, { id: name }),
        { method: "POST" },
      );
      setState(STATE.notice, {
        kind: "paused",
        name,
        paused: Boolean(paused),
      } satisfies ScheduleNotice);
      await loadSchedules(setState);
    } catch (cause) {
      setState(STATE.error, actionError(cause, SCHEDULE_ERROR_CODES.pause));
    }
  }) satisfies CatalogActionHandler,

  setSchedulePattern: (async (params, setState) => {
    const { id: name, pattern } = params as { id?: string; pattern?: string | null };
    if (!name) return;
    try {
      await apiFetchVoid(schedulePath(scheduleRouteTable.pattern, { id: name }), {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pattern: pattern?.trim() ? pattern.trim() : null }),
      });
      setState(STATE.notice, {
        kind: "rescheduled",
        pattern: String(pattern),
      } satisfies ScheduleNotice);
      await loadSchedules(setState);
    } catch (cause) {
      setState(STATE.error, actionError(cause, SCHEDULE_ERROR_CODES.pattern));
    }
  }) satisfies CatalogActionHandler,

  setScheduleDryRun: (async (params, setState) => {
    const { id: name, dryRun } = params as { id?: string; dryRun?: boolean };
    if (!name) return;
    try {
      await apiFetchVoid(schedulePath(scheduleRouteTable.dryRun, { id: name }), {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dryRun: Boolean(dryRun) }),
      });
      setState(STATE.notice, {
        kind: "dryRunChanged",
        dryRun: Boolean(dryRun),
      } satisfies ScheduleNotice);
      await loadSchedules(setState);
    } catch (cause) {
      setState(STATE.error, actionError(cause, SCHEDULE_ERROR_CODES.dryRun));
    }
  }) satisfies CatalogActionHandler,
};

export const scheduleCreateActions = {
  createSchedule: (async (params, setState) => {
    const { definition, pattern, label } = params as {
      definition?: string;
      pattern?: string;
      label?: string;
    };
    if (!definition || !pattern) return;
    try {
      await apiFetchVoid(scheduleRouteTable.create.path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ definition, pattern, label: label?.trim() || undefined }),
      });
      setState(STATE.notice, {
        kind: "scheduled",
        definition,
        pattern,
      } satisfies ScheduleNotice);
      await loadSchedules(setState);
    } catch (cause) {
      setState(STATE.error, actionError(cause, SCHEDULE_ERROR_CODES.create));
    }
  }) satisfies CatalogActionHandler,

  deleteSchedule: (async (params, setState) => {
    const { id, confirmMessage } = params as { id?: string; confirmMessage?: string };
    if (!id) return;
    if (!confirmMessage || !window.confirm(confirmMessage)) return;
    try {
      await apiFetchVoid(schedulePath(scheduleRouteTable.remove, { id }), { method: "DELETE" });
      setState(STATE.notice, { kind: "deleted" } satisfies ScheduleNotice);
      await loadSchedules(setState);
    } catch (cause) {
      setState(STATE.error, actionError(cause, SCHEDULE_ERROR_CODES.delete));
    }
  }) satisfies CatalogActionHandler,
};
