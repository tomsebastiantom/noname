type UnloadCallback = () => void;

/**
 * Unload callbacks, and the teardown that removes them.
 *
 * The module registered `beforeunload`/`visibilitychange` once and returned nothing, so a destroyed SDK kept its
 * callbacks on the window and kept flushing after teardown (BSDK-08). Registration is per subscriber now, and the
 * returned function removes exactly that callback.
 */
const callbacks = new Set<UnloadCallback>();
let teardown: (() => void) | null = null;

function runAll(): void {
  for (const cb of callbacks) {
    try {
      cb();
    } catch {
      // Never throw in unload handlers.
    }
  }
}

export function onUnload(cb: UnloadCallback): () => void {
  callbacks.add(cb);

  if (!teardown && typeof window !== "undefined") {
    const onVisibility = () => {
      if (document.visibilityState === "hidden") runAll();
    };
    window.addEventListener("beforeunload", runAll);
    window.addEventListener("visibilitychange", onVisibility);
    teardown = () => {
      window.removeEventListener("beforeunload", runAll);
      window.removeEventListener("visibilitychange", onVisibility);
      teardown = null;
    };
  }

  return () => {
    callbacks.delete(cb);
    // The listeners are module-level and shared: they go when the last subscriber does.
    if (callbacks.size === 0) teardown?.();
  };
}
