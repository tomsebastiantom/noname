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
      await registerSchedules(service);
      startScheduleWorker(service);
    },
    definitions: SCHEDULE_DEFINITIONS,
  };
}
