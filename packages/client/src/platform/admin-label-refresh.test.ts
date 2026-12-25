// @vitest-environment happy-dom

import { describe, expect, it, vi } from "vitest";
import {
  ADMIN_LABELS_CHANGED_EVENT,
  notifyAdminLabelsChanged,
  subscribeAdminLabelsChanged,
} from "./admin-label-refresh";

describe("admin label refresh signal", () => {
  it("notifies every subscriber and stops after unsubscribe", () => {
    const first = vi.fn();
    const second = vi.fn();
    const offFirst = subscribeAdminLabelsChanged(first);
    const offSecond = subscribeAdminLabelsChanged(second);

    notifyAdminLabelsChanged();
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);

    offFirst();
    notifyAdminLabelsChanged();
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(2);

    offSecond();
    notifyAdminLabelsChanged();
    expect(second).toHaveBeenCalledTimes(2);
  });

  it("travels on its own window event, distinct from the login event", () => {
    const direct = vi.fn();
    window.addEventListener(ADMIN_LABELS_CHANGED_EVENT, direct);
    notifyAdminLabelsChanged();
    expect(direct).toHaveBeenCalledTimes(1);
    window.removeEventListener(ADMIN_LABELS_CHANGED_EVENT, direct);
    expect(ADMIN_LABELS_CHANGED_EVENT).toBe("noname:admin-labels-changed");
  });
});
