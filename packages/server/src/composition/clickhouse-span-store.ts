import { ServiceUnavailableError } from "../kernel/errors/domain-error";
import type { SpanStore } from "../platform/tracing/observability-spans";

function clickHouseCredentials(): { username: string; password: string } {
  const username = process.env.CLICKHOUSE_USER;
  const password = process.env.CLICKHOUSE_PASSWORD;
  if (process.env.NODE_ENV === "production") {
    if (!username || !password) {
      throw new ServiceUnavailableError(
        "CLICKHOUSE_USER and CLICKHOUSE_PASSWORD are required in production",
      );
    }
    return { username, password };
  }
  return { username: username || "noname", password: password || "noname_dev" };
}

export interface DefaultSpanStoreOptions {
  /** Test/deployment seam: resolve the writer without importing the ClickHouse adapter. */
  load?: () => Promise<SpanStore>;
}

/**
 * Default span store, owned by the caller (tracing preload or the server composition root).
 *
 * The adapter and ClickHouse client are imported lazily on the first write, so starting tracing
 * never loads ClickHouse at preload. Credential errors stay in the composition layer, where kernel
 * error types are allowed; the platform span-store module only receives an injected client.
 */
export function createDefaultSpanStore(options: DefaultSpanStoreOptions = {}): SpanStore {
  let adapter: Promise<SpanStore> | null = null;
  const load =
    options.load ??
    ((): Promise<SpanStore> => {
      return Promise.all([
        import("@clickhouse/client"),
        import("../platform/tracing/clickhouse-spans"),
      ]).then(([clickhouse, spans]) => {
        const { username, password } = clickHouseCredentials();
        const client = clickhouse.createClient({
          url: process.env.CLICKHOUSE_URL || "http://localhost:8123",
          username,
          password,
          database: process.env.CLICKHOUSE_DB || "app",
          request_timeout: 10_000,
        });
        return spans.createClickHouseSpanStore({ client });
      });
    });
  const resolve = (): Promise<SpanStore> => {
    adapter ??= load();
    return adapter;
  };
  return {
    async write(spans) {
      if (spans.length === 0) return;
      await (await resolve()).write(spans);
    },
    async close() {
      if (!adapter) return;
      await (await adapter).close?.();
    },
  };
}

/** The composition root wires the analytics span writer and its shutdown close together. */
export function createAnalyticsSpanStore(
  registerShutdown: (name: string, task: () => Promise<void>) => void,
  options: DefaultSpanStoreOptions = {},
): SpanStore {
  const store = createDefaultSpanStore(options);
  registerShutdown("analytics-span-store", async () => {
    await store.close?.();
  });
  return store;
}
