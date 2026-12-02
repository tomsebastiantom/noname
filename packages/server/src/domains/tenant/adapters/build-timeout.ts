import { noteSwallowed } from "../../../platform/swallowed";
/** The catalog build exceeded its budget. Typed so callers can report it distinctly from a compile error. */
export class BuildTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`Catalog build timed out after ${timeoutMs}ms`);
    this.name = "BuildTimeoutError";
  }
}

/**
 * Bound a build and **dispose the work on timeout**.
 *
 * The old helper rejected on a timer and left the compiler running: the build kept consuming a worker slot after
 * the caller had already been told it failed, and nothing closed it. The `onTimeout` hook is how the caller hands
 * over its disposer (the compiler), so the budget actually stops the work.
 */
export function withBuildTimeout<T>(
  promise: Promise<T>,
  onTimeout: () => void | Promise<void>,
  timeoutMs: number,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };

    const timer = setTimeout(() => {
      finish(() => reject(new BuildTimeoutError(timeoutMs)));
      // Dispose after settling: a slow close must not delay the failure the caller is waiting for.
      void Promise.resolve()
        .then(onTimeout)
        .catch((cause) => noteSwallowed("tenant.build-timeout", cause));
    }, timeoutMs);

    promise.then(
      (value) => finish(() => resolve(value)),
      (error: unknown) => finish(() => reject(error)),
    );
  });
}
