import { startProvisioningWorker } from "../domains/tenant-registry/provisioning/queue";
import type { ErrorObservationSink } from "../kernel/errors/error-observation";
import { createPostgresOutboxStore } from "../kernel/outbox/adapters/postgres";
import { createOutboxRelay } from "../kernel/outbox/relay";
import { workersEnabled } from "../platform/worker-runtime";

/**
 * Starts the work that must not run on every replica (SRV-C-10): provisioning beside the schedule worker under the same gate, separate queues, separate failure
 * domains. Extracted from `bootstrap.ts` (SRV-C-01) so the rule has a name and the composition file keeps only wiring.
 */
export async function startBackgroundWork(
  provisioningService: Parameters<typeof startProvisioningWorker>[0],
  schedules: { start(): Promise<unknown> },
  /** The notifications domain: it owns the storage and queue the delivery relay starts from (SRV-CM-03). */
  notifications: { deliveryRelay: { start(): void } },
  /** The database, so the outbox relay can be built here rather than in the composition root (SRV-C-03). */
  db: Parameters<typeof createPostgresOutboxStore>[0],
  /** Durable notification-template repair worker; omitted only by tests that compose no worker. */
  startNotificationTemplateRepairWorker?: () => void,
  workerErrorSink: ErrorObservationSink | null = null,
): Promise<void> {
  // Provisioning jobs run beside the schedule worker: same gate, separate queue, separate failure domain.
  startProvisioningWorker(provisioningService, workerErrorSink);
  startNotificationTemplateRepairWorker?.();

  // Registration is idempotent within a process, but two processes both running the scheduler double every cadence — so it follows the same gate as the
  // workers. The worker deployment sets RUN_WORKERS=true; the API does not.
  if (!workersEnabled()) return;

  // One relay per deployment, like the scheduler: a relay on every replica would re-enqueue the same delivery twice.
  notifications.deliveryRelay.start();
  // Outbox is for integration events only; local audit is written in the state transaction.
  createOutboxRelay(createPostgresOutboxStore(db)).start();
  await schedules.start().catch((cause) => {
    console.error(`[schedules] failed to start: ${String(cause)}`);
  });
}
