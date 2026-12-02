import { context, propagation, SpanStatusCode, trace } from "@opentelemetry/api";
import { Worker } from "bullmq";
import type { TenantSettingsService } from "../../kernel/documents/ports";
import { BULLMQ_QUEUES } from "../../platform/bullmq-queues";
import { registerBullmqWorker } from "../../platform/bullmq-workers";
import { getRedisConnection } from "../../platform/redis";
import { workerConcurrency, workersEnabled } from "../../platform/worker-runtime";
import type { CatalogBuildStore } from "./adapters/build-store";
import { bundleCatalogOffThread } from "./adapters/bundler-offload";
import type { CatalogBundleStorage } from "./adapters/r2";
import type { PackSigner } from "./pack-signing";
import type { CatalogBuildJobData } from "./queue";

const tracer = trace.getTracer("tenant-catalog-worker");

export function startCatalogBuildWorker(
  storage: CatalogBundleStorage,
  buildStore: CatalogBuildStore,
  tenantSettings?: Pick<TenantSettingsService, "get" | "upsert">,
  signPack?: PackSigner,
): Worker<CatalogBuildJobData> | null {
  if (!workersEnabled()) return null;

  const worker = new Worker<CatalogBuildJobData>(
    BULLMQ_QUEUES.CATALOG,
    async (job) => {
      const { buildId, orgId, name, source, traceparent, tracestate } = job.data;

      const parentContext = traceparent
        ? propagation.extract(context.active(), { traceparent, tracestate })
        : context.active();

      return context.with(parentContext, () =>
        tracer.startActiveSpan("tenant.catalog.build", async (span) => {
          try {
            span.setAttribute("tenant.build_id", buildId);
            span.setAttribute("tenant.org_id", orgId);
            span.setAttribute("tenant.component", name);

            await buildStore.setBuildStatus(buildId, "running");

            try {
              const output = await bundleCatalogOffThread({
                scope: `tenant-${orgId}-${name}`,
                source,
              });

              const prefix = `tenants/${orgId}`;

              const entryUrl = await storage.put(
                `${prefix}/${output.remoteEntry.filename}`,
                output.remoteEntry.content,
                "application/javascript",
              );

              await storage.put(
                `${prefix}/${output.catalog.filename}`,
                output.catalog.content,
                "application/javascript",
              );

              // The build output is the tenant's own remote entry. It is durable in tenant settings now
              // (a release pointer, if one exists, still wins on read).
              if (tenantSettings) {
                const current = await tenantSettings.get(orgId);
                const { id: _id, orgId: _currentOrg, ...rest } = current;
                const pack = { name: orgId, url: entryUrl, hash: output.hash, version: 1 };
                // Signed over (name, version, hash): the loader verifies this before executing anything (EXT-02).
                const signature = await signPack?.({
                  name: pack.name,
                  hash: pack.hash,
                  version: pack.version,
                });
                await tenantSettings.upsert(orgId, {
                  ...rest,
                  privateEntry: signature ? { ...pack, signature } : pack,
                });
              }

              await buildStore.setBuildStatus(buildId, "completed", {
                remoteEntry: { filename: output.remoteEntry.filename, url: entryUrl },
                hash: output.hash,
              });
            } catch (err) {
              span.recordException(err as Error);
              span.setStatus({ code: SpanStatusCode.ERROR });
              await buildStore.setBuildStatus(buildId, "failed", {
                error: err instanceof Error ? err.message : "unknown error",
              });
              throw err;
            }
          } finally {
            span.end();
          }
        }),
      );
    },
    {
      connection: getRedisConnection(),
      concurrency: workerConcurrency("CATALOG_WORKER_CONCURRENCY", 2),
      removeOnComplete: { count: 100 },
      removeOnFail: { count: 100 },
    },
  );

  registerBullmqWorker(worker);

  return worker;
}
