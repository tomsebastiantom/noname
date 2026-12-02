import { ContractError } from "../kernel/errors/domain-error";
/**
 * A handler that is wired after the code that may call it is constructed.
 *
 * Composition has one hard cycle here: the documents domain needs to notify the auth domain when an
 * auth-provider entry is published, but the auth domain is built on top of documents. The callback was a
 * module-level `let ... | null` guarded by `if (handler)`, so a publish that happened before the auth
 * domain existed was dropped **silently**. This keeps the late binding but makes premature use a loud
 * error instead of a no-op.
 */
export interface LateBoundHandler<Args extends unknown[]> {
  /** Wire the real handler. Called once during composition. */
  set(handler: (...args: Args) => Promise<void>): void;
  /** Invoke it; throws when composition has not wired it yet. */
  run(...args: Args): Promise<void>;
  /** True once wired (for assertions and diagnostics). */
  isWired(): boolean;
}

export function createLateBoundHandler<Args extends unknown[]>(
  name: string,
): LateBoundHandler<Args> {
  let handler: ((...args: Args) => Promise<void>) | null = null;

  return {
    set(next) {
      handler = next;
    },
    async run(...args) {
      if (!handler) {
        throw new ContractError(`${name} was used before composition wired it`, []);
      }
      await handler(...args);
    },
    isWired() {
      return handler !== null;
    },
  };
}
