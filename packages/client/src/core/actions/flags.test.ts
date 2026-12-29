import { createStateStore } from "@json-render/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN_STATE } from "../admin-state";

const hoisted = vi.hoisted(() => ({
  listFlags: vi.fn(),
  countFlags: vi.fn(),
  getFlag: vi.fn(),
  updateFlag: vi.fn(),
  archiveFlag: vi.fn(),
  previewFlag: vi.fn(),
  listFlagRevisions: vi.fn(),
  getFlagLifecycle: vi.fn(),
  setFlagOwner: vi.fn(),
  unarchiveFlag: vi.fn(),
  listFlagEvaluations: vi.fn(),
}));

vi.mock("../../data/flags", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../data/flags")>();
  return {
    ...actual,
    listFlags: hoisted.listFlags,
    countFlags: hoisted.countFlags,
    getFlag: hoisted.getFlag,
    updateFlag: hoisted.updateFlag,
    archiveFlag: hoisted.archiveFlag,
    previewFlag: hoisted.previewFlag,
    listFlagRevisions: hoisted.listFlagRevisions,
    getFlagLifecycle: hoisted.getFlagLifecycle,
    setFlagOwner: hoisted.setFlagOwner,
    unarchiveFlag: hoisted.unarchiveFlag,
    listFlagEvaluations: hoisted.listFlagEvaluations,
  };
});

import { flagActions, resetFlagDetailForTests, resetFlagsPagerForTests } from "./flags";

const FLAG = {
  id: "flag-1",
  orgId: "org-1",
  key: "checkout_v2",
  type: "boolean",
  description: "New checkout",
  defaultValue: false,
  targeting: [{ priority: 0, condition: { type: "always" }, value: false }],
  status: "active",
  schemaId: null,
  variantId: null,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
};

const UPDATED = {
  ...FLAG,
  description: "Promoted checkout",
  defaultValue: true,
  targeting: [
    { priority: 0, condition: { type: "audience", key: "recent_buyer" }, value: true },
    { priority: 1, condition: { type: "always" }, value: false },
  ],
  updatedAt: "2026-12-28T05:00:00.000Z",
};

const HISTORY_RECORD = {
  id: "eval-1",
  flagId: FLAG.id,
  orgId: FLAG.orgId,
  subjectKind: "account",
  value: true,
  matchedRule: 0,
  reason: "targeting_rule_0",
  schemaId: null,
  variantId: null,
  flagRevision: 2,
  evaluatedAt: "2026-12-28T05:00:00.000Z",
};

function captureState(initial: Record<string, unknown> = {}) {
  const state: Record<string, unknown> = { ...initial };
  const setState = vi.fn((path: string, value: unknown) => {
    state[path] = value;
  });
  return { state, setState };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

/** The handler snapshot is nested; build it the same way json-render does. */
function snapshot(entries: Record<string, unknown> = {}): Record<string, unknown> {
  const store = createStateStore({});
  for (const [path, value] of Object.entries(entries)) store.set(path, value);
  return store.getSnapshot();
}

beforeEach(() => {
  resetFlagsPagerForTests();
  resetFlagDetailForTests();
  hoisted.listFlags.mockReset().mockResolvedValue({ items: [FLAG], nextCursor: null });
  hoisted.countFlags.mockReset().mockResolvedValue(1);
  hoisted.getFlag.mockReset().mockResolvedValue(FLAG);
  hoisted.updateFlag.mockReset().mockResolvedValue(UPDATED);
  hoisted.archiveFlag.mockReset().mockResolvedValue({ ...FLAG, status: "archived" });
  hoisted.previewFlag.mockReset();
  hoisted.listFlagRevisions.mockReset().mockResolvedValue({ items: [], nextCursor: null });
  hoisted.getFlagLifecycle.mockReset();
  hoisted.setFlagOwner.mockReset();
  hoisted.unarchiveFlag.mockReset();
  hoisted.listFlagEvaluations
    .mockReset()
    .mockResolvedValue({ items: [HISTORY_RECORD], nextCursor: null });
});

describe("flag detail and history actions", () => {
  it("loads one flag by id into the selected detail state", async () => {
    const { state, setState } = captureState();

    await flagActions.loadFlagDetail({ flagId: FLAG.id }, setState);

    expect(hoisted.getFlag).toHaveBeenCalledWith(FLAG.id);
    expect(state[ADMIN_STATE.flags.selectedId]).toBe(FLAG.id);
    expect(state[ADMIN_STATE.flags.selected]).toEqual(FLAG);
    expect(state[ADMIN_STATE.flags.selectedLoading]).toBe(false);
    expect(state[ADMIN_STATE.flags.selectedError]).toBeNull();
  });

  it("keeps the detail error instead of swallowing a failed byId read", async () => {
    hoisted.getFlag.mockRejectedValueOnce(new Error("HTTP 500"));
    const { state, setState } = captureState();

    await flagActions.loadFlagDetail({ flagId: FLAG.id }, setState);

    expect(state[ADMIN_STATE.flags.selected]).toBeNull();
    expect(state[ADMIN_STATE.flags.selectedError]).toBe("HTTP 500");
    expect(state[ADMIN_STATE.flags.selectedLoading]).toBe(false);
  });

  it("clears the transient detail, history, and evaluation state on close", async () => {
    const { state, setState } = captureState();

    await flagActions.clearFlagDetail({}, setState);

    expect(state[ADMIN_STATE.flags.selectedId]).toBeNull();
    expect(state[ADMIN_STATE.flags.selected]).toBeNull();
    expect(state[ADMIN_STATE.flags.history]).toEqual([]);
    expect(state[ADMIN_STATE.flags.historyNextCursor]).toBeNull();
    expect(state[ADMIN_STATE.flags.evaluation]).toBeNull();
  });

  it("pages evaluation history through the existing evaluations endpoint", async () => {
    const secondRecord = { ...HISTORY_RECORD, id: "eval-2", reason: "default_value" };
    hoisted.listFlagEvaluations
      .mockResolvedValueOnce({ items: [HISTORY_RECORD], nextCursor: "history-next" })
      .mockResolvedValueOnce({ items: [secondRecord], nextCursor: null });
    const { state, setState } = captureState();

    await flagActions.loadFlagHistory({ flagId: FLAG.id }, setState);
    expect(hoisted.listFlagEvaluations).toHaveBeenCalledWith(FLAG.id, {});
    expect(state[ADMIN_STATE.flags.history]).toEqual([HISTORY_RECORD]);
    expect(state[ADMIN_STATE.flags.historyNextCursor]).toBe("history-next");

    await flagActions.nextFlagHistoryPage({ flagId: FLAG.id }, setState);
    expect(hoisted.listFlagEvaluations).toHaveBeenLastCalledWith(FLAG.id, {
      cursor: "history-next",
    });
    expect(state[ADMIN_STATE.flags.history]).toEqual([secondRecord]);
    expect(state[ADMIN_STATE.flags.historyNextCursor]).toBeNull();
  });

  it("refreshes the first edit-history page after a mutation with unchanged filters", async () => {
    const first = {
      id: "rev-1",
      orgId: FLAG.orgId,
      flagId: FLAG.id,
      revision: 1,
      action: "created" as const,
      actor: { type: "human", id: "alice" },
      changes: [],
      snapshot: {},
      createdAt: "2026-12-29T15:00:00.000Z",
    };
    const second = {
      ...first,
      id: "rev-2",
      revision: 2,
      action: "updated" as const,
      changes: [{ field: "description", before: "Old", after: "New" }],
    };
    hoisted.listFlagRevisions
      .mockResolvedValueOnce({ items: [first], nextCursor: null })
      .mockResolvedValueOnce({ items: [second, first], nextCursor: null });
    const { state, setState } = captureState();

    await flagActions.loadFlagRevisions({ flagId: FLAG.id }, setState);
    // Same query again is a no-op setter; only an explicit mutation refresh reloads the page.
    await flagActions.loadFlagRevisions({ flagId: FLAG.id }, setState);
    expect(hoisted.listFlagRevisions).toHaveBeenCalledTimes(1);

    await flagActions.refreshFlagRevisions({ flagId: FLAG.id }, setState);

    expect(hoisted.listFlagRevisions).toHaveBeenCalledTimes(2);
    expect(state[ADMIN_STATE.flags.revisions]).toEqual([second, first]);
  });
});

describe("flag list filter actions", () => {
  it("uses the typed filter query, fetches list and count together, and resets to page one", async () => {
    hoisted.listFlags
      .mockResolvedValueOnce({ items: [FLAG], nextCursor: "next-1" })
      .mockResolvedValueOnce({
        items: [{ ...FLAG, id: "flag-2", key: "second_flag" }],
        nextCursor: "next-2",
      })
      .mockResolvedValueOnce({ items: [FLAG], nextCursor: null });
    hoisted.countFlags.mockResolvedValue(1000);
    const { state, setState } = captureState();

    await flagActions.listFlags({ q: " checkout ", status: "active", type: "boolean" }, setState);
    expect(hoisted.listFlags).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
      { q: "checkout", status: "active", type: "boolean" },
    );
    expect(hoisted.countFlags).toHaveBeenCalledWith(
      { q: "checkout", status: "active", type: "boolean" },
      expect.any(AbortSignal),
    );
    expect(state[ADMIN_STATE.flags.total]).toBe(1000);
    expect(state[ADMIN_STATE.flags.nextCursor]).toBe("next-1");

    await flagActions.nextFlagsPage({}, setState);
    expect(state[ADMIN_STATE.flags.pageCursors]).toEqual([null, "next-1"]);

    await flagActions.listFlags({ q: "other" }, setState);
    expect(hoisted.listFlags.mock.calls[2]?.[0]).not.toHaveProperty("cursor");
    expect(hoisted.listFlags.mock.calls[2]?.[1]).toEqual({ q: "other" });
    expect(state[ADMIN_STATE.flags.pageCursors]).toEqual([null]);
    expect(state[ADMIN_STATE.flags.total]).toBe(1000);
  });

  it("retries the current filtered page and its count", async () => {
    const { state, setState } = captureState();

    await flagActions.listFlags({ status: "archived" }, setState);
    await flagActions.retryFlags({}, setState);

    expect(hoisted.listFlags).toHaveBeenCalledTimes(2);
    expect(hoisted.countFlags).toHaveBeenCalledTimes(2);
    expect(hoisted.listFlags).toHaveBeenLastCalledWith(
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
      { status: "archived" },
    );
    expect(state[ADMIN_STATE.flags.pageCursors]).toEqual([null]);
  });
});

describe("flag write actions", () => {
  it("sends the complete explicit targeting and stores the updated flag", async () => {
    const { state, setState } = captureState();
    const params = {
      flagId: FLAG.id,
      description: "Promoted checkout",
      defaultValue: true,
      targeting: UPDATED.targeting,
      schemaId: null,
      variantId: "00000000-0000-4000-8000-000000000001",
    };

    await flagActions.updateFlag(
      params,
      setState,
      snapshot({ [ADMIN_STATE.flags.selectedId]: FLAG.id }),
    );

    expect(hoisted.updateFlag).toHaveBeenCalledWith(FLAG.id, {
      description: "Promoted checkout",
      defaultValue: true,
      targeting: UPDATED.targeting,
      schemaId: null,
      variantId: "00000000-0000-4000-8000-000000000001",
    });
    expect(state[ADMIN_STATE.flags.selected]).toEqual(UPDATED);
    expect(state[ADMIN_STATE.flags.selectedId]).toBe(FLAG.id);
    expect(state[ADMIN_STATE.flags.evaluation]).toBeNull();
    expect(hoisted.listFlags).toHaveBeenCalled();
  });

  it("surfaces a failed update in state and throws for the form submit", async () => {
    hoisted.updateFlag.mockRejectedValueOnce(new Error("HTTP 409"));
    const { state, setState } = captureState();

    await expect(
      flagActions.updateFlag({ flagId: FLAG.id, defaultValue: true }, setState, snapshot()),
    ).rejects.toThrow("HTTP 409");
    expect(state[ADMIN_STATE.flags.error]).toBe("HTTP 409");
  });

  it("archives through the existing delete endpoint, flips the selected detail to archived, and clears evaluation", async () => {
    const evaluation = [
      {
        flagKey: FLAG.key,
        flagId: FLAG.id,
        value: false,
        matchedRule: null,
        reason: "default_value",
      },
    ];
    const { state, setState } = captureState({
      [ADMIN_STATE.flags.selectedId]: FLAG.id,
      [ADMIN_STATE.flags.selected]: FLAG,
      [ADMIN_STATE.flags.selectedLoading]: true,
      [ADMIN_STATE.flags.evaluation]: evaluation,
      [ADMIN_STATE.flags.evaluationLoading]: true,
    });

    await flagActions.archiveFlag(
      { flagId: FLAG.id },
      setState,
      snapshot({ [ADMIN_STATE.flags.selectedId]: FLAG.id }),
    );

    expect(hoisted.archiveFlag).toHaveBeenCalledWith(FLAG.id);
    expect(state[ADMIN_STATE.flags.selected]).toMatchObject({
      id: FLAG.id,
      status: "archived",
    });
    expect(state[ADMIN_STATE.flags.selectedLoading]).toBe(false);
    expect(state[ADMIN_STATE.flags.evaluation]).toBeNull();
    expect(state[ADMIN_STATE.flags.evaluationLoading]).toBe(false);
    expect(hoisted.listFlags).toHaveBeenCalled();
  });

  it("does not open or alter detail for a list-row toggle when nothing is selected", async () => {
    const { state, setState } = captureState();

    await flagActions.updateFlag({ flagId: FLAG.id, defaultValue: true }, setState, snapshot());

    expect(hoisted.updateFlag).toHaveBeenCalledWith(FLAG.id, { defaultValue: true });
    expect(state[ADMIN_STATE.flags.selectedId]).toBeUndefined();
    expect(state[ADMIN_STATE.flags.selected]).toBeUndefined();
    expect(setState).not.toHaveBeenCalledWith(ADMIN_STATE.flags.selectedId, expect.anything());
    expect(setState).not.toHaveBeenCalledWith(ADMIN_STATE.flags.selected, expect.anything());
    expect(setState).not.toHaveBeenCalledWith(ADMIN_STATE.flags.evaluation, expect.anything());
  });

  it("leaves another open flag's detail, history, and evaluation intact when toggling a different row", async () => {
    const openFlag = { ...FLAG, id: "flag-a" };
    const otherFlag = { ...FLAG, id: "flag-b", key: "other_flag" };
    const historyA = [{ ...HISTORY_RECORD, flagId: openFlag.id }];
    const evaluationA = [
      {
        flagKey: openFlag.key,
        flagId: openFlag.id,
        value: false,
        matchedRule: null,
        reason: "default_value",
      },
    ];
    const initial = {
      [ADMIN_STATE.flags.selectedId]: openFlag.id,
      [ADMIN_STATE.flags.selected]: openFlag,
      [ADMIN_STATE.flags.selectedError]: null,
      [ADMIN_STATE.flags.selectedLoading]: false,
      [ADMIN_STATE.flags.history]: historyA,
      [ADMIN_STATE.flags.historyNextCursor]: null,
      [ADMIN_STATE.flags.historyLoading]: false,
      [ADMIN_STATE.flags.historyError]: null,
      [ADMIN_STATE.flags.evaluation]: evaluationA,
      [ADMIN_STATE.flags.evaluationLoading]: false,
      [ADMIN_STATE.flags.evaluationError]: null,
    };
    const { state, setState } = captureState(initial);
    hoisted.updateFlag.mockResolvedValueOnce({ ...otherFlag, defaultValue: true });

    await flagActions.updateFlag(
      { flagId: otherFlag.id, defaultValue: true },
      setState,
      snapshot({ [ADMIN_STATE.flags.selectedId]: openFlag.id }),
    );

    // selectedId/selected stay A, so the keyed detail and its local draft stay mounted; history and
    // evaluation for A are untouched.
    expect(state[ADMIN_STATE.flags.selectedId]).toBe(openFlag.id);
    expect(state[ADMIN_STATE.flags.selected]).toBe(openFlag);
    expect(state[ADMIN_STATE.flags.history]).toBe(historyA);
    expect(state[ADMIN_STATE.flags.evaluation]).toBe(evaluationA);
    for (const path of [
      ADMIN_STATE.flags.selectedId,
      ADMIN_STATE.flags.selected,
      ADMIN_STATE.flags.selectedError,
      ADMIN_STATE.flags.selectedLoading,
      ADMIN_STATE.flags.history,
      ADMIN_STATE.flags.historyLoading,
      ADMIN_STATE.flags.historyError,
      ADMIN_STATE.flags.evaluation,
      ADMIN_STATE.flags.evaluationLoading,
      ADMIN_STATE.flags.evaluationError,
    ]) {
      expect(setState).not.toHaveBeenCalledWith(path, expect.anything());
    }
  });

  it("invalidates an in-flight getFlag and preview after a selected update", async () => {
    const staleDetail = deferred<unknown>();
    const staleEvaluation = deferred<unknown>();
    hoisted.getFlag.mockReturnValueOnce(staleDetail.promise);
    hoisted.previewFlag.mockReturnValueOnce(staleEvaluation.promise);
    const { state, setState } = captureState({
      [ADMIN_STATE.flags.selectedId]: FLAG.id,
      [ADMIN_STATE.flags.selected]: FLAG,
    });
    const detailLoad = flagActions.loadFlagDetail({ flagId: FLAG.id }, setState);
    const evaluationRun = flagActions.previewFlag(
      { flagId: FLAG.id, subjectKind: "account", subjectKey: "user-1" },
      setState,
    );

    await flagActions.updateFlag(
      { flagId: FLAG.id, defaultValue: true },
      setState,
      snapshot({ [ADMIN_STATE.flags.selectedId]: FLAG.id }),
    );

    staleDetail.resolve(FLAG);
    staleEvaluation.resolve({
      evaluation: {
        flagKey: FLAG.key,
        flagId: FLAG.id,
        value: false,
        matchedRule: 0,
        reason: "targeting_rule_0",
      },
      evaluatedRevision: 1,
      status: "active",
      wouldServe: true,
    });
    await Promise.all([detailLoad, evaluationRun]);

    expect(state[ADMIN_STATE.flags.selected]).toEqual(UPDATED);
    expect(state[ADMIN_STATE.flags.selectedLoading]).toBe(false);
    expect(state[ADMIN_STATE.flags.evaluation]).toBeNull();
    expect(state[ADMIN_STATE.flags.evaluationLoading]).toBe(false);
  });

  it("skips the selected detail update when the selection changes during a save", async () => {
    const staleSave = deferred<unknown>();
    hoisted.updateFlag.mockReturnValueOnce(staleSave.promise);
    const { state, setState } = captureState({
      [ADMIN_STATE.flags.selectedId]: FLAG.id,
      [ADMIN_STATE.flags.selected]: FLAG,
    });
    const savePromise = flagActions.updateFlag(
      { flagId: FLAG.id, defaultValue: true },
      setState,
      snapshot({ [ADMIN_STATE.flags.selectedId]: FLAG.id }),
    );
    const otherFlag = {
      ...FLAG,
      id: "flag-other",
      key: "other_flag",
      updatedAt: "2026-12-28T06:00:00.000Z",
    };
    hoisted.getFlag.mockResolvedValueOnce(otherFlag);

    await flagActions.loadFlagDetail({ flagId: otherFlag.id }, setState);
    staleSave.resolve(UPDATED);
    await savePromise;

    expect(state[ADMIN_STATE.flags.selectedId]).toBe(otherFlag.id);
    expect(state[ADMIN_STATE.flags.selected]).toEqual(otherFlag);
  });

  it("stores the preview returned by the write-free preview endpoint", async () => {
    const result = {
      flagKey: FLAG.key,
      flagId: FLAG.id,
      value: true,
      matchedRule: 1,
      reason: "targeting_rule_1",
    };
    const preview = {
      evaluation: result,
      evaluatedRevision: 2,
      status: "active" as const,
      wouldServe: true,
    };
    hoisted.previewFlag.mockResolvedValueOnce(preview);
    const { state, setState } = captureState();

    await flagActions.previewFlag(
      { flagId: FLAG.id, subjectKind: "account", subjectKey: "user-1" },
      setState,
    );

    expect(hoisted.previewFlag).toHaveBeenCalledWith(FLAG.id, {
      subject: { kind: "account", key: "user-1" },
    });
    expect(state[ADMIN_STATE.flags.evaluation]).toEqual(preview);
    expect(state[ADMIN_STATE.flags.evaluationLoading]).toBe(false);
    expect(state[ADMIN_STATE.flags.evaluationError]).toBeNull();
  });

  it("keeps an evaluation transport error in state", async () => {
    hoisted.previewFlag.mockRejectedValueOnce(new Error("HTTP 503"));
    const { state, setState } = captureState();

    await flagActions.previewFlag(
      { flagId: FLAG.id, subjectKind: "account", subjectKey: "user-1" },
      setState,
    );

    expect(state[ADMIN_STATE.flags.evaluation]).toBeNull();
    expect(state[ADMIN_STATE.flags.evaluationError]).toBe("HTTP 503");
    expect(state[ADMIN_STATE.flags.evaluationLoading]).toBe(false);
  });
});
