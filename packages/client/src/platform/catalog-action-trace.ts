import { isBrowserBackgroundInvocation, runBrowserAction } from "./browser-observability";

/**
 * One trace per explicit user action: the handler invocation is the action root, and the SDK's
 * fetch patch parents requests started while it is open to that root. Programmatic mounts and
 * polling calls run inside `runBrowserBackground`, which the SDK treats as a hard boundary.
 */
export function wrapCatalogActionHandlers<T extends Record<string, unknown>>(handlers: T): T {
  const wrapped: Record<string, unknown> = {};
  for (const [name, handler] of Object.entries(handlers)) {
    if (typeof handler !== "function") {
      wrapped[name] = handler;
      continue;
    }
    const invoke = handler as (...params: unknown[]) => unknown;
    wrapped[name] = (...args: unknown[]) =>
      // A handler invoked synchronously inside runBrowserBackground (mount/polling load) is
      // background work, not a user action; a real click outside that synchronous wrapper opens
      // its own action root even if a background fetch is still in flight.
      isBrowserBackgroundInvocation()
        ? invoke(...args)
        : runBrowserAction(name, () => invoke(...args));
  }
  return wrapped as T;
}
