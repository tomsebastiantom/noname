import { ServiceUnavailableError } from "../../../kernel/errors/domain-error";

/**
 * One adapter registry instead of a `switch` per channel.
 *
 * The three channels each had a hand-written switch (and a cast in place of a type check) — adding a provider
 * meant editing control flow in three places and remembering the cache. A registry is a table: one entry per
 * provider, one cache, one error message, and the type of the table is what the lookup returns.
 */
export function createAdapterRegistry<T>(
  channel: string,
  factories: Readonly<Partial<Record<string, () => T>>>,
): (key: string) => T {
  const cache = new Map<string, T>();

  return (key: string): T => {
    const cached = cache.get(key);
    if (cached) return cached;

    const factory = factories[key];
    if (!factory) {
      throw new ServiceUnavailableError(`No ${channel} adapter for provider: ${key}`);
    }

    const adapter = factory();
    cache.set(key, adapter);
    return adapter;
  };
}
