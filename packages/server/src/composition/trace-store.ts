import { createClickHouseTraceStorage, createTraceStore, type TraceStore } from "../domains/traces";
import { registerShutdownTask } from "../kernel/runtime/lifecycle";
import { noteSwallowed } from "../platform/swallowed";

/**
 * AR-D1/E1 composition: the process's shared trace store, when ClickHouse can be constructed.
 *
 * The E1 store was intentionally not constructed by its own lane; the workflow step/wake spans now
 * have a real sink when the deployment has ClickHouse credentials, and a failed construction stays
 * observational (the run is not failed because tracing could not start).
 */
export function createTraceStoreForServer(): TraceStore | undefined {
  try {
    const store = createTraceStore({ sink: createClickHouseTraceStorage() });
    registerShutdownTask("trace-store-close", async () => {
      await store.close();
    });
    return store;
  } catch (cause) {
    noteSwallowed("composition.trace-store", cause);
    return undefined;
  }
}
