import { runBrowserAction } from "./browser-observability";

/**
 * One trace per explicit user action: the handler invocation is the action root, and the SDK's
 * fetch patch parents requests started while it is open to that root. Programmatic mounts and
 * polling calls run inside `runBrowserBackground`, which the SDK treats as a hard boundary.
 */
export function wrapCatalogActionHandlers<T extends Record<string, unknown>>(handlers: T): T {
  const wrapped: Record<string, unknown> = {};
  for (const [name, handler] of Object.entries(handlers)) {
    wrapped[name] =
      typeof handler === "function"
        ? (...args: unknown[]) =>
            runBrowserAction(name, () => (handler as (...params: unknown[]) => unknown)(...args))
        : handler;
  }
  return wrapped as T;
}
