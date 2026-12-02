import { expandPermissionsFromKeys, isPlatformRole, PERMISSIONS } from "@noname/auth";
import { labelOf } from "@noname/documents";
import {
  createCommerceActivityProjector,
  createCommerceContribution,
  createCommerceMachineGuards,
  createCommerceOrderProjector,
  createCommerceProviderEventMappings,
  registerCommerceActivityTypes,
} from "@noname/verticals/commerce";
import { commerceEvidencePermissions } from "@noname/verticals/commerce/evidence";
import { and, eq, gt, inArray, sql } from "drizzle-orm";
import { Hono } from "hono";
import type { DomainEventName } from "./domain-events";
import { createAgentDomain } from "./domains/agent";
import { createPostgresAgentTaskStorage } from "./domains/agent/adapters/postgres";
import { createAgentRegistryStorage } from "./domains/agent/adapters/registry-postgres";
import { createCompositeAgentExecutor } from "./domains/agent/composite-executor";
import { createLegacyAgentExecutor } from "./domains/agent/legacy-executor";
import { createMastraExecutor } from "./domains/agent/mastra/executor";
import { parseTaskNotify, taskNotifyVariables } from "./domains/agent/task-notify";
import { createZitadelAgentProvisioner } from "./domains/agent/zitadel-provisioning";
import { createAIPipelineDomain } from "./domains/ai-generation";
import { createAIGenerationStorage } from "./domains/ai-generation/adapters/postgres";
import { createAnalyticsDomain } from "./domains/analytics";
import {
  createClickHouseAnalyticsStorage,
  getClickHouseReadiness,
  startClickHouseEnsure,
} from "./domains/analytics/adapters/clickhouse";
import { getAnalyticsQueue } from "./domains/analytics/queue";
import { createReplayBlobStorage } from "./domains/analytics/replay-storage";
import {
  createAttestationDomain,
  createVaultSigner,
  vaultSigningConfigFromEnv,
} from "./domains/attestation";
import { createReleaseAttestationPostgresStore } from "./domains/attestation/adapters/postgres";
import { createAudienceDomain } from "./domains/audiences";
import { createPostgresAudienceStorage } from "./domains/audiences/adapters/postgres";
import { createAuthDomain, createAuthorization } from "./domains/auth";
import { listProjectAuthorizations } from "./domains/auth/adapters/zitadel/authorizations";
import { createPlatformAccessDomain } from "./domains/auth/platform-access";
import { CREDENTIAL_ACTIONS } from "./domains/auth/platform-access/actions";
import {
  createCapabilityIdempotencyStore,
  createCapabilityRegistry,
  registerCapabilityRoutes,
} from "./domains/capabilities";
import { createCollabDomain } from "./domains/collab";
import { createCollabAutomergeChunkStore } from "./domains/collab/collab-automerge-chunk-store";
import { createDocumentsDomain, createStorefrontContentRoutes } from "./domains/documents";
import { createPostgresDocumentStorage } from "./domains/documents/adapters/postgres";
import { createAssetStorage } from "./domains/documents/assets/binary";
import { documents as documentsTable } from "./domains/documents/schema";
import { ensureLayoutDefaults } from "./domains/documents/services/layout-defaults";
import { createEdgeDomain } from "./domains/edge";
import { createEvalDomain } from "./domains/eval";
import { createEvalResultStore } from "./domains/eval/adapters/redis-results";
import { createEvidenceDomain, createPlatformAuditRoutes } from "./domains/evidence";
import { createEvidencePostgresService } from "./domains/evidence/adapters/postgres";
import { verifyAuditChains } from "./domains/evidence/chain-verify";
import { createFlagDomain } from "./domains/flags";
import { createPostgresFlagStorage } from "./domains/flags/adapters/postgres";
import {
  createFormSubmissionsService,
  createFormsRoutes,
  createFormsService,
  registerFormActivityTypes,
  registerFormCapabilities,
  registerFormOutboundRouter,
} from "./domains/forms";
import { createPostgresFormSubmissionsRepository } from "./domains/forms/adapters/postgres";
import {
  createIntegrationsDomain,
  createProviderEventReceiptStore,
  registerExtensionDispatcher,
} from "./domains/integrations";
import { createMachineDomain } from "./domains/machines";
import { createPostgresMachineStorage } from "./domains/machines/adapters/postgres";
import {
  createNotificationsDomain,
  digestVariables,
  parseTransitionNotify,
} from "./domains/notifications";
import { createNotificationsStorage } from "./domains/notifications/adapters/postgres";
import { createNotificationsStore } from "./domains/notifications/adapters/postgres-store";
import { createPreviewRoutes } from "./domains/preview";
import { createReleaseDomain } from "./domains/release";
import {
  createPostgresChannelStore,
  createPostgresEnvironmentStore,
  createPostgresPointerStore,
  createPostgresReleaseStore,
} from "./domains/release/adapters/postgres";
import { createGateVerdictService } from "./domains/release/verdict";
import { createReportsDomain } from "./domains/reports";
import { createPostgresReportExportRepository } from "./domains/reports/adapters/postgres";
import { createReportsObjectStorage } from "./domains/reports/storage";
import { createSchedulesDomain } from "./domains/schedules";
import { createScheduleStore } from "./domains/schedules/adapters/postgres-store";
import type { ScheduleHandler } from "./domains/schedules/definitions";
import {
  createEnvFallbackSecretStore,
  createSecretsDomain,
  createVaultSecretStore,
  vaultConfigFromEnv,
} from "./domains/secrets";
import { createTenantDomain } from "./domains/tenant";
import { createCatalogBuildStore } from "./domains/tenant/adapters/build-store";
import { createExtensionInstallStore } from "./domains/tenant/adapters/postgres-installs";
import { createCatalogBundleStorage } from "./domains/tenant/adapters/r2";
import { createExtensionInstallService } from "./domains/tenant/extension-install-service";
import { registerExtensionInstallRoutes } from "./domains/tenant/http/routes/extension-installs";
import { createPackSigner, packSigningConfigFromEnv } from "./domains/tenant/pack-signing";
import { createTenantDirectoryDomain } from "./domains/tenant-registry";
import { createTenantDirectoryPostgresStore } from "./domains/tenant-registry/adapters/postgres";
import { createTenantProvisioningDomain } from "./domains/tenant-registry/provisioning";
import { createTenantProvisioningStore } from "./domains/tenant-registry/provisioning/adapters/postgres";
import { createZitadelProvisioner } from "./domains/tenant-registry/provisioning/adapters/zitadel";
import {
  enqueueProvisioning,
  startProvisioningWorker,
} from "./domains/tenant-registry/provisioning/queue";
import { tenantProvisioning as tenantProvisioningTable } from "./domains/tenant-registry/provisioning/schema";
import {
  type PurgeState,
  type PurgeStep,
  purgeComplete,
  runPurgeSaga,
} from "./domains/tenant-registry/purge-saga";
import { tenantDirectory as tenantDirectoryTable } from "./domains/tenant-registry/schema";
import { createWebhooksDomain, registerWebhookOutboundRouter } from "./domains/webhooks";
import { createWebhooksStorage } from "./domains/webhooks/adapters/postgres";
import {
  createWorkflowPostgresStore,
  createWorkflowsDomain,
  WORKFLOW_SWEEP_LIMIT,
} from "./domains/workflows";
import { createWorkflowExportHandler } from "./domains/workflows/export-handler";
import type { ExportHandler } from "./domains/workflows/ports";
import { createDatabase } from "./drizzle";
import { setAgentGrantResolver } from "./platform/agent-grant-resolver";
import { setAgentIdentityResolver } from "./platform/agent-registry-resolver";
import { getBullmqQueue } from "./platform/bullmq-queue";
import { BULLMQ_QUEUES } from "./platform/bullmq-queues";
import { ConflictError, ServiceUnavailableError } from "./platform/domain-error";
import { warmEdgeAssertionKeys } from "./platform/edge-assertion";
import { handleDomainError } from "./platform/error-handler";
import { eventBus } from "./platform/event-bus";
import { isDraining, registerShutdownTask } from "./platform/lifecycle";
import {
  observeHttpRequest,
  recordDatabaseProbe,
  registry,
  renderMetrics,
  setQueueDepthCollector,
} from "./platform/metrics";
import { buildReadiness, type ObservabilityInput } from "./platform/observability";
import { orgMiddleware } from "./platform/org";
import { orgTracingMiddleware } from "./platform/org-tracing";
import { assertProductionSecrets } from "./platform/production-secrets";
import { r2ConfigFromEnv } from "./platform/r2";
import { redisCounter } from "./platform/redis-counter";
import { getRedisFanoutStatus } from "./platform/redis-fanout-status";
import { requestIdMiddleware } from "./platform/request-id";
import { createLateBoundHandler } from "./platform/utils/late-bound";
import { workersEnabled } from "./platform/worker-runtime";
import { zitadelAdminPat } from "./platform/zitadel-credentials";
import { zitadelIssuer } from "./platform/zitadel-issuer";
import { zitadelProjectIdOrNull } from "./platform/zitadel-project-id";

/**
 * Builds the full domain graph (services, routes, and — unless `RUN_WORKERS=false` — background
 * BullMQ workers) and the Hono app that exposes it.
 *
 * This is shared between `index.ts` (binds HTTP, is the API replica) and `worker.ts` (never
 * binds HTTP, is the worker replica) because HTTP routes and background workers both come out of
 * the same domain factories — e.g. `createAgentDomain` returns both `routes` and `worker` in one
 * call. Splitting that apart per-domain would be a much larger refactor; gating worker startup
 * via `RUN_WORKERS` (see `shared/worker-runtime.ts`) gets the actual goal — HTTP and job-processing
 * scaling independently, on separate DB connection pools — without it.
 */
/**
 * Deletes a tenant's ZITADEL org. Only purge calls this: revoking access (deactivate) is enough everywhere else, and
 * deleting an identity is irreversible.
 */
async function deleteZitadelOrg(orgId: string): Promise<void> {
  const pat = zitadelAdminPat();
  const issuer = zitadelIssuer();
  if (!pat) throw new Error("ZITADEL_ADMIN_PAT is required to purge a tenant org");
  const response = await fetch(`${issuer}/v2/organizations/${orgId}`, {
    method: "DELETE",
    headers: { authorization: `Bearer ${pat}` },
  });
  if (!response.ok && response.status !== 404) {
    throw new Error(`ZITADEL org delete failed (${response.status})`);
  }
}

export async function createApp(): Promise<Hono> {
  // One read of the bucket configuration; adapters receive it, they never read the env themselves.
  const r2 = r2ConfigFromEnv();
  // First statement on purpose: a production process that cannot sign a preview session, an unsubscribe
  // link or an edge assertion must exit non-zero here — before the database pool is created, before a port
  // is bound — rather than serve traffic with a secret that is committed to this repository.
  assertProductionSecrets();

  const app = new Hono();

  // Must come before any `app.route(...)` below — Hono matches middleware/handlers in
  // registration order, so middleware registered after a route won't apply to it.
  app.use("*", requestIdMiddleware);
  app.use("*", orgMiddleware);
  app.use("*", orgTracingMiddleware);

  /**
   * Request metrics. Labelled by the matched **route pattern** (`c.req.routePath`), never the raw URL:
   * `/api/machines/cart/<uuid>/addToCart` would otherwise create an unbounded label set and take the
   * scrape down with it. Unmatched requests collapse to a placeholder for the same reason.
   */
  app.use("*", async (c, next) => {
    const startedAt = performance.now();
    await next();
    const route = c.req.matchedRoutes.at(-1)?.path ?? "unmatched";
    observeHttpRequest({
      method: c.req.method,
      route,
      status: c.res.status,
      durationSeconds: (performance.now() - startedAt) / 1000,
    });
  });

  app.onError((err, c) => {
    const handled = handleDomainError(err, c);
    if (handled) return handled;
    console.error(err);
    return c.json({ error: "Internal server error" }, 500);
  });
  app.get("/health", (c) => {
    // Always 200 — Redis fan-out degrading to single-instance mode doesn't mean this replica is
    // unhealthy (it's still serving requests), so we don't want liveness probes restarting it.
    // `redis` is for alerting/dashboards to poll and page on, not for the orchestrator to act on.
    const { degraded, subsystems } = getRedisFanoutStatus();
    // Same reasoning for analytics: ClickHouse being unreachable degrades event ingest, not
    // request serving, so it is reported rather than treated as replica unhealthiness.
    const ch = getClickHouseReadiness();
    return c.json({
      status: "ok",
      version: "0.0.1",
      redis: { degraded, subsystems },
      analytics: { ready: ch.ready, attempts: ch.attempts, lastError: ch.lastError },
    });
  });

  /** Readiness/metrics state. Declared before the routes so the handlers can close over it; the
   * probe itself is assigned once the pool exists, below. Until then the replica is correctly
   * reported unready rather than optimistically ready. */
  const startedAt = Date.now();
  let lastDatabaseOk = false;
  let databaseProbe: () => Promise<boolean> = async () => false;

  function observabilityInput(databaseOk: boolean): ObservabilityInput {
    const { degraded, subsystems } = getRedisFanoutStatus();
    const ch = getClickHouseReadiness();
    return {
      draining: isDraining(),
      databaseOk,
      redis: { degraded, subsystems },
      analytics: { ready: ch.ready, attempts: ch.attempts, lastError: ch.lastError },
      startedAt,
      now: Date.now(),
    };
  }

  /** Readiness — what an orchestrator may act on. Unlike `/health`, this can fail. */
  app.get("/ready", async (c) => {
    const databaseOk = await databaseProbe();
    lastDatabaseOk = databaseOk;
    // The gauge reads this rather than probing again, so a scrape stays cheap.
    recordDatabaseProbe(databaseOk);
    const payload = buildReadiness(observabilityInput(databaseOk));
    return c.json(payload, payload.ready ? 200 : 503);
  });

  /** Prometheus scrape target, published through prom-client (see `shared/metrics.ts`). */
  app.get("/metrics", async (c) => {
    // Deliberately does not probe the database: a scrape must be cheap and must not fail because
    // Postgres blipped. `noname_ready` reflects the most recent readiness probe instead.
    return c.text(await renderMetrics(), 200, {
      "Content-Type": registry.contentType,
    });
  });

  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new ServiceUnavailableError(
      "DATABASE_URL is required (Postgres). Start Postgres via `podman compose up postgres` (Docker also works).",
    );
  }
  const db = createDatabase(databaseUrl);
  databaseProbe = async () => {
    try {
      await db.execute(sql`select 1`);
      return true;
    } catch (error) {
      console.error("[readiness] database probe failed", error);
      return false;
    }
  };
  // Prime the state so `/metrics` is meaningful before the first readiness probe arrives, and so a
  // broken pool is visible in the logs at boot rather than only when a probe first fails.
  lastDatabaseOk = await databaseProbe();
  if (!lastDatabaseOk) {
    console.warn(
      "[readiness] startup database probe failed; /ready will report unready until it recovers",
    );
  }
  const storage = createPostgresDocumentStorage(db);

  // Wired after the auth domain is built (it depends on documents); a publish that arrives before then
  // used to be dropped silently. The late-bound handler throws instead.
  const authProviderPublished =
    createLateBoundHandler<[string, string, string]>("auth provider publish");

  const authorization = createAuthorization();

  const docs = createDocumentsDomain({
    storage,
    assetBinary: createAssetStorage(r2),
    authorization,
    onContentPublished: async (orgId, type, id) => {
      await authProviderPublished.run(orgId, type, id);
    },
  });

  const vaultConfig = vaultConfigFromEnv();
  if (!vaultConfig) {
    console.warn("[secrets] VAULT_ADDR/VAULT_TOKEN not set - using env fallback (no org BYOK)");
  }
  const secretStore = vaultConfig
    ? createVaultSecretStore(vaultConfig)
    : createEnvFallbackSecretStore();
  const secrets = createSecretsDomain({
    store: secretStore,
    tenantSettings: docs.service.tenantSettings,
  });

  const notificationsStore = createNotificationsStore(db);
  const notifications = createNotificationsDomain({
    store: notificationsStore,
    storage: createNotificationsStorage(db),
    secrets: secrets.service,
    content: docs.service.content,
    tenantSettings: docs.service.tenantSettings,
    // Late-bound: audiences is created below, and this closure only runs on a broadcast request.
    listAudienceMembers: (orgId, audienceKey, limit) =>
      audiences.service.listActiveMemberUserIds(orgId, audienceKey, new Date(), limit),
  });

  const auth = createAuthDomain({
    authorization,
    audit: async (input) => {
      await evidence.service.audit({
        orgId: input.orgId,
        action: input.action,
        actorType: "service",
        actorId: input.actorId,
        subjectType: "platform.token",
        subjectId: input.subjectId,
        ...(input.metadata ? { metadata: input.metadata } : {}),
      });
    },
    db,
    tenantSettings: docs.service.tenantSettings,
    assets: docs.service.assets,
    content: docs.service.content,
    storage,
    notifications: notifications.service,
    // RFC-COMMS-001: creating a user also creates their contact, so the record exists before the
    // first message rather than being conjured by it.
    contacts: notifications.storage,
  });
  authProviderPublished.set(auth.onAuthProviderPublished);

  const audiences = createAudienceDomain({ storage: createPostgresAudienceStorage(db) });
  registerCommerceActivityTypes(audiences.service.activityTypes);
  const commerceAudienceActivityProjector = createCommerceActivityProjector(audiences.service);
  app.route("/api/audiences", audiences.routes);

  const flags = createFlagDomain({ storage: createPostgresFlagStorage(db) });
  app.route("/api/flags", flags.routes);

  // ClickHouse is a sink: boot must succeed without it, and the schema ensure retries in the background.
  void startClickHouseEnsure();
  const analytics = await createAnalyticsDomain({
    storage: createClickHouseAnalyticsStorage(),
    replayStorage: createReplayBlobStorage(r2),
    queue: getAnalyticsQueue(),
    getAudiencePerformance: (filters) => audiences.service.getExperiencePerformance(filters),
  });
  app.route("/api/analytics", analytics.routes);

  const evidence = createEvidenceDomain({
    service: createEvidencePostgresService(db),
    routeOptions: {
      auditPermission: PERMISSIONS.AUDIT_READ,
      // The commerce rows and who may read them come from the vertical; core lists only its own (VER-03).
      permissionsByRecordType: {
        ...commerceEvidencePermissions.recordTypes,
      },
      permissionsBySubjectType: {
        ...commerceEvidencePermissions.subjectTypes,
        "tenant.storefront": PERMISSIONS.AUDIT_READ,
        "platform.environment": PERMISSIONS.AUDIT_READ,
        "platform.release_channel": PERMISSIONS.AUDIT_READ,
      },
    },
  });
  const commerceOrderProjector = createCommerceOrderProjector(evidence.service);
  const machines = createMachineDomain({
    storage: createPostgresMachineStorage(db),
    tenantSettings: docs.service.tenantSettings,
    guards: createCommerceMachineGuards(),
    hooks: {
      async onTransitionComplete(transition) {
        await commerceOrderProjector(transition);
        const paidActivity = await commerceAudienceActivityProjector(transition);
        if (paidActivity) {
          const attribution = await audiences.service.attributeTrustedGoal(paidActivity);
          if (attribution) {
            await analytics.service.ingestServerEvent("experience.outcome", {
              orgId: paidActivity.orgId,
              sessionId: attribution.sessionId,
              audienceKey: attribution.audienceKey,
              audienceDefinitionVersion: attribution.audienceDefinitionVersion,
              bindingId: attribution.bindingId,
              bindingVersion: attribution.bindingVersion,
              decisionId: attribution.decisionId,
              pageKey: attribution.pageKey,
              locale: attribution.locale,
              schemaId: attribution.schemaId,
              variantId: attribution.variantId,
              goalEvent: paidActivity.type,
            });
          }
        }
        const notify = parseTransitionNotify(transition.params);
        if (!notify) return;
        await notifications.service.notify(transition.orgId, notify);
      },
    },
  });

  // Republish transitions whose event was committed but never delivered. Started where background work
  // runs, and stopped on shutdown so a half-marked batch is not abandoned mid-flight.
  if (workersEnabled()) {
    machines.relay.start();
    registerShutdownTask("machine-transition-relay", () => machines.relay.stop());
  }

  // Queue depth for every BullMQ queue. Supplied as a collector so `shared/metrics.ts` stays free of a
  // dependency on the queue layer; the gauge awaits it on each scrape.
  setQueueDepthCollector(async () => {
    const depths: Record<string, Record<string, number>> = {};
    for (const queueName of new Set(Object.values(BULLMQ_QUEUES))) {
      try {
        depths[queueName] = await getBullmqQueue(queueName).getJobCounts();
      } catch {
        // A queue whose Redis connection is down must not break the whole scrape.
        depths[queueName] = { unavailable: 1 };
      }
    }
    return depths;
  });

  const integrations = createIntegrationsDomain({
    secrets: secrets.service,
    tenantSettings: docs.service.tenantSettings,
    providerEventMachines: machines.engine,
    providerEventMappings: createCommerceProviderEventMappings(),
    providerEventReceipts: createProviderEventReceiptStore(db),
  });

  const commerce = createCommerceContribution({
    machines: machines.engine,
    integrations: integrations.service,
    catalog: docs.service.content,
    evidence: evidence.service,
  });

  const webhooks = createWebhooksDomain({
    storage: createWebhooksStorage(db),
    secrets: secrets.service,
  });

  registerWebhookOutboundRouter({
    webhooks: webhooks.service,
    subscribe: (event, handler) => {
      eventBus.subscribe(event, handler);
    },
  });

  app.route("/api/documents", docs.routes);
  app.route(
    "/api/storefront/content",
    createStorefrontContentRoutes({
      contentTypes: docs.service.contentTypes,
      storage,
      tenantSettings: docs.service.tenantSettings,
    }),
  );

  const collab = createCollabDomain({
    storage,
    layout: docs.service.layout,
    content: docs.service.content,
    authorization,
    chunkStore: createCollabAutomergeChunkStore(db),
  });
  app.route("/api/collab", collab.routes);

  /**
   * Persist open collab rooms on shutdown. Edits live in this process's CRDT document and are written on a
   * 5 s debounce, so without this every deploy drops up to five seconds of live typing or layout editing —
   * work that exists nowhere else once the process exits.
   *
   * Registered for both room managers rather than gated on `workersEnabled()`: rooms exist only on
   * replicas serving websockets, so whichever process holds them must flush them.
   */
  registerShutdownTask("collab-flush", async () => {
    await Promise.allSettled([collab.rooms.flushAllRooms(), collab.richtextRooms.flushAllRooms()]);
  });

  // WORKFLOW P0+P1: the published contract (capabilities + validate) and the run record. The two
  // effects a step may have are injected here — the runner never imports comms or audiences.
  let reportsExportHandler: ExportHandler | null = null;
  const workflows = createWorkflowsDomain({
    store: createWorkflowPostgresStore(db),
    ports: {
      notify: (orgId, input) =>
        notifications.service.notify(orgId, {
          trigger: input.trigger,
          to: input.to,
          idempotencyKey: input.idempotencyKey,
          ...(input.userId ? { userId: input.userId } : {}),
          ...(input.variables ? { variables: input.variables } : {}),
          ...(input.locale ? { locale: input.locale } : {}),
        }),
      audienceMemberships: async (orgId, userId) => {
        const memberships = await audiences.service.getActiveMemberships(orgId, userId);
        return memberships.map((membership) => membership.audienceKey);
      },
    },
    // The reports seam (RFC-REPORTS-001 §8). Late-bound: reports is created after the workflow domain
    // because its dataset reads forms, and a run only reaches the step at execution time.
    export: async (request) => {
      if (!reportsExportHandler) throw new Error("reports domain is not configured");
      return reportsExportHandler(request);
    },
  });
  app.route("/api/workflows", workflows.routes);

  app.route("/api/machines", machines.routes);

  const aiPipeline = createAIPipelineDomain({
    storage: createAIGenerationStorage(db),
    secrets: secrets.service,
  });

  const agentExecutor = createCompositeAgentExecutor({
    legacy: createLegacyAgentExecutor({
      aiPipeline: aiPipeline.service,
      analytics: analytics.service,
    }),
    mastra: createMastraExecutor({
      secrets: secrets.service,
      authorization,
      documents: storage,
      analytics: analytics.service,
      integrations: integrations.service,
      aiPipeline: aiPipeline.service,
      layout: docs.service.layout,
      content: docs.service.content,
      machines: machines.engine,
      layoutCollabRooms: collab.rooms,
    }),
  });

  const agent = createAgentDomain({
    registryStorage: createAgentRegistryStorage(db),
    taskStorage: createPostgresAgentTaskStorage(db),
    authorization,
    // The composition root owns ZITADEL provisioning: paths, fetch, issuer and rotation age are
    // resolved here, once, instead of at module import (audit: provisioning bound env/fs at module scope).
    provisioner: createZitadelAgentProvisioner({ issuer: zitadelIssuer }),
    executor: agentExecutor,
    layout: docs.service.layout,
    layoutCollabRooms: collab.rooms,
    workerHooks: {
      async onTaskCompleted({ orgId, type, prompt, input, output }) {
        const notify = parseTaskNotify(input);
        if (!notify) return;

        const templateId = notify.templateId ?? "agent-task-complete";
        await notifications.service.notify(orgId, {
          trigger: templateId,
          to: notify.to,
          userId: notify.userId,
          variables: taskNotifyVariables(type, prompt, output, notify),
          idempotencyKey: notify.userId ? `agent-task:${type}:${notify.userId}` : undefined,
        });
      },
    },
  });
  app.route("/api/agents", agent.routes);
  setAgentIdentityResolver((orgId, zitadelAgentUserId) =>
    agent.storage.findByZitadelAgentUserId(orgId, zitadelAgentUserId),
  );
  setAgentGrantResolver((orgId, jti) => agent.storage.findTokenGrant(orgId, jti));

  const edge = createEdgeDomain({
    layout: docs.service.layout,
    content: docs.service.content,
    tenantSettings: docs.service.tenantSettings,
    pages: docs.service.pages,
    audiences: audiences.service,
    flags: flags.service,
    analytics: analytics.service,
  });
  app.route("/api/edge", edge.routes);

  // Preview sessions (PREVIEW-IMPLEMENTATION-PLAN P1–P2). Mounted under `/api` so the development proxy
  // forwards them exactly as it forwards every other API call; production serves both from one origin.
  app.route("/api/preview", createPreviewRoutes());

  const verdictService = createGateVerdictService(evidence.service);
  /**
   * Purge one tenant: rows, IdP org, and one platform audit row.
   *
   * Extracted because two callers need identical behaviour — the operator route and the retention schedule. A copy
   * per caller is how "the button deleted the org but the timer did not" happens.
   */
  /**
   * Purge a tenant through the resumable saga (SRV-ID-07).
   *
   * The order and the state machine live in `runPurgeSaga`; this only supplies the effects. Each step is idempotent, so a retry resumes:
   * documents delete in batches recording their last id, "the IdP org is already gone" counts as success (the case that used to wedge a
   * purge that died after the irreversible step), and the audit entry is written before the directory row disappears.
   */
  async function purgeTenant(
    orgId: string,
    actorId: string,
  ): Promise<{ purged: boolean; state: PurgeState | null }> {
    const entry = await tenantDirectory.service.get(orgId);
    if (!entry) return { purged: false, state: null };
    if (entry.status !== "deleted") {
      throw new ConflictError(
        `Tenant ${orgId} must be deleted before it can be purged (is ${entry.status})`,
        { orgId },
      );
    }

    const state = await runPurgeSaga(orgId, actorId, {
      now: () => new Date(),
      readState: readPurgeState,
      writeState: writePurgeState,
      claimStep: claimPurgeStep,
      deleteDocumentsBatch: async (tenantOrgId, afterId, limit) => {
        const rows = await db
          .select({ id: documentsTable.id })
          .from(documentsTable)
          .where(
            afterId === null
              ? eq(documentsTable.orgId, tenantOrgId)
              : and(eq(documentsTable.orgId, tenantOrgId), gt(documentsTable.id, afterId)),
          )
          .orderBy(documentsTable.id)
          .limit(limit);
        if (rows.length === 0) return { deleted: 0, lastId: afterId };
        const lastId = rows[rows.length - 1]?.id ?? afterId;
        await db.delete(documentsTable).where(
          inArray(
            documentsTable.id,
            rows.map((row) => row.id),
          ),
        );
        return { deleted: rows.length, lastId };
      },
      deleteIdpOrg: (tenantOrgId) => deleteZitadelOrg(tenantOrgId),
      isGone: (cause) =>
        /already gone|not found|\b(404|410)\b/i.test(
          cause instanceof Error ? cause.message : String(cause),
        ),
      // The control-plane steps delete and record `done` in one transaction, and the transaction lives here rather than being handed
      // to the saga as a callback: every other adapter in this repo owns its own.
      commitControlStep: async (tenantOrgId, step, state) =>
        db.transaction(async (tx) => {
          await tx
            .update(tenantDirectoryTable)
            .set({ purgeState: state as unknown as Record<string, unknown> })
            .where(eq(tenantDirectoryTable.orgId, tenantOrgId));
          if (step === "provisioning") {
            await tx
              .delete(tenantProvisioningTable)
              .where(eq(tenantProvisioningTable.orgId, tenantOrgId));
          } else {
            await tx
              .delete(tenantDirectoryTable)
              .where(eq(tenantDirectoryTable.orgId, tenantOrgId));
          }
        }),
      audit: async ({ orgId: tenantOrgId, actorId: purgeActor, slug }) => {
        // Platform stream: the tenant's own stream is what is being removed.
        const platformOrgId = process.env.PLATFORM_ORG_ID?.trim();
        if (!platformOrgId) return;
        await evidence.service.audit({
          orgId: platformOrgId,
          action: "platform.tenant.purged",
          actorType: "service",
          actorId: purgeActor,
          subjectType: "platform.tenant",
          subjectId: tenantOrgId,
          metadata: { slug },
        });
      },
      slug: async () => entry.slug,
    });

    return { purged: purgeComplete(state), state };
  }

  /** Read the recorded purge progress, or null when none started. */
  async function readPurgeState(orgId: string): Promise<PurgeState | null> {
    const [row] = await db
      .select({ purgeState: tenantDirectoryTable.purgeState })
      .from(tenantDirectoryTable)
      .where(eq(tenantDirectoryTable.orgId, orgId))
      .limit(1);
    return (row?.purgeState as PurgeState | null | undefined) ?? null;
  }

  async function writePurgeState(orgId: string, state: PurgeState): Promise<void> {
    await db
      .update(tenantDirectoryTable)
      .set({ purgeState: state as unknown as Record<string, unknown>, updatedAt: new Date() })
      .where(eq(tenantDirectoryTable.orgId, orgId));
  }

  /**
   * Conditional claim in **one** statement, with a stale-lease escape.
   *
   * Two callers reach purgeTenant (the operator command and the retention sweep), so a read-then-write check let both see `pending` and
   * start the same step. The `WHERE` clause is the lock. It also has to allow re-claiming a step left `running` by a crashed process —
   * otherwise a crash would block the purge forever, which is precisely what the saga exists to prevent — so a `running` step whose
   * recorded `updatedAt` is older than the lease can be taken again.
   */
  async function claimPurgeStep(orgId: string, step: PurgeStep): Promise<boolean> {
    const leaseMs = 5 * 60_000;
    const rows = await db
      .update(tenantDirectoryTable)
      .set({
        purgeState: sql`jsonb_set(
          jsonb_set(
            coalesce(${tenantDirectoryTable.purgeState}, '{"steps":{},"startedAt":"","updatedAt":""}'::jsonb),
            array['steps', ${step}],
            '"running"'::jsonb,
            true
          ),
          '{updatedAt}',
          to_jsonb(now()::text),
          true
        )`,
      })
      .where(
        and(
          eq(tenantDirectoryTable.orgId, orgId),
          sql`coalesce(${tenantDirectoryTable.purgeState}->'steps'->>${step}, 'pending') <> 'done'`,
          sql`(
            coalesce(${tenantDirectoryTable.purgeState}->'steps'->>${step}, 'pending') <> 'running'
            or coalesce((${tenantDirectoryTable.purgeState}->>'updatedAt')::timestamptz, to_timestamp(0)) < now() - (${leaseMs} || ' milliseconds')::interval
          )`,
        ),
      )
      .returning({ orgId: tenantDirectoryTable.orgId });
    return rows.length === 1;
  }

  const tenantDirectory = createTenantDirectoryDomain({
    store: createTenantDirectoryPostgresStore(db),
    verdict: (input) => verdictService.lookup(input),
    acknowledge: (input) => verdictService.acknowledge(input),
    rollback: (input) => releaseDomain.pointer.rollback(input.orgId, input.actorId),
    softDelete: async ({ orgId }) => {
      const entry = await tenantDirectory.service.get(orgId);
      if (!entry) throw new Error(`no directory row for ${orgId}`);
      // Offboarding revokes, delete hides. Requiring the earlier step keeps the two from being confused.
      if (entry.status !== "offboarding") {
        throw new ConflictError(
          `Tenant ${orgId} must be offboarding before it can be deleted (is ${entry.status})`,
          { orgId },
        );
      }
      await tenantDirectory.service.upsert({ orgId, slug: entry.slug, status: "deleted" });
      return { status: "deleted" };
    },
    purge: async ({ orgId, actorId }) => purgeTenant(orgId, actorId),
    purgeStatus: async ({ orgId }) => {
      const state = await readPurgeState(orgId);
      const entry = await tenantDirectory.service.get(orgId);
      if (entry) return { tenant: "present" as const, state };
      // The row is gone. A purge removes it, so "gone" and "purged" are the same fact — but only if the platform audit says so;
      // otherwise the org is simply unknown, and reporting it as purged would invent a history.
      const platformOrgId = process.env.PLATFORM_ORG_ID?.trim();
      if (!platformOrgId) return { tenant: "unknown" as const, state: null };
      const purged =
        (
          await evidence.service.listAuditAcross({
            orgId: platformOrgId,
            action: "platform.tenant.purged",
            // Filtered by the adapter: reading the newest N purges platform-wide would answer "unknown" for any tenant purged before them.
            subjectId: orgId,
            limit: 1,
          })
        ).length > 0;
      return purged
        ? { tenant: "purged" as const, state: null }
        : { tenant: "unknown" as const, state: null };
    },
    history: async (input) =>
      evidence.service.listAuditAcross({
        orgId: input.orgId,
        actionPrefix: "platform.release.",
        limit: input.limit ?? 50,
      }),
  });
  const signingConfig = vaultSigningConfigFromEnv();
  if (!signingConfig) {
    // Loud on purpose: an unsigned record must be a deliberate local-dev state, never a surprise in production.
    console.warn(
      "[attestation] VAULT_ADDR/VAULT_TOKEN not set — release records will be exported unsigned",
    );
  }
  const attestation = createAttestationDomain({
    store: createReleaseAttestationPostgresStore(db),
    ...(signingConfig ? { signer: createVaultSigner(signingConfig) } : {}),
  });
  // Warm the assertion key set at boot so the first authenticated request does not pay for a fetch, and a bad
  // JWKS URL fails visibly here instead of as a 401 on every request. Verification still fails closed if this
  // never succeeds; the cache is simply populated eagerly when it can be.
  void warmEdgeAssertionKeys().then((ok) => {
    if (!ok) {
      console.warn(
        "[edge-assertion] JWKS unreachable at boot — assertion verification fails closed until it is",
      );
    }
  });
  const releaseDomain = createReleaseDomain({
    // Every store is built here, once (audit S8).
    storage: createPostgresReleaseStore(db),
    channelStore: createPostgresChannelStore(db),
    environmentStore: createPostgresEnvironmentStore(db),
    pointerStore: createPostgresPointerStore(db),
    evidence: evidence.service,
    // A release that becomes `ready` gets its build attestation first; see domains/release/service.ts.
    attest: (release) =>
      attestation.service.recordBuild({
        orgId: release.orgId,
        releaseId: release.id,
        platformVersion: release.platformVersion,
        checksVersion: release.checksVersion,
        artifacts: release.artifacts,
        createdBy: release.createdBy,
      }),
    // Promotions and ring moves record who approved what, with the verdict that applied at the time.
    approve: async ({ releaseOrgId, releaseId, checksVersion, tenantOrgId, actorId, target }) => {
      const verdict = await verdictService.lookup({
        orgId: tenantOrgId ?? releaseOrgId,
        checksVersion,
      });
      await attestation.service.recordApproval({
        orgId: releaseOrgId,
        releaseId,
        ...(tenantOrgId ? { tenantOrgId } : {}),
        verdict: {
          status: verdict.status,
          ...(verdict.runId ? { runId: verdict.runId } : {}),
          ...(verdict.checksVersion ? { checksVersion: verdict.checksVersion } : {}),
          ...(verdict.reason ? { reason: verdict.reason } : {}),
        },
        actorId,
        target,
      });
    },
    selectability: (orgId) => tenantDirectory.service.selectability(orgId),
    verdict: (input) => verdictService.lookup(input),
  });
  const extensionInstalls = createExtensionInstallService(createExtensionInstallStore(db), {
    // Every enable/disable lands in the tamper-evident audit chain, with the actor and the new revision.
    onChanged: async (change) => {
      await evidence.service.audit({
        orgId: change.orgId,
        action: change.enabled ? "extension.enabled" : "extension.disabled",
        actorType: change.actor ? "user" : "system",
        actorId: change.actor ?? undefined,
        subjectType: "extension",
        subjectId: change.name,
        metadata: { revision: change.revision },
        idempotencyKey: `extension:${change.orgId}:${change.name}:${change.revision}`,
      });
    },
  });
  const packSigning = packSigningConfigFromEnv();
  const tenant = createTenantDomain({
    storage: createCatalogBundleStorage(r2 ?? undefined),
    buildStore: createCatalogBuildStore(),
    extensionInstalls,
    signPack: packSigning ? createPackSigner(packSigning) : undefined,
    tenantSettings: docs.service.tenantSettings,
    clientBundle: (orgId) => releaseDomain.pointer.clientBundle(orgId),
  });
  app.route("/api/tenants", tenant.routes);
  const extensionRoutes = new Hono();
  registerExtensionInstallRoutes(extensionRoutes as never, { installs: extensionInstalls });
  app.route("/api/catalog/extensions", extensionRoutes);
  const platformCredentials = createPlatformAccessDomain({ evidence: evidence.service });
  const tenantProvisioning = createTenantProvisioningDomain({
    store: createTenantProvisioningStore(db),
    // The queue owns the run; the request only records intent and returns 202.
    enqueue: enqueueProvisioning,
    provisioner: createZitadelProvisioner(),
    // A new org must receive the tenant-owned catalogue keys (`home`) to render a page. Product keys
    // resolve from the shared core.
    ensureLayouts: (orgId) => ensureLayoutDefaults(docs.service.layout, orgId, "tenant"),
    audit: async (input) => {
      const orgId = process.env.PLATFORM_ORG_ID?.trim();
      if (!orgId) return;
      await evidence.service.audit({
        orgId,
        action: input.action,
        actorType: "service",
        actorId: input.actorId,
        subjectType: "platform.tenant_directory",
        subjectId: "backfill",
        ...(input.metadata ? { metadata: input.metadata } : {}),
      });
    },
    recordCredential: async (input) => {
      // Offboarding records a revocation; everything else records the creation and the grant that follows it.
      const actions =
        input.action === "revoked"
          ? [CREDENTIAL_ACTIONS.REVOKED]
          : [CREDENTIAL_ACTIONS.CREATED, CREDENTIAL_ACTIONS.GRANTED];
      for (const action of actions) {
        await platformCredentials.record({
          action,
          orgId: input.orgId,
          accountId: input.accountId,
          accountName: input.accountName,
          role: input.roleKey,
          actorType: "service",
          actorId: input.accountId,
        });
      }
    },
    directory: {
      list: async () =>
        (await tenantDirectory.service.list({ excludePlatform: false })).map((entry) => ({
          orgId: entry.orgId,
          slug: entry.slug,
        })),
      setStatus: async (orgId, status) => {
        const entry = await tenantDirectory.service.get(orgId);
        if (!entry) throw new Error(`no directory row for ${orgId}`);
        await tenantDirectory.service.upsert({ orgId, slug: entry.slug, status });
      },
      upsert: async (input) => {
        await tenantDirectory.service.upsert({
          orgId: input.orgId,
          slug: input.slug,
          provisioningState: input.provisioningState,
        });
      },
    },
  });
  // POST first: creation lives on the same prefix as the inventory, different verbs.
  // ---- Forms (RFC-FORM-001) -------------------------------------------------
  // A form is a `documents` row (type "form") with a frozen `form_version` snapshot per publish; a submission is a
  // `form_submissions` row. Built here (before the schedules) so the retention sweep can purge expired submissions;
  // the public capabilities and the fan-out are registered after the other domains exist.
  const formsService = createFormsService({ storage });
  const formSubmissionsRepository = createPostgresFormSubmissionsRepository(db);
  const formSubmissions = createFormSubmissionsService({
    forms: formsService,
    submissions: formSubmissionsRepository,
    counter: redisCounter,
  });

  // ---- Reports (RFC-REPORTS-001) ---------------------------------------------
  // The export object: row + stored file + signed link. One dataset for now (forms submissions), read
  // through the forms repository so reports never owns another domain's SQL.
  const reports = createReportsDomain({
    repository: createPostgresReportExportRepository(db),
    storage: createReportsObjectStorage({ r2 }),
    submissions: {
      form: async (orgId, formId) => {
        const form = await formsService.get(orgId, formId);
        return form
          ? {
              fields: form.definition.fields.map((field) => ({
                key: field.key,
                label: labelOf(field),
              })),
            }
          : null;
      },
      rows: (orgId, formId, limit) => formSubmissionsRepository.exportRows(orgId, formId, limit),
    },
  });
  app.route("/api/reports", reports.routes);

  // The seam requires `WORKFLOW_EXPORT` from the permissions recorded on the run, and the reports service still requires the
  // dataset's own permission — a workflow cannot export data its actor could not read (SRV-DO-05).
  reportsExportHandler = createWorkflowExportHandler({
    createExport: (orgId, createdBy, input, actorPermissions) =>
      reports.service.createExport(orgId, createdBy, input, actorPermissions),
    downloadLink: async (orgId, exportId, actorPermissions) => {
      const link = await reports.service.downloadLink(orgId, exportId, actorPermissions);
      return { url: link.url, expiresAt: link.expiresAt.toISOString() };
    },
    publicAppUrl: process.env.PUBLIC_APP_URL,
  });

  /**
   * Retention sweep: everything soft-deleted longer than RETENTION_DAYS.
   *
   * State-based on purpose — it asks "what is overdue?" rather than scheduling one timer per tenant, so a missed tick
   * or a week of downtime changes nothing. Dry-run reports and touches nothing.
   */
  const retentionHandler: ScheduleHandler = async ({ dryRun }) => {
    const days = Number(process.env.RETENTION_DAYS ?? "30");
    const cutoff = new Date(Date.now() - days * 86_400_000);
    const deleted = await tenantDirectory.service.list({ status: "deleted" });

    let items = 0;
    for (const tenant of deleted) {
      if (tenant.updatedAt >= cutoff) continue;
      items += 1;
      if (dryRun) continue;
      // Per-tenant so one bad row does not abort the sweep; the purge is idempotent and audited individually.
      await purgeTenant(tenant.orgId, "schedule:tenant-retention-purge").catch((cause) => {
        console.error(`[schedules] purge failed for ${tenant.orgId}: ${String(cause)}`);
      });
    }
    return { items, dryRun };
  };

  const schedules = createSchedulesDomain({
    store: createScheduleStore(db),
    evidence: evidence.service,
    handlers: {
      "tenant-retention-purge": retentionHandler,
      // Bounded per run, and the only place expired decisions are pruned (SRV-DO-01).
      "audiences-decision-cleanup": async ({ dryRun }) => {
        if (dryRun) return { items: 0, dryRun };
        await audiences.storage.cleanupExpiredExperienceDecisions(new Date());
        return { items: 0, dryRun };
      },
      // Bounded per run: a large backlog is drained across ticks rather than holding one long transaction.
      "forms-retention-purge": async ({ dryRun }) => ({
        items: dryRun ? 0 : await formSubmissions.purgeExpired(500),
        dryRun,
      }),
      // RFC-COMMS-003: replay due scheduled sends. At-least-once — a crash between notify and the
      // processed mark re-sends rather than drops, which is the right direction for reminders.
      "comms-scheduled-scan": async ({ dryRun }) => {
        const due = await notificationsStore.listDueScheduled(new Date(), 50);
        let sent = 0;
        if (!dryRun) {
          for (const row of due) {
            await notifications.service.notify(row.orgId, row.payload);
            await notificationsStore.markScheduledProcessed(row.id);
            sent += 1;
          }
        }
        return { items: dryRun ? due.length : sent, dryRun };
      },
      // RFC-COMMS-003b: one message per (tenant, person, digest key) whose window closed.
      "comms-digest-flush": async ({ dryRun }) => {
        const groups = await notificationsStore.listDueDigestGroups(new Date(), 50);
        let sent = 0;
        if (!dryRun) {
          for (const group of groups) {
            const first = group.items[0];
            if (!first) continue;
            await notifications.service.notify(group.orgId, {
              trigger: first.trigger,
              to: first.to,
              phone: first.phone,
              userId: group.userId,
              variables: { ...(first.variables ?? {}), ...digestVariables(group.items) },
              idempotencyKey: `digest:${group.digestKey}:${group.itemIds[0]}`,
            });
            await notificationsStore.markDigestFlushed(group.itemIds);
            sent += 1;
          }
        }
        return { items: dryRun ? groups.length : sent, dryRun };
      },
      // RFC-WORKFLOW-002 §5: advance parked runs whose deadline passed. Bounded per tick, oldest
      // deadline first, and dry-run by default like every schedule.
      "workflows-resume": async ({ dryRun }) => {
        const due = await workflows.store.listDueRuns(new Date(), WORKFLOW_SWEEP_LIMIT);
        if (dryRun) return { items: due.length, dryRun };
        const result = await workflows.service.resumeDue();
        return { items: result.resumed + result.failed, dryRun };
      },
      // SRV-DO-03: the tamper-evident audit chain had a verifier nothing ran. This walks each tenant's chain
      // from sequence 1 and logs the first break. Read-only, so dry-run still verifies (there is nothing to act on).
      "evidence-chain-verify": async ({ dryRun }) => {
        const tenants = await tenantDirectory.service.list({ limit: 500 });
        const summary = await verifyAuditChains({
          listOrgIds: async () => tenants.map((tenant) => tenant.orgId),
          listChainPage: (orgId, afterSequence, limit) =>
            evidence.service.listAuditChainPage(orgId, afterSequence, limit),
          onMismatch: ({ orgId, brokenAtSequence, reason }) => {
            console.error(
              `[schedules] audit chain broken for ${orgId} at sequence ${brokenAtSequence} (${reason})`,
            );
          },
        });
        return { items: dryRun ? summary.orgsChecked : summary.eventsChecked, dryRun };
      },
      // Terminal runs older than the retention window are deleted with their timeline. Bounded per
      // run; dry-run by default, so a deployment cannot delete audit history until enabled.
      "workflows-retention": async ({ dryRun }) => {
        if (dryRun) return { items: 0, dryRun };
        const days = Number(process.env.WORKFLOW_RUN_RETENTION_DAYS ?? "90");
        const purged = await workflows.service.purgeHistory(days, 500);
        return { items: purged.runs, dryRun };
      },
    },
  });

  app.route("/api/platform/operators", tenantProvisioning.operatorRoutes);
  app.route("/api/platform/schedules", schedules.routes);
  app.route("/api/platform/tenants", tenantProvisioning.routes);
  app.route("/api/platform/tenants", tenantDirectory.routes);

  const isExtensionInstalled = async (orgId: string, extension: string): Promise<boolean> => {
    try {
      const manifest = await tenant.service.getManifest(orgId);
      return manifest.extensions?.includes(extension) ?? false;
    } catch {
      return false;
    }
  };
  registerExtensionDispatcher({
    subscribe: (event: string, handler: (payload: unknown) => Promise<void>) => {
      eventBus.subscribe(event, handler);
    },
    isExtensionInstalled,
  });

  const capabilities = createCapabilityRegistry(commerce);
  const capabilityRoutes = new Hono();
  registerCapabilityRoutes(
    capabilityRoutes,
    capabilities,
    docs.service.tenantSettings,
    createCapabilityIdempotencyStore(db),
    { isExtensionInstalled },
  );

  app.route("/api/capabilities", capabilityRoutes);

  // ---- Forms (RFC-FORM-001) -------------------------------------------------
  // The services are built earlier (next to the retention sweep); this registers the public capabilities, the admin
  // routes and the fan-out. Both capabilities ride the generic publishable-key lane, so there is no new edge route
  // and no new credential type.
  registerFormCapabilities(capabilities, {
    submissions: formSubmissions,
    emit: (event, payload) => {
      void eventBus.publish(event as DomainEventName, payload);
    },
  });
  registerFormActivityTypes(audiences.service.activityTypes);
  registerFormOutboundRouter({
    subscribe: (event, handler) => {
      eventBus.subscribe(event, handler);
    },
    submissions: formSubmissions,
    forms: formsService,
    notify: (orgId, input) => notifications.service.notify(orgId, input),
    webhooks: webhooks.service,
    audiences: audiences.service,
  });
  app.route("/api/forms", createFormsRoutes(formsService, formSubmissions));

  // Machine-only context for the eval service: capability descriptors + installed extensions. It is a
  // read-only projection of the registry, not a second source of truth.
  //
  // Roles come from ZITADEL through the server's own credentials. Eval never receives a ZITADEL admin
  // credential; it only sees the role→permissions projection, and only for its own org.
  const listEvalRoles = async (orgId: string) => {
    const projectId = zitadelProjectIdOrNull();
    if (!projectId) return null;

    const rows = await listProjectAuthorizations(orgId, projectId);
    const roleKeys = new Set<string>();
    for (const row of rows) {
      for (const role of row.roles ?? []) {
        const key = role.key?.trim();
        if (key && isPlatformRole(key)) roleKeys.add(key);
      }
    }

    const roles: Record<string, string[]> = {};
    for (const key of roleKeys) roles[key] = expandPermissionsFromKeys([key]);
    return { roles };
  };

  const evalDomain = createEvalDomain({
    capabilities,
    tenants: tenant.service,
    evidence: evidence.service,
    listRoles: listEvalRoles,
    // The composition root owns the sweep cache adapter (audit F5); the domain never builds it.
    results: createEvalResultStore(),
  });
  app.route("/api/eval", evalDomain.routes);

  app.route("/api/releases", releaseDomain.routes);
  app.route("/api/releases", attestation.routes);

  app.route("/api/auth", auth.routes);
  app.route("/api/integrations", integrations.routes);
  app.route("/api/notifications", notifications.routes);
  app.route("/api/webhooks", webhooks.routes);
  app.route("/api/evidence", evidence.routes);
  app.route("/api/platform/audit", createPlatformAuditRoutes(evidence.service));
  app.route("/api/platform/credentials", platformCredentials.routes);

  // Provisioning jobs run beside the schedule worker: same gate, separate queue, separate failure domain.
  startProvisioningWorker(tenantProvisioning.service);

  // Registration is idempotent within a process, but two processes both running the scheduler double every cadence — so it follows the
  // same gate as the workers (SRV-C-10). The worker deployment sets RUN_WORKERS=true; the API does not.
  if (workersEnabled()) {
    await schedules.start().catch((cause) => {
      console.error(`[schedules] failed to start: ${String(cause)}`);
    });
  }

  return app;
}
