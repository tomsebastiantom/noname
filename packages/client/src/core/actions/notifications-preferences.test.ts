import { coreActionSchemas } from "@noname/catalog";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ACCOUNT_NOTIFICATION_PREFS_STATE } from "../login-state";

const mocks = vi.hoisted(() => ({
  saveNotificationPreferences: vi.fn(),
}));

vi.mock("../../auth/notifications-settings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../auth/notifications-settings")>();
  return { ...actual, saveNotificationPreferences: mocks.saveNotificationPreferences };
});

vi.mock("../../auth/session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../auth/session")>();
  return { ...actual, hasSessionHint: () => true };
});

import { notificationActions } from "./notifications";

const CHANNELS = { email: true, sms: false, push: true, in_app: true };
const CATEGORIES = { marketing: false, operational: true };
const TRIGGERS = {
  "agent-review-requested": { enabled: false },
  "another-trigger": { enabled: false },
};

function harness() {
  const state: Record<string, unknown> = {};
  return {
    state,
    setState: (path: string, value: unknown) => {
      state[path] = value;
    },
  };
}

beforeEach(() => {
  mocks.saveNotificationPreferences.mockReset();
});

describe("saveNotificationPreferences action", () => {
  it("forwards triggers and timezone with channels and categories", async () => {
    const saved = {
      channels: CHANNELS,
      categories: CATEGORIES,
      triggers: TRIGGERS,
      timezone: "Europe/Paris",
    };
    mocks.saveNotificationPreferences.mockResolvedValue(saved);
    const { state, setState } = harness();

    await notificationActions.saveNotificationPreferences(
      { channels: CHANNELS, categories: CATEGORIES, triggers: TRIGGERS, timezone: "Europe/Paris" },
      setState,
    );

    expect(mocks.saveNotificationPreferences).toHaveBeenCalledWith({
      channels: CHANNELS,
      categories: CATEGORIES,
      triggers: TRIGGERS,
      timezone: "Europe/Paris",
    });
    expect(state[ACCOUNT_NOTIFICATION_PREFS_STATE.loaded]).toMatchObject({
      ...saved,
      loadedAt: expect.any(Number),
    });
    expect(state[ACCOUNT_NOTIFICATION_PREFS_STATE.saving]).toBe(false);
  });

  it("omits triggers and timezone when the caller did not send them", async () => {
    mocks.saveNotificationPreferences.mockResolvedValue({
      channels: CHANNELS,
      categories: CATEGORIES,
    });
    const { setState } = harness();

    await notificationActions.saveNotificationPreferences(
      { channels: CHANNELS, categories: CATEGORIES },
      setState,
    );

    expect(mocks.saveNotificationPreferences).toHaveBeenCalledWith({
      channels: CHANNELS,
      categories: CATEGORIES,
    });
  });
});

describe("saveNotificationPreferences catalog schema", () => {
  it("accepts and retains push, the trigger map and the timezone", () => {
    const payload = {
      channels: CHANNELS,
      categories: CATEGORIES,
      triggers: TRIGGERS,
      timezone: "Europe/Paris",
    };
    const parsed = coreActionSchemas.saveNotificationPreferences.params.safeParse(payload);
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data).toEqual(payload);
  });
});
