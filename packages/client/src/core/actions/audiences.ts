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
  listAudiencesWithVersions,
  validateAudienceVersion,
} from "../../data/audiences";
import { listLayoutSummariesPage } from "../../documents/layout-entries";
import { CursorPager } from "../../lib/pagination";
import { ADMIN_STATE } from "../admin-state";
import type { AudienceDefinition } from "../../data/audiences";
import type { CatalogActionHandler, CatalogSetState } from "./types";

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

let definitionsPager: CursorPager<AudienceDefinition, Record<string, never>> | null = null;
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
      : [
          ...state.previousCursors,
          ...(state.currentCursor === null ? [] : [state.currentCursor]),
        ],
  );
  definitionsSink(ADMIN_STATE.audiences.loading, state.loading);
  definitionsSink(
    ADMIN_STATE.audiences.error,
    state.error ? message(state.error) : null,
  );
}

function attachDefinitionsPager(setState: CatalogSetState) {
  definitionsSink = setState;
  if (!definitionsPager) {
    definitionsPager = new CursorPager<AudienceDefinition, Record<string, never>>({
      query: {},
      fetchPage: async ({ cursor, limit }) =>
        listAudiencesWithVersions({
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

async function refreshDefinitions(setState: CatalogSetState): Promise<void> {
  await attachDefinitionsPager(setState).reload();
}

/** Test-only reset of the module-scoped pager between action tests. */
export function resetAudienceDefinitionsPagerForTests(): void {
  definitionsPager?.dispose();
  definitionsPager = null;
  definitionsSink = null;
  definitionsUnsubscribe = null;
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

  loadAudienceBindings: (async (params, setState) => {
    const { audienceKey } = params as { audienceKey: string };
    setState(ADMIN_STATE.audiences.error, null);
    setState(ADMIN_STATE.audiences.performance, null);
    try {
      const [bindings, layoutPage] = await Promise.all([
        listAllExperienceBindings(audienceKey),
        // Kept at the previous 200-row ceiling for now. The audience binding picker does not yet
        // render `nextCursor` (tracked residual); the Route editor picker is fully paged.
        listLayoutSummariesPage({ status: "published", limit: 200 }),
      ]);
      setState(ADMIN_STATE.audiences.bindings, bindings);
      // Only published finite variants are selectable; drafts cannot be targeted.
      setState(ADMIN_STATE.audiences.layouts, layoutPage.items);
    } catch (error) {
      setState(ADMIN_STATE.audiences.bindings, []);
      setState(ADMIN_STATE.audiences.layouts, []);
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
