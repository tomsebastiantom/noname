import { beforeEach, describe, expect, it, vi } from "vitest";
import { disposeExtensionLifecycles, wireExtensionLifecycles } from "./catalog-loader";

/**
 * EXT-05: extension lifecycles were a module-scope name set plus a bare `addEventListener`, so a listener could
 * never be removed. The wiring now records its teardown.
 */
function stubWindow() {
  const listeners = new Map<string, Array<() => void>>();
  const win = {
    addEventListener: vi.fn((event: string, handler: () => void) => {
      listeners.set(event, [...(listeners.get(event) ?? []), handler]);
    }),
    removeEventListener: vi.fn((event: string, handler: () => void) => {
      listeners.set(
        event,
        (listeners.get(event) ?? []).filter((entry) => entry !== handler),
      );
    }),
  };
  vi.stubGlobal("window", win);
  return { win, listeners };
}

beforeEach(() => {
  vi.unstubAllGlobals();
});

describe("extension lifecycle wiring", () => {
  it("wires each extension once across repeated loads", () => {
    const { win, listeners } = stubWindow();
    const lifecycle = { name: "commerce", onLogin: vi.fn() };

    wireExtensionLifecycles([lifecycle]);
    wireExtensionLifecycles([lifecycle]);

    expect(win.addEventListener).toHaveBeenCalledTimes(1);
    expect(listeners.get("noname:login")?.length ?? listeners.size).toBeTruthy();
  });

  it("removes exactly the listeners it added", () => {
    const { win, listeners } = stubWindow();
    wireExtensionLifecycles([{ name: "commerce", onLogin: vi.fn() }]);

    disposeExtensionLifecycles();

    expect(win.removeEventListener).toHaveBeenCalledTimes(1);
    for (const handlers of listeners.values()) expect(handlers).toHaveLength(0);
  });

  it("can wire again after teardown", () => {
    const { win } = stubWindow();
    const lifecycle = { name: "commerce", onLogin: vi.fn() };

    wireExtensionLifecycles([lifecycle]);
    disposeExtensionLifecycles();
    wireExtensionLifecycles([lifecycle]);

    expect(win.addEventListener).toHaveBeenCalledTimes(2);
    expect(win.removeEventListener).toHaveBeenCalledTimes(1);
  });

  it("is a no-op without a window (SSR/tests)", () => {
    expect(() => wireExtensionLifecycles([{ name: "commerce", onLogin: vi.fn() }])).not.toThrow();
    expect(() => disposeExtensionLifecycles()).not.toThrow();
  });
});
