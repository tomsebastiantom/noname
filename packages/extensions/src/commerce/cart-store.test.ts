import { beforeEach, describe, expect, it, vi } from "vitest";
import type { StateMachineInstance } from "./cart";
import {
  cartSnapshot,
  notifyCartChanged,
  refreshCart,
  resetCartStore,
  subscribeCart,
} from "./cart-store";

/**
 * EXT-07: the cart fanned out through a window event, and every listener called `getCart()` — a page with a summary
 * and a drawer issued two reads per click. The store coalesces reads and notifies once per committed change.
 */
function cart(id: string): StateMachineInstance {
  return { id, stateMachine: "cart", currentState: "active", context: {} } as StateMachineInstance;
}

describe("cart store", () => {
  beforeEach(() => {
    resetCartStore();
  });

  it("shares one in-flight read between concurrent subscribers", async () => {
    let resolve: (value: StateMachineInstance) => void = () => undefined;
    const read = vi.fn(
      () =>
        new Promise<StateMachineInstance>((done) => {
          resolve = done;
        }),
    );

    const first = refreshCart(read);
    const second = refreshCart(read);
    resolve(cart("c1"));

    await Promise.all([first, second]);
    expect(read).toHaveBeenCalledTimes(1);
    expect(cartSnapshot()?.id).toBe("c1");
  });

  it("notifies every subscriber once per change", async () => {
    const seen: Array<string | null> = [];
    subscribeCart((value) => seen.push(value?.id ?? null));
    subscribeCart((value) => seen.push(value?.id ?? null));

    notifyCartChanged(cart("c2"));

    // Both subscribers got the same delivery; the snapshot is shared.
    expect(seen).toEqual([null, null, "c2", "c2"]);
  });

  it("unsubscribes cleanly", () => {
    const seen: Array<string | null> = [];
    const unsubscribe = subscribeCart((value) => seen.push(value?.id ?? null));
    unsubscribe();
    notifyCartChanged(cart("c3"));

    expect(seen).toEqual([null]);
  });

  it("schedules exactly one follow-up when a change arrives mid-read", async () => {
    let resolveFirst: (value: StateMachineInstance) => void = () => undefined;
    let calls = 0;
    const read = vi.fn(() => {
      calls += 1;
      if (calls === 1) {
        return new Promise<StateMachineInstance>((done) => {
          resolveFirst = done;
        });
      }
      return Promise.resolve(cart("c4"));
    });

    const inFlight = refreshCart(read);
    // Two notifications while the first read is still running: one follow-up, not one per notification.
    notifyCartChanged(cart("c3"));
    notifyCartChanged(cart("c3"));
    resolveFirst(cart("c3"));
    await inFlight;
    await new Promise((done) => setTimeout(done, 0));

    expect(read).toHaveBeenCalledTimes(2);
    expect(cartSnapshot()?.id).toBe("c4");
  });
});
