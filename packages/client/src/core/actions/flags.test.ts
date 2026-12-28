import { beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN_STATE } from "../admin-state";

const hoisted = vi.hoisted(() => ({
  listFlags: vi.fn(),
  getFlag: vi.fn(),
  updateFlag: vi.fn(),
  archiveFlag: vi.fn(),
  evaluateFlagKey: vi.fn(),
  listFlagEvaluations: vi.fn(),
}));

vi.mock("../../data/flags", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../data/flags")>();
  return {
    ...actual,
    listFlags: hoisted.listFlags,
    getFlag: hoisted.getFlag,
    updateFlag: hoisted.updateFlag,
    archiveFlag: hoisted.archiveFlag,
    evaluateFlagKey: hoisted.evaluateFlagKey,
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
  evaluatedAt: "2026-12-28T05:00:00.000Z",
};

function captureState() {
  const state: Record<string, unknown> = {};
  const setState = vi.fn((path: string, value: unknown) => {
    state[path] = value;
  });
  return { state, setState };
}

beforeEach(() => {
  resetFlagsPagerForTests();
  resetFlagDetailForTests();
  hoisted.listFlags.mockReset().mockResolvedValue({ items: [FLAG], nextCursor: null });
  hoisted.getFlag.mockReset().mockResolvedValue(FLAG);
  hoisted.updateFlag.mockReset().mockResolvedValue(UPDATED);
  hoisted.archiveFlag.mockReset().mockResolvedValue({ ...FLAG, status: "archived" });
  hoisted.evaluateFlagKey.mockReset().mockResolvedValue([]);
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

    await flagActions.updateFlag(params, setState);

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
      flagActions.updateFlag({ flagId: FLAG.id, defaultValue: true }, setState),
    ).rejects.toThrow("HTTP 409");
    expect(state[ADMIN_STATE.flags.error]).toBe("HTTP 409");
  });

  it("archives through the existing delete endpoint and stores the archived row", async () => {
    const { state, setState } = captureState();

    await flagActions.archiveFlag({ flagId: FLAG.id }, setState);

    expect(hoisted.archiveFlag).toHaveBeenCalledWith(FLAG.id);
    expect(state[ADMIN_STATE.flags.selected]).toMatchObject({
      id: FLAG.id,
      status: "archived",
    });
    expect(hoisted.listFlags).toHaveBeenCalled();
  });

  it("stores the evaluations returned by the real evaluate endpoint", async () => {
    const result = {
      flagKey: FLAG.key,
      flagId: FLAG.id,
      value: true,
      matchedRule: 1,
      reason: "targeting_rule_1",
    };
    hoisted.evaluateFlagKey.mockResolvedValueOnce([result]);
    const { state, setState } = captureState();

    await flagActions.evaluateFlag({ flagKey: FLAG.key }, setState);

    expect(hoisted.evaluateFlagKey).toHaveBeenCalledWith(FLAG.key);
    expect(state[ADMIN_STATE.flags.evaluation]).toEqual([result]);
    expect(state[ADMIN_STATE.flags.evaluationLoading]).toBe(false);
    expect(state[ADMIN_STATE.flags.evaluationError]).toBeNull();
  });

  it("keeps an evaluation transport error in state", async () => {
    hoisted.evaluateFlagKey.mockRejectedValueOnce(new Error("HTTP 503"));
    const { state, setState } = captureState();

    await flagActions.evaluateFlag({ flagKey: FLAG.key }, setState);

    expect(state[ADMIN_STATE.flags.evaluation]).toBeNull();
    expect(state[ADMIN_STATE.flags.evaluationError]).toBe("HTTP 503");
    expect(state[ADMIN_STATE.flags.evaluationLoading]).toBe(false);
  });
});
