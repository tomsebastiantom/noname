import { startProvisioningWorker } from "../domains/tenant-registry/provisioning/queue";
import { workersEnabled } from "../platform/worker-runtime";

/**
 * Starts the work that must not run on every replica (SRV-C-10): provisioning beside the schedule worker under the same gate, separate queues, separate failure
 * domains. Extracted from `bootstrap.ts` (SRV-C-01) so the rule has a name and the composition file keeps only wiring.
 */
export async function startBackgroundWork(options: {
  provisioningService: Parameters<typeof startProvisioningWorker>[0];
  schedules: { start(): Promise<unknown> };
}): Promise<void> {
  // Provisioning jobs run beside the schedule worker: same gate, separate queue, separate failure domain.
  startProvisioningWorker(options.provisioningService);

  // Registration is idempotent within a process, but two processes both running the scheduler double every cadence — so it follows the same gate as the
  // workers. The worker deployment sets RUN_WORKERS=true; the API does not.
  if (!workersEnabled()) return;
  await options.schedules.start().catch((cause) => {
    console.error(`[schedules] failed to start: ${String(cause)}`);
  });
}
