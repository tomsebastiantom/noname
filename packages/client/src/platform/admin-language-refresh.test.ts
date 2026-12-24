// @vitest-environment happy-dom

import { describe, expect, it, vi } from "vitest";
import {
  ADMIN_LANGUAGE_CHANGED_EVENT,
  notifyAdminLanguageChanged,
  subscribeAdminLanguageChanged,
} from "./admin-language-refresh";

describe("admin language refresh signal", () => {
  it("notifies every subscriber and stops after unsubscribe", () => {
    const first = vi.fn();
    const second = vi.fn();
    const offFirst = subscribeAdminLanguageChanged(first);
    const offSecond = subscribeAdminLanguageChanged(second);

    notifyAdminLanguageChanged();
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);

    offFirst();
    notifyAdminLanguageChanged();
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(2);

    offSecond();
    notifyAdminLanguageChanged();
    expect(second).toHaveBeenCalledTimes(2);
  });

  it("travels on its own window event, distinct from the login event", () => {
    const direct = vi.fn();
    window.addEventListener(ADMIN_LANGUAGE_CHANGED_EVENT, direct);
    notifyAdminLanguageChanged();
    expect(direct).toHaveBeenCalledTimes(1);
    window.removeEventListener(ADMIN_LANGUAGE_CHANGED_EVENT, direct);
    expect(ADMIN_LANGUAGE_CHANGED_EVENT).toBe("noname:admin-language-changed");
  });
});
