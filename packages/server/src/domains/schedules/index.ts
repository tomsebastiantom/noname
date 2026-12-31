import type { ErrorObservationSink } from "../../kernel/errors/error-observation";
import type { EvidenceService } from "../evidence/ports";
import { SCHEDULE_DEFINITIONS, type ScheduleHandler } from "./definitions";
import { createScheduleRoutes } from "./http/api";
import type { ScheduleStore } from "./ports";
import { createScheduleService } from "./service";
import { registerSchedules, startScheduleWorker } from "./worker";

export { SCHEDULE_DEFINITIONS } from "./definitions";
export type { ScheduleRun, ScheduleView } from "./service";

/**
 * The schedules domain: definitions in code, state in the database, execution on the existing queue.
 *
 * Handlers are injected rather than imported so this domain does not depend on the tenant or release domains — the
 * domain that owns the behaviour owns the handler, and this one only knows "run it, record it".
 */
export function createSchedulesDomain(deps: {
  store: ScheduleStore;
  evidence: EvidenceService;
  handlers: Record<string, ScheduleHandler>;
  workerErrorSink?: ErrorObservationSink | null;
}) {
  const service = createScheduleService({
    store: deps.store,
    handlers: deps.handlers,
    onMissingHandler: (name, reason) => {
      console.error(`[schedules] ${name} is defined but unavailable: ${reason}`);
    },
  });

  return {
    service,
    routes: createScheduleRoutes(service),
    /** Called once at startup, after the service exists. */
    start: async () => {
      // History must not claim work is still running after a crash; failure to clean is not fatal.
      try {
        await service.failStaleRuns();
      } catch (error) {
        console.error("[schedules] stale-run cleanup failed", error);
      }
      await registerSchedules(service);
      startScheduleWorker(service, deps.workerErrorSink ?? null);
    },
    definitions: SCHEDULE_DEFINITIONS,
  };
}
