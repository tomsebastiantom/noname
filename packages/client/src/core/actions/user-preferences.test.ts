import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  loadUserPreferences: vi.fn(),
  saveUserPreferences: vi.fn(),
  loadPlatformAdminLanguage: vi.fn(),
  savePlatformAdminLanguage: vi.fn(),
  invalidateSessionSnapshot: vi.fn(),
  resetAdminManifest: vi.fn(),
  clearAdminPanelCache: vi.fn(),
  notifyAdminLanguageChanged: vi.fn(),
}));

vi.mock("../../documents/user-preferences", () => ({
  loadUserPreferences: mocks.loadUserPreferences,
  saveUserPreferences: mocks.saveUserPreferences,
  loadPlatformAdminLanguage: mocks.loadPlatformAdminLanguage,
  savePlatformAdminLanguage: mocks.savePlatformAdminLanguage,
}));
vi.mock("../../auth/session-snapshot", () => ({
  invalidateSessionSnapshot: mocks.invalidateSessionSnapshot,
}));
vi.mock("../../platform/admin-manifest", () => ({
  resetAdminManifest: mocks.resetAdminManifest,
}));
vi.mock("../../platform/admin-panel-prefetch", () => ({
  clearAdminPanelCache: mocks.clearAdminPanelCache,
}));
vi.mock("../../platform/admin-language-refresh", () => ({
  notifyAdminLanguageChanged: mocks.notifyAdminLanguageChanged,
}));

import { ADMIN_STATE } from "../admin-state";
import type { CatalogActionHandler } from "./types";
import { userPreferencesActions } from "./user-preferences";

const ACCOUNT_STATE = {
  preferences: { displayLocale: "fr-CA" },
  displayLanguage: {
    effectiveLocale: "fr-CA",
    fallbackLocale: null,
    baseLocale: "en-US",
    options: [
      { locale: "en-US", label: "English (United States)", isBase: true },
      { locale: "fr-CA", label: "Français (Canada)" },
    ],
  },
};

const PLATFORM_STATE = {
  fallbackLocale: "fr-CA",
  baseLocale: "en-US",
  options: ACCOUNT_STATE.displayLanguage.options,
};

function harness() {
  const state = new Map<string, unknown>();
  const setState = (path: string, value: unknown) => {
    state.set(path, value);
  };
  return { state, setState };
}

function run(
  action: keyof typeof userPreferencesActions,
  params: unknown,
  setState: (path: string, value: unknown) => void,
) {
  // Call through the catalog handler shape (params, setState, state); the literal functions take
  // two parameters but json-render always supplies the third.
  const handler = userPreferencesActions[action] as unknown as CatalogActionHandler;
  return handler(params, setState, {});
}

function resetMocks(): void {
  for (const mock of Object.values(mocks)) mock.mockReset();
}

beforeEach(() => {
  resetMocks();
});

describe("account preference actions", () => {
  it("loads the account preferences into $state with a loadedAt key", async () => {
    mocks.loadUserPreferences.mockResolvedValue(ACCOUNT_STATE);
    const { state, setState } = harness();

    await run("loadUserPreferences", undefined, setState);

    expect(mocks.loadUserPreferences).toHaveBeenCalledTimes(1);
    expect(state.get(ADMIN_STATE.userPreferences.loaded)).toMatchObject(ACCOUNT_STATE);
    expect(
      typeof (state.get(ADMIN_STATE.userPreferences.loaded) as { loadedAt: number }).loadedAt,
    ).toBe("number");
    expect(state.get(ADMIN_STATE.userPreferences.loading)).toBe(false);
    expect(state.get(ADMIN_STATE.userPreferences.error)).toBeNull();
    expect(mocks.invalidateSessionSnapshot).not.toHaveBeenCalled();
    expect(mocks.notifyAdminLanguageChanged).not.toHaveBeenCalled();
  });

  it("turns a load failure into $state error and clears loaded (never throws)", async () => {
    mocks.loadUserPreferences.mockRejectedValue(new Error("User preferences are not configured"));
    const { state, setState } = harness();

    await run("loadUserPreferences", undefined, setState);

    expect(state.get(ADMIN_STATE.userPreferences.loaded)).toBeNull();
    expect(state.get(ADMIN_STATE.userPreferences.error)).toBe(
      "User preferences are not configured",
    );
    expect(state.get(ADMIN_STATE.userPreferences.loading)).toBe(false);
  });

  it("ignores a stale load that resolves after a newer load", async () => {
    let resolveFirst: (value: typeof ACCOUNT_STATE) => void = () => undefined;
    const first = new Promise<typeof ACCOUNT_STATE>((resolve) => {
      resolveFirst = resolve;
    });
    mocks.loadUserPreferences.mockReturnValueOnce(first);
    mocks.loadUserPreferences.mockResolvedValueOnce({
      preferences: { displayLocale: null },
      displayLanguage: { ...ACCOUNT_STATE.displayLanguage, effectiveLocale: "en-US" },
    });
    const { state, setState } = harness();

    const stale = run("loadUserPreferences", undefined, setState);
    const fresh = run("loadUserPreferences", undefined, setState);
    await fresh;
    resolveFirst(ACCOUNT_STATE);
    await stale;

    expect(
      (
        state.get(ADMIN_STATE.userPreferences.loaded) as {
          displayLanguage: { effectiveLocale: string };
        }
      ).displayLanguage.effectiveLocale,
    ).toBe("en-US");
    expect(state.get(ADMIN_STATE.userPreferences.loading)).toBe(false);
  });

  it("saves a display language, updates $state and invalidates session/manifest/panel caches + emits refresh", async () => {
    mocks.loadUserPreferences.mockResolvedValue({
      preferences: { displayLocale: null },
      displayLanguage: { ...ACCOUNT_STATE.displayLanguage, effectiveLocale: "en-US" },
    });
    mocks.saveUserPreferences.mockResolvedValue(ACCOUNT_STATE);
    const { state, setState } = harness();
    await run("loadUserPreferences", undefined, setState);

    await run("saveDisplayLanguage", { displayLocale: "fr-CA" }, setState);

    expect(mocks.saveUserPreferences).toHaveBeenCalledWith({ displayLocale: "fr-CA" });
    expect(state.get(ADMIN_STATE.userPreferences.loaded)).toMatchObject(ACCOUNT_STATE);
    expect(state.get(ADMIN_STATE.userPreferences.loading)).toBe(false);
    expect(mocks.invalidateSessionSnapshot).toHaveBeenCalledTimes(1);
    expect(mocks.clearAdminPanelCache).toHaveBeenCalledTimes(1);
    expect(mocks.resetAdminManifest).toHaveBeenCalledTimes(1);
    expect(mocks.notifyAdminLanguageChanged).toHaveBeenCalledTimes(1);
  });

  it("sends null to clear the display language and leaves caches untouched when the save fails", async () => {
    mocks.saveUserPreferences.mockResolvedValue({
      preferences: { displayLocale: null },
      displayLanguage: { ...ACCOUNT_STATE.displayLanguage, effectiveLocale: "en-US" },
    });
    const { setState } = harness();
    await run("saveDisplayLanguage", { displayLocale: null }, setState);
    expect(mocks.saveUserPreferences).toHaveBeenCalledWith({ displayLocale: null });
    expect(mocks.notifyAdminLanguageChanged).toHaveBeenCalledTimes(1);

    resetMocks();
    mocks.saveUserPreferences.mockRejectedValue(new Error("Select a seeded admin language pack."));
    const failing = harness();
    await expect(
      run("saveDisplayLanguage", { displayLocale: "ja-JP" }, failing.setState),
    ).rejects.toThrow("Select a seeded admin language pack.");
    expect(mocks.invalidateSessionSnapshot).not.toHaveBeenCalled();
    expect(mocks.clearAdminPanelCache).not.toHaveBeenCalled();
    expect(mocks.resetAdminManifest).not.toHaveBeenCalled();
    expect(mocks.notifyAdminLanguageChanged).not.toHaveBeenCalled();
  });

  it("loads and saves the platform fallback into its own $state namespace, refreshing the caller on save", async () => {
    mocks.loadPlatformAdminLanguage.mockResolvedValue({ ...PLATFORM_STATE, fallbackLocale: null });
    const { state, setState } = harness();

    await run("loadPlatformAdminLanguage", undefined, setState);
    expect(state.get(ADMIN_STATE.platformLanguage.loaded)).toMatchObject({ fallbackLocale: null });
    expect(
      typeof (state.get(ADMIN_STATE.platformLanguage.loaded) as { loadedAt: number }).loadedAt,
    ).toBe("number");
    expect(state.get(ADMIN_STATE.platformLanguage.loading)).toBe(false);

    mocks.savePlatformAdminLanguage.mockResolvedValue(PLATFORM_STATE);
    await run("savePlatformAdminLanguage", { fallbackLocale: "fr-CA" }, setState);
    expect(mocks.savePlatformAdminLanguage).toHaveBeenCalledWith("fr-CA");
    expect(state.get(ADMIN_STATE.platformLanguage.loaded)).toMatchObject(PLATFORM_STATE);
    expect(mocks.invalidateSessionSnapshot).toHaveBeenCalledTimes(1);
    expect(mocks.clearAdminPanelCache).toHaveBeenCalledTimes(1);
    expect(mocks.resetAdminManifest).toHaveBeenCalledTimes(1);
    expect(mocks.notifyAdminLanguageChanged).toHaveBeenCalledTimes(1);

    // Clearing sends null and still refreshes the caller's labels (fallback removed).
    mocks.savePlatformAdminLanguage.mockResolvedValue({ ...PLATFORM_STATE, fallbackLocale: null });
    await run("savePlatformAdminLanguage", { fallbackLocale: null }, setState);
    expect(mocks.savePlatformAdminLanguage).toHaveBeenLastCalledWith(null);
    expect(mocks.notifyAdminLanguageChanged).toHaveBeenCalledTimes(2);

    // A failed fallback save (e.g. 403) throws for useCatalogSubmit and changes nothing.
    resetMocks();
    mocks.savePlatformAdminLanguage.mockRejectedValue(new Error("Forbidden"));
    const failing = harness();
    await expect(
      run("savePlatformAdminLanguage", { fallbackLocale: "fr-CA" }, failing.setState),
    ).rejects.toThrow("Forbidden");
    expect(mocks.notifyAdminLanguageChanged).not.toHaveBeenCalled();
    expect(mocks.resetAdminManifest).not.toHaveBeenCalled();
  });

  it("turns a platform load failure into $state error and clears loaded", async () => {
    mocks.loadPlatformAdminLanguage.mockRejectedValue(new Error("Forbidden"));
    const { state, setState } = harness();
    await run("loadPlatformAdminLanguage", undefined, setState);
    expect(state.get(ADMIN_STATE.platformLanguage.loaded)).toBeNull();
    expect(state.get(ADMIN_STATE.platformLanguage.error)).toBe("Forbidden");
    expect(state.get(ADMIN_STATE.platformLanguage.loading)).toBe(false);
  });
});
