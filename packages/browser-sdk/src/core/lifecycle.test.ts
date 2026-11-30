import { afterEach, describe, expect, it, vi } from "vitest";
import { onUnload } from "./lifecycle";

/**
 * BSDK-08: `onUnload` registered `beforeunload`/`visibilitychange` once and returned nothing, so a destroyed SDK kept
 * its callbacks on the window and kept flushing on every page hide. Registration is now removable.
 */
function stubWindow(): {
  removeEventListener: ReturnType<typeof vi.fn>;
  addEventListener: ReturnType<typeof vi.fn>;
} {
  const fake = { addEventListener: vi.fn(), removeEventListener: vi.fn() };
  vi.stubGlobal("window", fake);
  vi.stubGlobal("document", { visibilityState: "hidden" });
  return fake;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("unload registrations", () => {
  it("returns a remover that unsubscribes the callback", () => {
    const win = stubWindow();
    const callback = vi.fn();

    const remove = onUnload(callback);
    // The listeners are installed once for the module.
    expect(win.addEventListener).toHaveBeenCalledWith("beforeunload", expect.any(Function));

    remove();

    // With no subscribers left the listeners come off too, which is what makes teardown real.
    expect(win.removeEventListener).toHaveBeenCalledWith("beforeunload", expect.any(Function));
    expect(win.removeEventListener).toHaveBeenCalledWith("visibilitychange", expect.any(Function));
  });

  it("keeps the listeners while another subscriber remains", () => {
    const win = stubWindow();
    const first = onUnload(() => undefined);
    const second = onUnload(() => undefined);

    first();
    expect(win.removeEventListener).not.toHaveBeenCalled();

    second();
    expect(win.removeEventListener).toHaveBeenCalled();
  });
});
