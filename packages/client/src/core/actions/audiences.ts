import type { AudienceDefinitionSummary, AudienceDefinitionVersion } from "../../data/audiences";
import {
  activateAudienceVersion,
  activateExperienceBinding,
  archiveAudience,
  createAudience,
  createAudienceVersion,
  createExperienceBinding,
  fetchAudiencePerformance,
  listActivityTypes,
  listAllExperienceBindings,
  listAudiences,
  listAudienceVersionsPage,
  validateAudienceVersion,
} from "../../data/audiences";
import { CursorPager, type CursorPagerState } from "../../lib/pagination";
import { ADMIN_STATE } from "../admin-state";
import {
  ActionPager,
  applyPagerQuery,
  nextPagerPage,
  pageCursors,
  previousPagerPage,
} from "./action-pager";
import type { CatalogActionHandler, CatalogSetState } from "./types";

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

let definitionsPager: CursorPager<AudienceDefinitionSummary, Record<string, never>> | null = null;
let definitionsSink: ((path: string, value: unknown) => void) | null = null;
let definitionsUnsubscribe: (() => void) | null = null;

function mirrorDefinitionsState(): void {
  if (!definitionsPager || !definitionsSink) return;
  const state = definitionsPager.getState();
  definitionsSink(ADMIN_STATE.audiences.definitions, [...state.items]);
  definitionsSink(ADMIN_STATE.audiences.nextCursor, state.nextCursor);
  definitionsSink(
    ADMIN_STATE.audiences.pageCursors,
    state.currentCursor === null && state.previousCursors.length === 0
      ? [null]
      : [...state.previousCursors, ...(state.currentCursor === null ? [] : [state.currentCursor])],
  );
  definitionsSink(ADMIN_STATE.audiences.loading, state.loading);
  definitionsSink(ADMIN_STATE.audiences.error, state.error ? message(state.error) : null);
}

function attachDefinitionsPager(setState: CatalogSetState) {
  definitionsSink = setState;
  if (!definitionsPager) {
    definitionsPager = new CursorPager<AudienceDefinitionSummary, Record<string, never>>({
      query: {},
      fetchPage: async ({ cursor, limit }) =>
        listAudiences({
          ...(limit !== undefined ? { limit } : {}),
          ...(cursor !== null ? { cursor } : {}),
        }),
    });
  }
  if (!definitionsUnsubscribe) {
    const pager = definitionsPager;
    definitionsUnsubscribe = pager.subscribe(() => mirrorDefinitionsState());
  }
  return definitionsPager;
}

type AudienceVersionsQuery = { audienceKey: string };

function mirrorVersionsState(
  state: CursorPagerState<AudienceDefinitionVersion, AudienceVersionsQuery>,
  setState: CatalogSetState,
): void {
  setState(ADMIN_STATE.audiences.versions, [...state.items]);
  setState(ADMIN_STATE.audiences.versionsNextCursor, state.nextCursor);
  setState(ADMIN_STATE.audiences.versionsPageCursors, pageCursors(state));
  setState(ADMIN_STATE.audiences.versionsLoading, state.loading);
  setState(ADMIN_STATE.audiences.versionsError, state.error ? message(state.error) : null);
  setState(ADMIN_STATE.audiences.versionsAudienceKey, state.query.audienceKey);
}

const audienceVersionsPager = new ActionPager<AudienceDefinitionVersion, AudienceVersionsQuery>(
  ({ query, cursor, limit }) =>
    listAudienceVersionsPage(query.audienceKey, {
      ...(limit !== undefined ? { limit } : {}),
      ...(cursor !== null ? { cursor } : {}),
    }),
  mirrorVersionsState,
);

async function refreshAudienceVersions(
  setState: CatalogSetState,
  audienceKey: string,
): Promise<void> {
  const pager = audienceVersionsPager.current;
  if (!pager || pager.getState().query.audienceKey !== audienceKey) return;
  audienceVersionsPager.attach(setState, { audienceKey });
  await pager.reload();
}

async function refreshDefinitions(setState: CatalogSetState): Promise<void> {
  await attachDefinitionsPager(setState).reload();
}

/** Test-only reset of the module-scoped pager between action tests. */
export function resetAudienceDefinitionsPagerForTests(): void {
  definitionsPager?.dispose();
  definitionsPager = null;
  definitionsSink = null;
  definitionsUnsubscribe = null;
  audienceVersionsPager.reset();
}

export const audienceActions = {
  loadAudiencesAdmin: (async (_params, setState) => {
    const pager = attachDefinitionsPager(setState);
    try {
      const [, activityTypes] = await Promise.all([pager.loadFirst(), listActivityTypes()]);
      setState(ADMIN_STATE.audiences.activityTypes, activityTypes);
    } catch (error) {
      setState(ADMIN_STATE.audiences.activityTypes, []);
      setState(ADMIN_STATE.audiences.error, message(error));
    }
  }) satisfies CatalogActionHandler,

  nextAudienceDefinitionsPage: (async (_params, setState) => {
    await attachDefinitionsPager(setState).next();
  }) satisfies CatalogActionHandler,

  previousAudienceDefinitionsPage: (async (_params, setState) => {
    await attachDefinitionsPager(setState).previous();
  }) satisfies CatalogActionHandler,

  loadAudienceVersions: (async (params, setState) => {
    const { audienceKey } = params as { audienceKey?: string };
    if (!audienceKey) return;
    const pager = audienceVersionsPager.attach(setState, { audienceKey });
    await applyPagerQuery(pager, { audienceKey }, "reload");
  }) satisfies CatalogActionHandler,

  nextAudienceVersionsPage: (async (_params, setState) => {
    await nextPagerPage(audienceVersionsPager, setState);
  }) satisfies CatalogActionHandler,

  previousAudienceVersionsPage: (async (_params, setState) => {
    await previousPagerPage(audienceVersionsPager, setState);
  }) satisfies CatalogActionHandler,

  loadAudienceBindings: (async (params, setState) => {
    const { audienceKey } = params as { audienceKey: string };
    setState(ADMIN_STATE.audiences.error, null);
    setState(ADMIN_STATE.audiences.performance, null);
    try {
      const bindings = await listAllExperienceBindings(audienceKey);
      setState(ADMIN_STATE.audiences.bindings, bindings);
    } catch (error) {
      setState(ADMIN_STATE.audiences.bindings, []);
      setState(ADMIN_STATE.audiences.error, message(error));
    }
  }) satisfies CatalogActionHandler,

  createAudience: (async (params, setState) => {
    const { key } = params as { key: string };
    await createAudience(key);
    await refreshDefinitions(setState);
  }) satisfies CatalogActionHandler,

  createAudienceVersion: (async (params, setState) => {
    const { audienceKey, ...input } = params as {
      audienceKey: string;
      activityType: string;
      activityVersion: number;
      condition: unknown;
      action: "assign" | "remove";
      expiry: { afterMs: number } | { untilRevoked: true };
    };
    await createAudienceVersion(audienceKey, input as Parameters<typeof createAudienceVersion>[1]);
    await refreshDefinitions(setState);
    await refreshAudienceVersions(setState, audienceKey);
    setState(ADMIN_STATE.audiences.validation, null);
  }) satisfies CatalogActionHandler,

  validateAudienceVersion: (async (params, setState) => {
    const { audienceKey, version } = params as { audienceKey: string; version: number };
    setState(ADMIN_STATE.audiences.error, null);
    setState(ADMIN_STATE.audiences.validation, null);
    try {
      const result = await validateAudienceVersion(audienceKey, version);
      setState(ADMIN_STATE.audiences.validation, { ...result, audienceKey, version });
    } catch (error) {
      setState(ADMIN_STATE.audiences.error, message(error));
      throw error;
    }
  }) satisfies CatalogActionHandler,

  activateAudienceVersion: (async (params, setState) => {
    const { audienceKey, version } = params as { audienceKey: string; version: number };
    await activateAudienceVersion(audienceKey, version);
    await refreshDefinitions(setState);
    await refreshAudienceVersions(setState, audienceKey);
  }) satisfies CatalogActionHandler,

  archiveAudience: (async (params, setState) => {
    const { audienceKey } = params as { audienceKey: string };
    await archiveAudience(audienceKey);
    await refreshDefinitions(setState);
  }) satisfies CatalogActionHandler,

  createAudienceBinding: (async (params, setState) => {
    const { audienceKey, input } = params as {
      audienceKey: string;
      input: Parameters<typeof createExperienceBinding>[1];
    };
    await createExperienceBinding(audienceKey, input);
    setState(ADMIN_STATE.audiences.bindings, await listAllExperienceBindings(audienceKey));
  }) satisfies CatalogActionHandler,

  activateAudienceBinding: (async (params, setState) => {
    const { audienceKey, version } = params as { audienceKey: string; version: number };
    await activateExperienceBinding(audienceKey, version);
    setState(ADMIN_STATE.audiences.bindings, await listAllExperienceBindings(audienceKey));
  }) satisfies CatalogActionHandler,

  loadAudiencePerformance: (async (params, setState) => {
    const { audienceKey } = params as { audienceKey: string };
    try {
      const summary = await fetchAudiencePerformance(audienceKey);
      setState(ADMIN_STATE.audiences.performance, summary);
    } catch (error) {
      setState(ADMIN_STATE.audiences.performance, null);
      // Performance is intentionally optional; an absent endpoint does not block admin work.
      if (!(error instanceof Error && error.message.includes("404"))) {
        setState(ADMIN_STATE.audiences.error, message(error));
      }
    }
  }) satisfies CatalogActionHandler,
};
