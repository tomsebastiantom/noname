import type { ErrorObservationSink } from "../kernel/errors/error-observation";
import { createAnalyticsDomain } from "../domains/analytics";
import { createAgentDomain } from "../domains/agent";
import { mountEvalRoutes } from "../routes/eval";
import { mountIntegrationRoutes } from "../routes/integrations";
import { mountNotificationRoutes } from "../routes/notifications";
import { mountWebhookRoutes } from "../routes/webhooks";
import { createSchedules } from "../routes/schedules";
import { createTenantDomain } from "../domains/tenant";
import { createTenantProvisioning } from "../routes/tenant-provisioning";
import { createWorkflowsDomain } from "../domains/workflows";
import { startBackgroundWork } from "../routes/background";
import { createLlmComposition } from "./llm";

/**
 * Production composition for every factory that starts BullMQ workers.
 *
 * The error-observation sink is required by those factories; this object is the one place that
 * binds the composition root's service to all of them, so a factory added to this list must receive
 * the sink instead of relying on a process-global registration.
 */
export function createWorkerDomains(sink: ErrorObservationSink | null) {
  return {
    mountNotificationRoutes(
      app: Parameters<typeof mountNotificationRoutes>[0],
      options: Omit<Parameters<typeof mountNotificationRoutes>[1], "workerErrorSink">,
    ) {
      return mountNotificationRoutes(app, { ...options, workerErrorSink: sink });
    },
    createAnalyticsDomain(
      deps: Omit<Parameters<typeof createAnalyticsDomain>[0], "workerErrorSink">,
    ) {
      return createAnalyticsDomain({ ...deps, workerErrorSink: sink });
    },
    mountIntegrationRoutes(
      app: Parameters<typeof mountIntegrationRoutes>[0],
      options: Omit<Parameters<typeof mountIntegrationRoutes>[1], "workerErrorSink">,
    ) {
      return mountIntegrationRoutes(app, { ...options, workerErrorSink: sink });
    },
    createLlm(input: Omit<Parameters<typeof createLlmComposition>[0], "workerErrorSink">) {
      return createLlmComposition({ ...input, workerErrorSink: sink });
    },
    mountWebhooks(
      app: Parameters<typeof mountWebhookRoutes>[0],
      options: Omit<Parameters<typeof mountWebhookRoutes>[1], "workerErrorSink">,
      subscribe: Parameters<typeof mountWebhookRoutes>[2],
    ) {
      return mountWebhookRoutes(app, { ...options, workerErrorSink: sink }, subscribe);
    },
    createAgentDomain(deps: Omit<Parameters<typeof createAgentDomain>[0], "workerErrorSink">) {
      return createAgentDomain({ ...deps, workerErrorSink: sink });
    },
    createTenantDomain(deps: Omit<Parameters<typeof createTenantDomain>[0], "workerErrorSink">) {
      return createTenantDomain({ ...deps, workerErrorSink: sink });
    },
    createTenantProvisioning(
      options: Omit<Parameters<typeof createTenantProvisioning>[0], "workerErrorSink">,
    ) {
      return createTenantProvisioning({ ...options, workerErrorSink: sink });
    },
    createWorkflowsDomain(
      options: Omit<Parameters<typeof createWorkflowsDomain>[0], "workerErrorSink">,
    ) {
      return createWorkflowsDomain({ ...options, workerErrorSink: sink });
    },
    createSchedules(deps: Omit<Parameters<typeof createSchedules>[0], "workerErrorSink">) {
      return createSchedules({ ...deps, workerErrorSink: sink });
    },
    mountEvalRoutes(
      app: Parameters<typeof mountEvalRoutes>[0],
      options: Omit<Parameters<typeof mountEvalRoutes>[1], "workerErrorSink">,
    ) {
      return mountEvalRoutes(app, { ...options, workerErrorSink: sink });
    },
    startBackgroundWork(
      tenantProvisioning: {
        service: Parameters<typeof startBackgroundWork>[0];
        startNotificationTemplateRepairWorker(): void;
      },
      schedules: Parameters<typeof startBackgroundWork>[1],
      notifications: Parameters<typeof startBackgroundWork>[2],
      db: Parameters<typeof startBackgroundWork>[3],
    ) {
      return startBackgroundWork(
        tenantProvisioning.service,
        schedules,
        notifications,
        db,
        () => {
          tenantProvisioning.startNotificationTemplateRepairWorker();
        },
        sink,
      );
    },
  };
}
