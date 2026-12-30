import "./load-env";
// Must stay the first import after env loading: it installs instrumentation before the packages below are evaluated.
import "./tracing-preload";

import { createApp } from "./bootstrap";
import { initCollabRedisRelay } from "./domains/collab/collab-redis-relay";
import { initEventBus } from "./kernel/runtime/event-bus";
import { startRedisFanoutMonitor } from "./kernel/runtime/redis-fanout-status";

/**
 * Worker entrypoint — never binds HTTP. Runs the exact same domain wiring as `index.ts` (that's
 * where each domain's BullMQ worker is started as a side effect of construction — see
 * `domains/*\/index.ts`), but stops short of `serve()`, so no port is bound and this process
 * does nothing but process queued jobs.
 *
 * Pair with `RUN_WORKERS=false` on the API replicas (index.ts) so the two scale independently:
 * this process's DB pool and event loop are spent entirely on job processing (agent
 * orchestration, webhook/email delivery, catalog builds, analytics ingest), not competing with
 * HTTP request latency on the same process.
 *
 * `createApp()` still builds the Hono app and mounts every domain's routes (that's unavoidable
 * given today's domain-factory shape — see bootstrap.ts), but since nothing ever calls
 * `serve()`/`app.fetch` here, no port is bound and no HTTP traffic can reach it.
 */
initEventBus();
initCollabRedisRelay();
startRedisFanoutMonitor();

await createApp();

console.log(`Worker process started (pid ${process.pid}) — processing queues, no HTTP port bound`);

/** The module's process-wide mutable state, in one named object rather than a loose binding. */
const moduleState: { shuttingDown: boolean } = { shuttingDown: false };

async function shutdown(signal: string): Promise<void> {
  if (moduleState.shuttingDown) {
    console.log(`[worker] received ${signal} again, forcing exit`);
    process.exit(1);
  }
  moduleState.shuttingDown = true;
  console.log(`[worker] received ${signal}, draining jobs (15s timeout)`);

  const forceTimer = setTimeout(() => {
    console.log("[worker] drain timeout, forcing exit");
    process.exit(1);
  }, 15_000);
  forceTimer.unref();

  try {
    const { runShutdownTasks } = await import("./kernel/runtime/lifecycle");
    const { closeAllBullmqWorkers } = await import("./kernel/runtime/bullmq-workers");
    const { closeAllBullmqQueues } = await import("./kernel/runtime/bullmq-queue");
    const { stopTracing } = await import("./tracing");
    // Stop producing first (the transition relay holds an in-flight pass), then let workers drain.
    await runShutdownTasks();
    // Workers first: `close()` lets the job in progress finish. This process exists only to run
    // jobs, so skipping this abandoned every job that happened to be mid-flight at shutdown.
    await closeAllBullmqWorkers();
    await closeAllBullmqQueues();
    await stopTracing();
  } catch (err) {
    console.warn("[worker] drain failed", err);
  }

  clearTimeout(forceTimer);
  console.log("[worker] drain complete, exiting");
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
